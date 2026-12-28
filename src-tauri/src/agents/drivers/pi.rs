//! Pi over `pi --mode rpc`. Written against Pi 1.10.0.
//!
//! Pi runs every tool without asking. It starts through `pi-gate.mjs`, which makes it ask first and
//! stops it when that file does not load.
use super::*;
use crate::daemon::driver::{Answers, Driver, Event, Outcome, Spec};
use std::collections::HashMap;

const GATE: &str = include_str!("pi-gate.mjs");
/// `GATE_TITLE` in `pi-gate.mjs`.
const GATE_TITLE: &str = "ce-ade-tool-call";
/// Read by `pi-gate.mjs`.
const SERVERS: &str = "CE_ADE_PI_SERVERS";
const NO_TOOLS: &str = "--ce-ade-no-tools";
/// These only narrow what a search returns.
const FILTERS: [&str; 5] = ["glob", "ignoreCase", "literal", "context", "limit"];

enum Asked {
    Tool,
    /// A question from one of the user's own Pi extensions, and whether it wants yes or no.
    Question { confirm: bool },
}

pub(in crate::agents) struct Pi<W> {
    wire: W,
    /// The gate and the MCP settings. Both go when the process does.
    _files: Vec<Secret>,
    opened: Spec,
    session: String,
    /// Pi saves a conversation with its first answer. Before that there is nothing to continue.
    saved: bool,
    next: u64,
    events: VecDeque<Event>,
    asked: HashMap<String, Asked>,
    model: Value,
    current: (Option<String>, Option<String>),
    turn: Turn,
}

#[derive(Default)]
struct Turn {
    /// Whether the text of the current message was already streamed.
    streamed: bool,
    stopping: bool,
    error: Option<String>,
    input: u64,
    cached: u64,
    written: u64,
    output: u64,
    cost: Option<f64>,
    missing_cost: bool,
    /// Tokens in the last request.
    context: u64,
}

/// The MCP servers as Pi's `mcp.json` has them.
fn server_config(servers: &[Value]) -> Result<Value, String> {
    let mut all = Map::new();
    for server in servers {
        let name = server["name"].as_str().filter(|name| !name.is_empty()).ok_or("An MCP server has no name.")?;
        let mut config = match server["type"].as_str().unwrap_or("stdio") {
            "stdio" => json!({"command": server["command"], "args": server["args"].as_array().cloned().unwrap_or_default(), "env": pairs(&server["env"])}),
            "http" => json!({"url": server["url"], "headers": pairs(&server["headers"])}),
            other => return Err(format!("Pi cannot use the {name} tools, because it does not support {other} servers.")),
        };
        // Pi finds the tools of other servers with its own search, which keeps a long list out of every request.
        config["exposure"] = json!(if name.starts_with("ce-ade-") { "direct" } else { "deferred" });
        all.insert(name.to_owned(), config);
    }
    Ok(Value::Object(all))
}

pub(in crate::agents) fn open(spec: &Spec, handle: Option<&Value>, folder: &Path) -> Result<Pi<Process>, String> {
    let program = crate::agent_cli::pi_program().ok_or("ce-ade could not find Pi. Install it, then try again.")?.display().to_string();
    let node = crate::editor::resolve_program("node").map_err(|_| "Install Node.js first. Pi needs it.")?;
    let gate = Secret::write(folder, "pi-gate", "mjs", GATE)?;
    let known = handle.and_then(|handle| handle["sessionId"].as_str());
    let session = known.map_or_else(|| uuid::Uuid::new_v4().to_string(), str::to_owned);
    let script = gate.0.display().to_string();
    let mut args = vec![script.as_str(), &program, "--mode", "rpc"];
    if spec.temporary { args.push("--no-session") } else { args.extend(["--session-id", &session]) }
    if spec.access == "none" {
        args.push(NO_TOOLS);
    }
    let mut command = launch(Some(node), "Node.js", &args, &spec.cwd)?;
    let mut files = Vec::new();
    if !spec.servers.is_empty() {
        let servers = Secret::write(folder, "pi", "json", &server_config(&spec.servers)?.to_string())?;
        command.env(SERVERS, &servers.0);
        files.push(servers);
    }
    files.push(gate);
    Pi::connect(Process::spawn(command)?, spec, session, known.is_some(), files)
}

/// Pi writes every character that a tool name cannot hold as `_`. When two servers fit, the name stays as it is.
fn tool_name(name: &str, servers: &[Value]) -> String {
    let mut found = servers.iter().filter_map(|server| {
        let server = server["name"].as_str()?;
        let plain: String = server.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        Some(format!("{server}.{}", name.strip_prefix(&format!("mcp__{plain}__"))?))
    });
    match (found.next(), found.next()) {
        (Some(only), None) => only,
        _ => name.to_owned(),
    }
}

/// A tool as the chat shows it and as `access` checks it. A field this does not know stays in, and
/// `access` refuses what it does not know.
fn describe(name: &str, input: &Value, cwd: &str, servers: &[Value]) -> Value {
    let text = |key: &str| input[key].as_str().unwrap_or_default();
    let without = |keys: &[&str]| -> Value {
        input.as_object().into_iter().flatten().filter(|(key, _)| !keys.contains(&key.as_str())).map(|(key, value)| (key.clone(), value.clone())).collect::<Map<_, _>>().into()
    };
    let path = Path::new(cwd).join(text("path")).display().to_string();
    let mut changed = None;
    let (kind, title, raw) = match name {
        "bash" => ("execute", text("command").to_owned(), with(&without(&["timeout"]), json!({"cwd": cwd}))),
        "read" => ("read", format!("Read {}", text("path")), input.clone()),
        "write" => {
            changed = Some(diff(&path, "", text("content")));
            ("edit", format!("Write {}", text("path")), input.clone())
        }
        "edit" => {
            let raw = match input["edits"].as_array() {
                Some(edits) => {
                    let side = |key: &str| edits.iter().map(|edit| edit[key].as_str().unwrap_or_default()).collect::<Vec<_>>().join("\n…\n");
                    let (old, new) = (side("oldText"), side("newText"));
                    changed = Some(diff(&path, &old, &new));
                    with(&without(&["edits"]), json!({"old_string": old, "new_string": new}))
                }
                None => input.clone(),
            };
            ("edit", format!("Edit {}", text("path")), raw)
        }
        "grep" | "find" | "ls" => {
            let mut raw = without(&FILTERS);
            if raw["path"].as_str().unwrap_or_default().is_empty() {
                raw["path"] = json!(cwd);
            }
            ("search", format!("{name} {}", if text("pattern").is_empty() { text("path") } else { text("pattern") }), raw)
        }
        _ => {
            // The name comes last, so an argument cannot replace it.
            let name = tool_name(name, servers);
            ("other", name.clone(), with(input, json!({"name": name})))
        }
    };
    let mut call = json!({"kind": kind, "title": title.trim(), "rawInput": raw});
    if let Some(changed) = changed {
        call["content"] = json!([changed]);
    }
    if matches!(kind, "read" | "edit") && !text("path").is_empty() {
        call["locations"] = json!([{"path": path}]);
    }
    call
}

/// The levels Pi offers for a model, under ce-ade's names.
fn efforts(model: &Value) -> Vec<&'static str> {
    if model["reasoning"] != true {
        return Vec::new();
    }
    let map = &model["thinkingLevelMap"];
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"].into_iter().filter(|level| match map.get(*level) {
        Some(value) => !value.is_null(),
        // The two highest exist only where a model names them.
        None => !matches!(*level, "xhigh" | "max"),
    }).map(|level| if level == "off" { "none" } else { level }).collect()
}

fn model_id(model: &Value) -> Option<String> {
    Some(format!("{}/{}", model["provider"].as_str()?, model["id"].as_str()?))
}

impl<W: Wire> Pi<W> {
    fn connect(wire: W, spec: &Spec, session: String, known: bool, files: Vec<Secret>) -> Result<Self, String> {
        let mut pi = Self {
            wire, _files: files, opened: spec.clone(), session, saved: known, next: 0, events: VecDeque::new(), asked: HashMap::new(),
            model: Value::Null, current: (None, None), turn: Turn::default(),
        };
        let mut state = pi.call("get_state", json!({}))?;
        if known && (state["sessionId"] != pi.session.as_str() || state["messageCount"] == 0) {
            // Pi would start an empty conversation under the old ID without saying so.
            return Err("Pi no longer has this conversation. Start a new chat.".into());
        }
        pi.model = state["model"].take();
        Ok(pi)
    }

    fn begin(&mut self, kind: &str, params: Value) -> Result<String, String> {
        self.next += 1;
        let id = format!("ce-ade-{}", self.next);
        self.wire.send(&with(&params, json!({"id": id, "type": kind})))?;
        Ok(id)
    }

    fn call(&mut self, kind: &str, params: Value) -> Result<Value, String> {
        let id = self.begin(kind, params)?;
        let end = Instant::now() + REQUEST_WAIT;
        while Instant::now() < end {
            let Some(mut message) = self.wire.receive(Duration::from_millis(250))? else { continue };
            if message["type"] == "response" && message["id"] == id.as_str() {
                return if message["success"] == true { Ok(message["data"].take()) } else { Err(message["error"].as_str().unwrap_or("Pi refused the request.").to_owned()) };
            }
            self.message(message)?;
        }
        Err(format!("Pi did not answer {kind} in time."))
    }

    fn respond(&self, id: &str, answer: Value) -> Result<(), String> {
        self.wire.send(&with(&answer, json!({"type": "extension_ui_response", "id": id})))
    }

    fn cancel_asked(&mut self) -> Result<(), String> {
        for id in std::mem::take(&mut self.asked).into_keys() {
            self.respond(&id, json!({"cancelled": true}))?;
        }
        Ok(())
    }

    fn update(&mut self, update: Value) {
        self.events.push_back(Event::Update(update));
    }

    fn ask(&mut self, request: &Value) {
        let Some(id) = request["id"].as_str().map(str::to_owned) else { return };
        let (method, title) = (request["method"].as_str().unwrap_or_default(), request["title"].as_str().unwrap_or_default());
        if method == "confirm" && title == GATE_TITLE {
            // What cannot be read stays an unknown tool, which only the user can allow.
            let given: Value = request["message"].as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or(Value::Null);
            let cwd = given["cwd"].as_str().unwrap_or(&self.opened.cwd);
            let mut call = describe(given["toolName"].as_str().unwrap_or("unknown"), &given["input"], cwd, &self.opened.servers);
            call["toolCallId"] = if given["toolCallId"].is_string() { given["toolCallId"].clone() } else { json!(id) };
            self.asked.insert(id.clone(), Asked::Tool);
            self.events.push_back(Event::Permission { id, call, preview: String::new() });
            return;
        }
        let options: Vec<Value> = match method {
            "select" => request["options"].as_array().into_iter().flatten().map(|option| json!({"label": option})).collect(),
            "confirm" => vec![json!({"label": "Yes"}), json!({"label": "No"})],
            "input" | "editor" => Vec::new(),
            // The others only decorate Pi's own window.
            _ => return,
        };
        let question = [title, request["message"].as_str().unwrap_or_default()].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n\n");
        self.asked.insert(id.clone(), Asked::Question { confirm: method == "confirm" });
        self.events.push_back(Event::Question { id: id.clone(), body: json!({"questions": [{"id": id, "header": "Pi", "question": question, "options": options}]}) });
    }

    fn message(&mut self, message: Value) -> Result<(), String> {
        match message["type"].as_str().unwrap_or_default() {
            "extension_ui_request" => self.ask(&message),
            "message_start" if message["message"]["role"] == "assistant" => self.turn.streamed = false,
            "message_update" => {
                let event = &message["assistantMessageEvent"];
                let kind = match event["type"].as_str() {
                    Some("text_delta") => "agent_message_chunk",
                    Some("thinking_delta") => "agent_thought_chunk",
                    _ => return Ok(()),
                };
                if let Some(text) = event["delta"].as_str().filter(|text| !text.is_empty()) {
                    self.turn.streamed |= kind == "agent_message_chunk";
                    self.update(say(kind, text));
                }
            }
            "message_end" if message["message"]["role"] == "assistant" => {
                let message = &message["message"];
                self.saved = true;
                if !self.turn.streamed {
                    let text: String = message["content"].as_array().into_iter().flatten().filter(|block| block["type"] == "text").filter_map(|block| block["text"].as_str()).collect();
                    if !text.is_empty() {
                        self.update(say("agent_message_chunk", &text));
                    }
                }
                let usage = &message["usage"];
                let count = |key: &str| usage[key].as_u64().unwrap_or(0);
                self.turn.input += count("input");
                self.turn.written += count("cacheWrite");
                self.turn.cached += count("cacheRead");
                self.turn.output += count("output");
                if let Some(cost) = usage["cost"]["total"].as_f64() {
                    *self.turn.cost.get_or_insert(0.0) += cost;
                } else {
                    self.turn.missing_cost = true;
                }
                if count("totalTokens") > 0 {
                    self.turn.context = count("totalTokens");
                }
                // Pi tries again by itself. A later answer means that it worked.
                self.turn.error = (message["stopReason"] == "error").then(|| message["errorMessage"].as_str().unwrap_or("Pi stopped with an error.").to_owned());
            }
            "tool_execution_start" => {
                let call = describe(message["toolName"].as_str().unwrap_or("Tool"), &message["args"], &self.opened.cwd, &self.opened.servers);
                self.update(with(&call, json!({"sessionUpdate": "tool_call", "toolCallId": message["toolCallId"], "status": "in_progress"})));
            }
            "tool_execution_end" => {
                let failed = message["isError"] == true;
                let mut update = json!({"sessionUpdate": "tool_call_update", "toolCallId": message["toolCallId"], "status": if failed { "failed" } else { "completed" }});
                // An edit already shows its diff.
                if (failed || !matches!(message["toolName"].as_str(), Some("edit" | "write")))
                    && let Some(content) = content(Vec::new(), &plain(&message["result"]))
                {
                    update["content"] = content;
                }
                self.update(update);
            }
            "compaction_end" if message["result"].is_object() => self.update(say("agent_thought_chunk", "Older messages were summarized to free up space.\n")),
            "agent_settled" => {
                let turn = std::mem::take(&mut self.turn);
                if let Some(size) = self.model["contextWindow"].as_u64().filter(|_| turn.context > 0) {
                    self.update(json!({"sessionUpdate": "usage_update", "used": turn.context, "size": size}));
                }
                let stopped = turn.stopping || message["aborted"] == true;
                let error = turn.error.filter(|_| !stopped);
                self.events.push_back(Event::Done(Outcome {
                    stop_reason: if stopped { "cancelled" } else if error.is_some() { "error" } else { "end_turn" }.into(),
                    usage: json!({
                        "inputTokens": turn.input, "outputTokens": turn.output,
                        "cachedInputTokens": turn.cached, "cachedWriteTokens": turn.written,
                        "totalCostUsd": turn.cost.filter(|_| !turn.missing_cost),
                    }),
                    error,
                }));
            }
            _ => {}
        }
        Ok(())
    }

    /// Applies the model and level of a turn. Pi keeps both in the conversation and not in the user's settings.
    fn choose(&mut self, spec: &Spec) -> Result<(), String> {
        if spec.fast {
            return Err("Fast mode is not available for this model.".into());
        }
        let wanted = (spec.model.clone(), spec.effort.clone());
        if self.current == wanted {
            return Ok(());
        }
        if let Some(name) = &spec.model && model_id(&self.model).as_ref() != Some(name) {
            let unknown = || format!("Pi does not offer the model {name}. Choose another one.");
            let (provider, id) = name.split_once('/').ok_or_else(unknown)?;
            self.model = self.call("set_model", json!({"provider": provider, "modelId": id}))
                .map_err(|error| if error.starts_with("Model not found") { unknown() } else { error })?;
        }
        if let Some(effort) = &spec.effort {
            let level = if effort == "none" { "off" } else { effort };
            let offered = self.call("get_available_thinking_levels", json!({}))?["levels"].take();
            // Pi would quietly use the nearest level. A model that cannot think has nothing to set.
            if offered.as_array().is_some_and(|levels| levels.iter().any(|known| known == level)) {
                self.call("set_thinking_level", json!({"level": level}))?;
            } else if offered != json!(["off"]) {
                return Err(format!("This model does not offer the thinking level {effort}. Choose another one."));
            }
        }
        self.current = wanted;
        Ok(())
    }
}

impl<W: Wire> Driver for Pi<W> {
    fn start(&mut self, spec: &Spec) -> Result<(), String> {
        // Anything left from the last turn is stale.
        while let Some(message) = self.wire.receive(Duration::ZERO)? {
            self.message(message)?;
        }
        self.cancel_asked()?;
        self.choose(spec)?;
        if !spec.images.is_empty() && !self.model["input"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "image")) {
            return Err("This model cannot read images.".into());
        }
        self.events.clear();
        self.turn = Turn::default();
        let images: Vec<Value> = spec.images.iter().map(|image| json!({"type": "image", "mimeType": image["mimeType"], "data": image["data"]})).collect();
        let sent = self.call("prompt", json!({"message": spec.text, "images": images}))?;
        // One of the user's extensions answered it, so no turn runs.
        if sent["disposition"] == "handled" {
            self.events.push_back(Event::Done(Outcome { stop_reason: "end_turn".into(), ..Default::default() }));
        }
        Ok(())
    }

    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String> {
        if self.events.is_empty() && let Some(message) = self.wire.receive(wait)? {
            self.message(message)?;
        }
        Ok(self.events.pop_front())
    }

    fn allow(&mut self, id: &str, allow: bool) -> Result<(), String> {
        if self.asked.remove(id).is_none() {
            return Ok(());
        }
        self.respond(id, json!({"confirmed": allow}))
    }

    fn answer(&mut self, id: &str, answers: Option<Answers>) -> Result<(), String> {
        let Some(Asked::Question { confirm }) = self.asked.remove(id) else { return Ok(()) };
        let given = answers.unwrap_or_default().into_iter().next().flatten();
        self.respond(id, match given {
            Some(text) if confirm => json!({"confirmed": text == "Yes"}),
            Some(text) => json!({"value": text}),
            None => json!({"cancelled": true}),
        })
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.turn.stopping = true;
        self.cancel_asked()?;
        // Pi would go on with messages that still wait.
        self.begin("clear_queue", json!({}))?;
        self.begin("abort", json!({})).map(drop)
    }

    fn handle(&self) -> Option<Value> {
        self.saved.then(|| json!({"sessionId": self.session}))
    }

    fn models(&mut self) -> Result<Value, String> {
        let found = self.call("get_available_models", json!({}))?["models"].take();
        let current = model_id(&self.model);
        let rows: Vec<Value> = found.as_array().into_iter().flatten().filter_map(|model| {
            let id = model_id(model)?;
            // Several providers offer the same model, so the name keeps the provider.
            Some(json!({"id": id, "name": id, "fast": false, "current": current.as_ref() == Some(&id), "efforts": efforts(model), "inputModalities": crate::agent_models::input_modalities(model)}))
        }).collect();
        if rows.is_empty() {
            return Err("Pi has no models yet. Run pi in a terminal, then /login.".into());
        }
        Ok(Value::Array(rows))
    }

    fn fits(&self, spec: &Spec) -> bool {
        let open = &self.opened;
        // Pi asks about every tool in all access modes. Only a chat without tools starts differently.
        open.cwd == spec.cwd && open.servers == spec.servers && (open.access == "none") == (spec.access == "none")
            // Without a model of its own, the next turn must not keep the last one.
            && (spec.model.is_some() || self.current.0.is_none()) && (spec.effort.is_some() || self.current.1.is_none())
    }

    fn alive(&mut self) -> bool {
        self.wire.alive()
    }
}

#[cfg(test)]
mod tests {
    use super::super::script::Script;
    use super::*;

    const CWD: &str = if cfg!(windows) { "C:\\repo" } else { "/repo" };

    fn spec() -> Spec {
        Spec { provider: "pi".into(), cwd: CWD.into(), text: "hi".into(), servers: vec![json!({"name": "ce-ade-questions", "command": "x"})], ..Default::default() }
    }
    fn reply(id: u64, data: Value) -> Value {
        json!({"id": format!("ce-ade-{id}"), "type": "response", "success": true, "data": data})
    }
    fn state(messages: u64) -> Value {
        json!({"sessionId": "s", "messageCount": messages, "model": {"provider": "p", "id": "m", "contextWindow": 10, "input": ["text"]}})
    }
    fn started() -> (Pi<Script>, Script) {
        let script = Script::default();
        script.push([reply(1, state(0))]);
        (Pi::connect(script.clone(), &spec(), "s".into(), false, Vec::new()).unwrap(), script)
    }
    fn drain(pi: &mut Pi<Script>, script: &Script) -> Vec<Event> {
        let mut events = Vec::new();
        while !script.inbox.lock().unwrap().is_empty() || !pi.events.is_empty() {
            events.extend(pi.next(Duration::ZERO).unwrap());
        }
        events
    }
    fn gate(id: &str, call: &str) -> Value {
        json!({"type": "extension_ui_request", "id": id, "method": "confirm", "title": GATE_TITLE, "message": call})
    }

    #[test]
    fn a_turn_becomes_updates_and_ends_once() {
        let (mut pi, script) = started();
        assert!(pi.handle().is_none(), "nothing is saved yet");
        let text = |text: &str| json!({"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": text}});
        let end = |more: Value| json!({"type": "message_end", "message": with(&json!({"role": "assistant", "content": [{"type": "text", "text": "Hello"}],
            "usage": {"input": 2, "cacheRead": 1, "cacheWrite": 2, "output": 1, "totalTokens": 6}}), more)});
        script.push([
            json!({"type": "message_start", "message": {"role": "assistant"}}), text("Hel"), text("lo"), end(json!({"stopReason": "error", "errorMessage": "busy"})),
            json!({"type": "tool_execution_start", "toolCallId": "t", "toolName": "edit", "args": {"path": "a", "edits": [{"oldText": "1", "newText": "2"}]}}),
            json!({"type": "tool_execution_end", "toolCallId": "t", "toolName": "edit", "result": {"content": [{"type": "text", "text": "ok"}]}, "isError": false}),
            json!({"type": "message_start", "message": {"role": "assistant"}}), end(json!({"stopReason": "stop"})),
            json!({"type": "agent_end"}), json!({"type": "agent_settled", "aborted": false}),
        ]);
        let events = drain(&mut pi, &script);
        let texts: String = events.iter().filter_map(|event| if let Event::Update(update) = event { update["content"]["text"].as_str() } else { None }).collect();
        assert_eq!(texts, "HelloHello", "streamed text is shown once, and whole text is not lost");
        assert!(events.iter().any(|event| matches!(event, Event::Update(update) if update["content"][0]["newText"] == "2")));
        assert!(events.iter().any(|event| matches!(event, Event::Update(update) if update["used"] == 6 && update["size"] == 10)));
        assert!(matches!(events.last(), Some(Event::Done(done)) if done.stop_reason == "end_turn" && done.error.is_none() && done.usage["inputTokens"] == 4
            && done.usage["cachedWriteTokens"] == 4 && done.usage["totalCostUsd"].is_null()));
        assert_eq!(pi.handle(), Some(json!({"sessionId": "s"})));
        script.push([end(json!({"stopReason": "error", "errorMessage": "No credit"})), json!({"type": "agent_settled"})]);
        assert!(matches!(drain(&mut pi, &script).last(), Some(Event::Done(done)) if done.error.as_deref() == Some("No credit")));
    }

    #[test]
    fn approvals_say_exactly_what_pi_asked() {
        let (mut pi, script) = started();
        let call = |name: &str, input: Value| json!({"toolCallId": "c", "toolName": name, "input": input, "cwd": CWD}).to_string();
        script.push([
            gate("1", &call("bash", json!({"command": "ls", "timeout": 5, "env": "x"}))),
            gate("2", &call("edit", json!({"path": "a", "edits": [{"oldText": "1", "newText": "2"}], "alsoWrite": "b"}))),
            gate("3", &call("grep", json!({"pattern": "x", "path": "a", "limit": 1, "follow": true}))),
            gate("4", &call("mcp__ce_ade_questions__ask_question", json!({}))),
            gate("5", &call("deploy", json!({"name": "ce-ade-questions.ask_question"}))),
            gate("6", "not json"),
        ]);
        let calls: Vec<Value> = drain(&mut pi, &script).into_iter().map(|event| if let Event::Permission { call, .. } = event { call } else { panic!("{event:?}") }).collect();
        assert_eq!((&calls[0]["kind"], &calls[0]["rawInput"]), (&json!("execute"), &json!({"command": "ls", "env": "x", "cwd": CWD})));
        assert_eq!(calls[1]["rawInput"], json!({"path": "a", "old_string": "1", "new_string": "2", "alsoWrite": "b"}));
        assert_eq!(calls[2]["rawInput"], json!({"pattern": "x", "path": "a", "follow": true}));
        assert_eq!(calls[3]["rawInput"]["name"], "ce-ade-questions.ask_question");
        assert_eq!(calls[4]["rawInput"]["name"], "deploy", "an argument cannot rename the tool");
        assert_eq!((&calls[5]["kind"], &calls[5]["rawInput"]), (&json!("other"), &json!({"name": "unknown"})));
        pi.allow("1", true).unwrap();
        assert_eq!(script.last(), json!({"type": "extension_ui_response", "id": "1", "confirmed": true}));
        pi.allow("2", false).unwrap();
        assert_eq!(script.last()["confirmed"], false);
        let count = script.sent.lock().unwrap().len();
        pi.allow("1", true).unwrap();
        assert_eq!(script.sent.lock().unwrap().len(), count, "a request is answered once");
    }

    #[test]
    fn plan_mode_reads_keep_a_verifiable_path() {
        let read = describe("read", &json!({"path": "src/a.rs", "offset": 1, "limit": 20}), CWD, &[]);
        assert_eq!(read["kind"], "read");
        assert_eq!(read["rawInput"], json!({"path": "src/a.rs", "offset": 1, "limit": 20}));
        let grep = describe("grep", &json!({"pattern": "plan", "glob": "*.rs", "ignoreCase": true, "limit": 5}), CWD, &[]);
        assert_eq!(grep["kind"], "search");
        assert_eq!(grep["rawInput"], json!({"pattern": "plan", "path": CWD}));
        let listed = describe("ls", &json!({}), CWD, &[]);
        assert_eq!(listed["rawInput"]["path"], CWD);
    }

    #[test]
    fn two_servers_that_fit_one_name_leave_it_unclear() {
        let servers = [json!({"name": "ce.ade.questions"}), json!({"name": "ce-ade-questions"})];
        assert_eq!(tool_name("mcp__ce_ade_questions__ask_question", &servers), "mcp__ce_ade_questions__ask_question");
        assert_eq!(tool_name("mcp__ce_ade_questions__ask_question", &servers[1..]), "ce-ade-questions.ask_question");
        assert!(server_config(&[json!({"name": "old", "type": "sse", "url": "x"})]).unwrap_err().contains("sse"));
    }

    #[test]
    fn stopping_refuses_what_waits_and_is_not_an_error() {
        let (mut pi, script) = started();
        script.push([gate("1", "{}")]);
        drain(&mut pi, &script);
        pi.interrupt().unwrap();
        let sent = script.sent.lock().unwrap().clone();
        assert!(sent.iter().any(|message| message["id"] == "1" && message["cancelled"] == true));
        assert_eq!(sent.last().unwrap()["type"], "abort");
        script.push([json!({"type": "message_end", "message": {"role": "assistant", "stopReason": "error"}}), json!({"type": "agent_settled", "aborted": true})]);
        assert!(matches!(drain(&mut pi, &script).last(), Some(Event::Done(done)) if done.stop_reason == "cancelled" && done.error.is_none()));
    }

    #[test]
    fn a_lost_conversation_is_not_replaced_by_an_empty_one() {
        for (messages, fine) in [(0, false), (2, true)] {
            let script = Script::default();
            script.push([reply(1, state(messages))]);
            assert_eq!(Pi::connect(script, &spec(), "s".into(), true, Vec::new()).is_ok(), fine);
        }
    }

    #[test]
    fn a_model_or_level_that_pi_lacks_is_an_error() {
        let (mut pi, script) = started();
        script.push([json!({"id": "ce-ade-2", "type": "response", "success": false, "error": "Model not found: p/x"})]);
        assert!(pi.choose(&Spec { model: Some("p/x".into()), ..spec() }).unwrap_err().contains("does not offer the model p/x"));
        script.push([reply(3, json!({"levels": ["low", "high"]}))]);
        assert!(pi.choose(&Spec { effort: Some("max".into()), ..spec() }).unwrap_err().contains("max"));
        script.push([reply(4, json!({"levels": ["off"]}))]);
        pi.choose(&Spec { effort: Some("max".into()), ..spec() }).unwrap();
        assert!(pi.choose(&Spec { fast: true, ..spec() }).is_err());
        assert_eq!(efforts(&json!({"reasoning": true, "thinkingLevelMap": {"off": null, "xhigh": "xhigh"}})), ["minimal", "low", "medium", "high", "xhigh"]);
    }
}
