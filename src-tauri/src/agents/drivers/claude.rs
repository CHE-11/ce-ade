//! Claude Code over its stream-json protocol. Written against Claude Code 2.1.357.
use super::*;
use crate::daemon::driver::{Answers, Driver, Event, Outcome, Spec};
use std::collections::{HashMap, HashSet};

/// Claude skips approval for anything its own settings allow. An `ask` rule outranks those.
const ASK: [&str; 6] = ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch"];
const WRITES: [&str; 3] = ["Edit", "Write", "NotebookEdit"];
const SECRETS: [&str; 22] = [".env", ".env.*", "*.env", "*.pem", "*.key", "*.p12", "*.pfx", ".npmrc", ".netrc", ".git-credentials",
    "credentials", "credentials.json", "auth.json", "id_rsa", "id_ed25519", "id_ecdsa",
    ".ssh/**", ".aws/**", ".azure/**", ".gnupg/**", ".docker/**", ".kube/**"];

struct Asked {
    input: Value,
    question: bool,
}

pub(in crate::agents) struct Claude<W> {
    wire: W,
    _servers: Option<Secret>,
    opened: Spec,
    model: Option<String>,
    models: Value,
    session: Option<String>,
    next: u64,
    events: VecDeque<Event>,
    asked: HashMap<String, Asked>,
    /// Messages whose text was already streamed.
    streamed: HashSet<String>,
    current: String,
    /// Tokens in the last request. The result adds up every request of the turn.
    context: u64,
    stopping: bool,
}

/// The rules on top of the user's own Claude settings. `None` when Full Access asks about nothing.
fn permissions(spec: &Spec) -> Option<Value> {
    if spec.access == "full" {
        return spec.ask_first.then(|| json!({"permissions": {"ask": ASK}}));
    }
    let mut deny: Vec<String> = SECRETS.iter().map(|name| format!("Read(**/{name})")).collect();
    if !matches!(spec.access.as_str(), "edit" | "policy") {
        deny.extend(WRITES.map(str::to_owned));
    }
    let mut ask = ASK.to_vec();
    if spec.rules["computer"] == true { ask.push("Read"); }
    Some(json!({"permissions": {"ask": ask, "deny": deny}}))
}

fn server_config(servers: &[Value]) -> Value {
    let servers: Map<String, Value> = servers.iter().filter_map(|server| {
        let config = if matches!(server["type"].as_str(), Some("http" | "sse")) {
            json!({"type": server["type"], "url": server["url"], "headers": pairs(&server["headers"])})
        } else {
            json!({"type": "stdio", "command": server["command"], "args": server["args"].as_array().cloned().unwrap_or_default(), "env": pairs(&server["env"])})
        };
        Some((server["name"].as_str()?.to_owned(), config))
    }).collect();
    json!({"mcpServers": servers})
}

pub(in crate::agents) fn open(spec: &Spec, handle: Option<&Value>, folder: &Path) -> Result<Claude<Process>, String> {
    let mut args: Vec<String> = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", "default"].map(str::to_owned).into();
    if let Some(rules) = permissions(spec) {
        args.extend(["--settings".into(), rules.to_string()]);
    }
    if spec.rules["securityTest"] == true {
        args.extend(["--strict-mcp-config".into(), "--tools".into(), String::new(), "--disable-slash-commands".into()]);
    } else if spec.rules["computer"] == true {
        let tools = if spec.access == "edit" { "Read,Edit,Write" } else { "Read" };
        args.extend(["--strict-mcp-config".into(), "--tools".into(), tools.into()]);
    } else if spec.access == "none" {
        // Only Claude's own tools. The servers below stay.
        args.extend(["--tools".into(), String::new()]);
    }
    if spec.temporary {
        args.push("--no-session-persistence".into());
    }
    let mut secret = None;
    if !spec.servers.is_empty() {
        let file = Secret::write(folder, "claude", "json", &server_config(&spec.servers).to_string())?;
        args.extend(["--mcp-config".into(), file.0.display().to_string()]);
        secret = Some(file);
    }
    for (flag, value) in [("--model", &spec.model), ("--effort", &spec.effort)] {
        if let Some(value) = value {
            args.extend([flag.to_owned(), value.clone()]);
        }
    }
    let session = handle.and_then(|handle| handle["sessionId"].as_str()).map(str::to_owned);
    if let Some(session) = &session {
        args.extend(["--resume".into(), session.clone()]);
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let command = launch_claude(spec, &args)?;
    Claude::connect(Process::spawn(command)?, spec, session, secret)
}

fn launch_claude(spec: &Spec, args: &[&str]) -> Result<Command, String> {
    #[cfg(all(test, windows))]
    if std::env::var_os("CE_ADE_ROUTING_FIXTURE").is_some() {
        return routing_fixture(spec, args);
    }
    launch(crate::agent_cli::usage_program("claude"), "Claude Code", args, &spec.cwd)
}

/// The ignored routing test starts this stand-in instead of Claude Code.
#[cfg(all(test, windows))]
fn routing_fixture(spec: &Spec, args: &[&str]) -> Result<Command, String> {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fixtures/routing-agent.mjs");
    let session = spec.rules.pointer("/request/session").and_then(Value::as_str).unwrap_or_default();
    let mut command = Command::new("node");
    command.arg(script).arg("--session").arg(session).args(args).current_dir(&spec.cwd);
    crate::agent_cli::hide_window(&mut command);
    Ok(command)
}

fn tokens(usage: &Value) -> u64 {
    ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"].iter().filter_map(|key| usage[*key].as_u64()).sum()
}

fn tool_kind(name: &str) -> &'static str {
    match name {
        "Read" => "read",
        "Edit" | "Write" | "NotebookEdit" => "edit",
        "Glob" | "Grep" => "search",
        "Bash" | "PowerShell" => "execute",
        "WebFetch" | "WebSearch" => "fetch",
        "Task" | "Agent" => "think",
        _ => "other",
    }
}

/// A tool as the chat shows it and as `access` checks it.
fn describe(name: &str, input: &Value, cwd: &str) -> Value {
    let kind = tool_kind(name);
    let text = |key: &str| input[key].as_str().unwrap_or_default();
    let (title, raw) = match kind {
        "execute" => (text("command").to_owned(), input.clone()),
        // Every other argument only narrows the result.
        "search" => {
            let path = if input["path"].is_null() { json!(cwd) } else { input["path"].clone() };
            (format!("{name} {}", text("pattern")), json!({"pattern": input["pattern"], "path": path}))
        }
        "read" => {
            // `allow_large` only lets Claude open a big file. `access` still checks the path.
            let mut raw = input.clone();
            if let Some(object) = raw.as_object_mut() {
                object.remove("allow_large");
            }
            (format!("{name} {}", text("file_path")), raw)
        }
        "edit" => (format!("{name} {}", text("file_path")), input.clone()),
        "fetch" => (format!("{name} {}{}", text("url"), text("query")), input.clone()),
        "think" => (if text("description").is_empty() { "Subagent".into() } else { text("description").to_owned() }, input.clone()),
        // The name comes last, so an argument cannot replace it.
        _ => (name.to_owned(), with(input, json!({"name": name}))),
    };
    let mut call = json!({"kind": kind, "title": title.trim(), "rawInput": raw});
    let path = text("file_path");
    let changed = match name {
        "Edit" => Some(diff(path, text("old_string"), text("new_string"))),
        "Write" => Some(diff(path, "", text("content"))),
        _ => None,
    };
    if let Some(changed) = changed {
        call["content"] = json!([changed]);
    }
    if !path.is_empty() {
        call["locations"] = json!([{"path": path}]);
    }
    call
}

impl<W: Wire> Claude<W> {
    fn connect(wire: W, spec: &Spec, session: Option<String>, servers: Option<Secret>) -> Result<Self, String> {
        let mut claude = Self {
            wire, session, _servers: servers, opened: spec.clone(), model: spec.model.clone(), models: Value::Null, next: 0, events: VecDeque::new(),
            asked: HashMap::new(), streamed: HashSet::new(), current: String::new(), context: 0, stopping: false,
        };
        claude.models = claude.control(json!({"subtype": "initialize", "hooks": null}))?["models"].take();
        Ok(claude)
    }

    fn begin(&mut self, request: Value) -> Result<String, String> {
        self.next += 1;
        let id = format!("ce-ade-{}", self.next);
        self.wire.send(&json!({"type": "control_request", "request_id": id, "request": request}))?;
        Ok(id)
    }

    fn control(&mut self, request: Value) -> Result<Value, String> {
        let id = self.begin(request)?;
        let end = Instant::now() + REQUEST_WAIT;
        while Instant::now() < end {
            let Some(mut message) = self.wire.receive(Duration::from_millis(250))? else { continue };
            if message["type"] == "control_response" && message["response"]["request_id"] == id.as_str() {
                return match message["response"]["error"].as_str() {
                    Some(error) => Err(error.to_owned()),
                    None => Ok(message["response"]["response"].take()),
                };
            }
            self.message(message)?;
        }
        Err("Claude did not answer in time.".into())
    }

    fn respond(&self, id: &str, response: Value) -> Result<(), String> {
        self.wire.send(&json!({"type": "control_response", "response": {"subtype": "success", "request_id": id, "response": response}}))
    }

    fn refuse(&self, id: &str, message: &str) -> Result<(), String> {
        self.respond(id, json!({"behavior": "deny", "message": message}))
    }

    fn message(&mut self, mut message: Value) -> Result<(), String> {
        if let Some(session) = message["session_id"].as_str().filter(|session| !session.is_empty()) {
            self.session = Some(session.to_owned());
        }
        // A subagent's own steps are not part of this chat. Its approvals still arrive below.
        let nested = message["parent_tool_use_id"].is_string();
        match message["type"].as_str().unwrap_or_default() {
            "control_request" => {
                let id = message["request_id"].as_str().unwrap_or_default().to_owned();
                let mut request = message["request"].take();
                if request["subtype"] != "can_use_tool" {
                    return self.wire.send(&json!({"type": "control_response", "response": {"subtype": "error", "request_id": id, "error": "ce-ade does not support this request."}}));
                }
                let (name, input) = (request["tool_name"].as_str().unwrap_or("unknown").to_owned(), request["input"].take());
                let question = name == "AskUserQuestion";
                self.asked.insert(id.clone(), Asked { input: input.clone(), question });
                self.events.push_back(if question {
                    Event::Question { id, body: json!({"questions": input["questions"]}) }
                } else {
                    let mut call = describe(&name, &input, &self.opened.cwd);
                    call["toolCallId"] = if request["tool_use_id"].is_string() { request["tool_use_id"].take() } else { json!(id) };
                    Event::Permission { id, call, preview: request["description"].as_str().unwrap_or_default().to_owned() }
                });
            }
            "control_cancel_request" => {
                if let Some(id) = message["request_id"].as_str() && self.asked.remove(id).is_some() {
                    self.events.push_back(Event::Resolved(id.to_owned()));
                }
            }
            "stream_event" if !nested => {
                let event = &message["event"];
                if event["type"] == "message_start" {
                    self.current = event["message"]["id"].as_str().unwrap_or_default().to_owned();
                }
                let (kind, text) = match event["delta"]["type"].as_str() {
                    Some("text_delta") => ("agent_message_chunk", &event["delta"]["text"]),
                    Some("thinking_delta") => ("agent_thought_chunk", &event["delta"]["thinking"]),
                    _ => return Ok(()),
                };
                if let Some(text) = text.as_str().filter(|text| !text.is_empty()) {
                    self.streamed.insert(self.current.clone());
                    self.events.push_back(Event::Update(say(kind, text)));
                }
            }
            "assistant" if !nested => {
                let used = tokens(&message["message"]["usage"]);
                if used > 0 {
                    self.context = used;
                }
                let streamed = self.streamed.contains(message["message"]["id"].as_str().unwrap_or_default());
                for block in message["message"]["content"].as_array().into_iter().flatten() {
                    let update = match block["type"].as_str().unwrap_or_default() {
                        "text" if !streamed => say("agent_message_chunk", block["text"].as_str().unwrap_or_default()),
                        "thinking" if !streamed => say("agent_thought_chunk", block["thinking"].as_str().unwrap_or_default()),
                        "tool_use" if block["name"] == "TodoWrite" => json!({"sessionUpdate": "plan", "entries": block["input"]["todos"].as_array().into_iter().flatten()
                            .map(|todo| json!({"content": todo["content"], "priority": "medium", "status": todo["status"]})).collect::<Vec<_>>()}),
                        "tool_use" => with(&describe(block["name"].as_str().unwrap_or("Tool"), &block["input"], &self.opened.cwd),
                            json!({"sessionUpdate": "tool_call", "toolCallId": block["id"], "status": "in_progress"})),
                        _ => continue,
                    };
                    self.events.push_back(Event::Update(update));
                }
            }
            "user" if !nested => {
                for block in message["message"]["content"].as_array().into_iter().flatten().filter(|block| block["type"] == "tool_result") {
                    let failed = block["is_error"] == true;
                    let mut update = json!({"sessionUpdate": "tool_call_update", "toolCallId": block["tool_use_id"], "status": if failed { "failed" } else { "completed" }});
                    // An edit already shows its diff. Its result only repeats the file.
                    if let Some(content) = content(Vec::new(), &plain(&block["content"])).filter(|_| failed || message["tool_use_result"]["structuredPatch"].is_null()) {
                        update["content"] = content;
                    }
                    self.events.push_back(Event::Update(update));
                }
            }
            "system" if message["subtype"] == "compact_boundary" => {
                self.events.push_back(Event::Update(say("agent_thought_chunk", "Older messages were summarized to free up space.\n")));
            }
            "result" => {
                let usage = &message["usage"];
                let size = message["modelUsage"].as_object().into_iter().flatten().filter_map(|(_, model)| model["contextWindow"].as_u64()).max();
                if let Some(size) = size && self.context > 0 {
                    self.events.push_back(Event::Update(json!({"sessionUpdate": "usage_update", "used": self.context, "size": size})));
                }
                let failed = message["is_error"] == true || message["subtype"] != "success";
                let error = message["result"].as_str().or(message["errors"][0].as_str()).unwrap_or("Claude stopped with an error.");
                self.events.push_back(Event::Done(Outcome {
                    stop_reason: if self.stopping { "cancelled" } else if failed { "error" } else { "end_turn" }.into(),
                    error: (failed && !self.stopping).then(|| error.to_owned()),
                    usage: json!({
                        "inputTokens": usage["input_tokens"], "outputTokens": usage["output_tokens"],
                        "cachedInputTokens": usage["cache_read_input_tokens"],
                        "cachedWriteTokens": usage["cache_creation_input_tokens"],
                        "totalCostUsd": message["total_cost_usd"],
                    }),
                }));
            }
            _ => {}
        }
        Ok(())
    }
}

impl<W: Wire> Driver for Claude<W> {
    fn start(&mut self, spec: &Spec) -> Result<(), String> {
        // A background task can go on after its turn. Nothing it asked for then is still wanted.
        while let Some(message) = self.wire.receive(Duration::ZERO)? {
            self.message(message)?;
        }
        for id in std::mem::take(&mut self.asked).into_keys() {
            self.refuse(&id, "The turn that asked for this has ended.")?;
        }
        if self.model != spec.model {
            self.control(json!({"subtype": "set_model", "model": spec.model}))?;
            self.model = spec.model.clone();
        }
        self.events.clear();
        self.streamed.clear();
        self.stopping = false;
        let mut content: Vec<Value> = spec.images.iter()
            .map(|image| json!({"type": "image", "source": {"type": "base64", "media_type": image["mimeType"], "data": image["data"]}})).collect();
        content.push(json!({"type": "text", "text": spec.text}));
        self.wire.send(&json!({"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": null, "session_id": self.session.as_deref().unwrap_or_default()}))
    }

    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String> {
        if self.events.is_empty() && let Some(message) = self.wire.receive(wait)? {
            self.message(message)?;
        }
        Ok(self.events.pop_front())
    }

    fn allow(&mut self, id: &str, allow: bool) -> Result<(), String> {
        let Some(asked) = self.asked.remove(id) else { return Ok(()) };
        if allow && !asked.question {
            // The input goes back unchanged, so what runs is exactly what was approved.
            return self.respond(id, json!({"behavior": "allow", "updatedInput": asked.input}));
        }
        self.refuse(id, "The user or the access mode refused this.")
    }

    fn answer(&mut self, id: &str, answers: Option<Answers>) -> Result<(), String> {
        let Some(asked) = self.asked.remove(id) else { return Ok(()) };
        let questions = asked.input["questions"].as_array().cloned().unwrap_or_default();
        let given: Map<String, Value> = questions.iter().zip(answers.unwrap_or_default())
            .filter_map(|(question, answer)| Some((question["question"].as_str()?.to_owned(), json!(answer.filter(|text| !text.trim().is_empty())?)))).collect();
        // Claude looks each answer up by its question. Say so when one is missing.
        if given.is_empty() || given.len() != questions.len() {
            let said: Vec<String> = given.iter().map(|(question, answer)| format!("{question}: {}", answer.as_str().unwrap_or_default())).collect();
            return self.refuse(id, &if said.is_empty() { "The user skipped the questions. Use your best judgment.".to_owned() }
                else { format!("The user answered only some questions.\n{}", said.join("\n")) });
        }
        self.respond(id, json!({"behavior": "allow", "updatedInput": with(&asked.input, json!({"answers": given}))}))
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.stopping = true;
        self.begin(json!({"subtype": "interrupt"})).map(drop)
    }

    fn models(&mut self) -> Result<Value, String> {
        Ok(self.models.as_array().into_iter().flatten().enumerate().map(|(index, model)| json!({
            "id": model["value"], "name": model["displayName"], "fast": model["supportsFastMode"] == true,
            // Claude lists the default first.
            "current": index == 0, "efforts": model["supportedEffortLevels"].as_array().cloned().unwrap_or_default(),
        })).collect())
    }

    fn handle(&self) -> Option<Value> {
        self.session.as_ref().map(|session| json!({"sessionId": session}))
    }

    fn fits(&self, spec: &Spec) -> bool {
        let open = &self.opened;
        (&open.cwd, &open.access, open.ask_first, &open.servers, &open.effort) == (&spec.cwd, &spec.access, spec.ask_first, &spec.servers, &spec.effort)
    }

    fn alive(&mut self) -> bool {
        self.wire.alive()
    }
}

#[cfg(test)]
mod tests {
    use super::super::script::Script;
    use super::*;

    fn open(access: &str) -> (Claude<Script>, Script) {
        let script = Script::default();
        script.push([json!({"type": "control_response", "response": {"subtype": "success", "request_id": "ce-ade-1"}})]);
        let spec = Spec { cwd: "/repo".into(), access: access.into(), text: "Hi".into(), ..Default::default() };
        let mut claude = Claude::connect(script.clone(), &spec, None, None).unwrap();
        claude.start(&spec).unwrap();
        (claude, script)
    }
    fn drain(claude: &mut Claude<Script>, script: &Script) -> Vec<Event> {
        let mut events = Vec::new();
        while !script.inbox.lock().unwrap().is_empty() || !claude.events.is_empty() {
            events.extend(claude.next(Duration::ZERO).unwrap());
        }
        events
    }
    fn ask(id: &str, tool: &str, input: Value) -> Value {
        json!({"type": "control_request", "request_id": id, "request": {"subtype": "can_use_tool", "tool_name": tool, "input": input, "tool_use_id": format!("use-{id}")}})
    }

    #[test]
    fn limited_modes_keep_secrets_and_writes_away_from_claudes_own_settings() {
        let rules = |access: &str, ask_first: bool| permissions(&Spec { access: access.into(), ask_first, ..Default::default() });
        for access in ["read", "edit", "policy", "something-new"] {
            let rules = rules(access, false).unwrap()["permissions"].clone();
            let deny = rules["deny"].as_array().unwrap();
            assert!(deny.contains(&json!("Read(**/.env)")) && rules["ask"] == json!(ASK), "{access}");
            assert_eq!(deny.contains(&json!("Write")), !matches!(access, "edit" | "policy"), "{access}");
        }
        assert!(rules("full", false).is_none());
        assert_eq!(rules("full", true).unwrap()["permissions"]["ask"], json!(ASK));
    }

    #[test]
    fn streamed_text_is_shown_once_and_a_subagent_stays_out() {
        let (mut claude, script) = open("read");
        let delta = |text: &str, parent: Value| json!({"type": "stream_event", "parent_tool_use_id": parent, "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}});
        script.push([
            json!({"type": "stream_event", "event": {"type": "message_start", "message": {"id": "m"}}}),
            delta("Hel", Value::Null), delta("inner", json!("sub")), delta("lo", Value::Null),
            json!({"type": "assistant", "session_id": "s", "message": {"id": "m", "content": [{"type": "text", "text": "Hello"}, {"type": "tool_use", "id": "u", "name": "Edit", "input": {"file_path": "a", "old_string": "1", "new_string": "2"}}]}}),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "u", "content": "ok"}]}}),
            json!({"type": "assistant", "message": {"id": "n", "content": [{"type": "text", "text": "Whole"}]}}),
            json!({"type": "result", "subtype": "success", "result": "Whole", "usage": {"input_tokens": 1, "output_tokens": 2, "cache_creation_input_tokens": 3, "cache_read_input_tokens": 4}}),
        ]);
        let events = drain(&mut claude, &script);
        let texts: String = events.iter().filter_map(|event| if let Event::Update(update) = event { update["content"]["text"].as_str() } else { None }).collect();
        assert_eq!(texts, "HelloWhole");
        assert!(events.iter().any(|event| matches!(event, Event::Update(update) if update["toolCallId"] == "u" && update["content"][0]["newText"] == "2")));
        assert!(matches!(events.last(), Some(Event::Done(outcome)) if outcome.stop_reason == "end_turn" && outcome.usage["outputTokens"] == 2
            && outcome.usage["inputTokens"] == 1 && outcome.usage["cachedWriteTokens"] == 3 && outcome.usage["cachedInputTokens"] == 4));
        assert_eq!(claude.handle(), Some(json!({"sessionId": "s"})));
    }

    #[test]
    fn approvals_return_the_exact_input() {
        let (mut claude, script) = open("edit");
        let input = json!({"command": "cargo test", "description": "Test"});
        script.push([
            ask("a", "Bash", input.clone()),
            ask("b", "mcp__mail__send", json!({"name": "mcp__ce-ade-questions__ask_question"})),
            ask("c", "Read", json!({"file_path": "x"})),
            json!({"type": "control_cancel_request", "request_id": "c"}),
        ]);
        let events = drain(&mut claude, &script);
        assert!(matches!(&events[0], Event::Permission { call, .. } if call["kind"] == "execute" && call["rawInput"] == input && call["toolCallId"] == "use-a"));
        assert!(matches!(&events[1], Event::Permission { call, .. } if call["kind"] == "other" && call["rawInput"]["name"] == "mcp__mail__send"));
        assert!(matches!(&events[3], Event::Resolved(id) if id == "c"));
        claude.allow("a", true).unwrap();
        assert_eq!(script.last()["response"]["response"], json!({"behavior": "allow", "updatedInput": input}));
        claude.allow("b", false).unwrap();
        assert_eq!(script.last()["response"]["response"]["behavior"], "deny");
        let count = script.sent.lock().unwrap().len();
        claude.allow("c", true).unwrap();
        assert_eq!(script.sent.lock().unwrap().len(), count);
    }

    #[test]
    fn plan_mode_reads_keep_a_verifiable_path() {
        let read = describe("Read", &json!({"file_path": "src/a.rs", "offset": 1, "limit": 20}), "C:\\repo");
        assert_eq!(read["kind"], "read");
        assert_eq!(read["rawInput"], json!({"file_path": "src/a.rs", "offset": 1, "limit": 20}));
        let large = describe("Read", &json!({"file_path": "src/a.rs", "allow_large": true}), "C:\\repo");
        assert_eq!(large["rawInput"], json!({"file_path": "src/a.rs"}));
        let grep = describe("Grep", &json!({"pattern": "plan", "path": "src", "glob": "*.rs"}), "C:\\repo");
        assert_eq!(grep["rawInput"], json!({"pattern": "plan", "path": "src"}));
        let inspect = describe("mcp__tasks__task_status", &json!({"name": "Run Dev"}), "C:\\repo");
        assert_eq!(inspect["rawInput"]["name"], "mcp__tasks__task_status");
    }

    #[test]
    fn questions_need_every_answer() {
        let (mut claude, script) = open("read");
        let input = json!({"questions": [{"question": "A?"}, {"question": "B?"}]});
        script.push(["1", "2", "3"].map(|id| ask(id, "AskUserQuestion", input.clone())));
        assert!(drain(&mut claude, &script).iter().all(|event| matches!(event, Event::Question { .. })));
        claude.answer("1", Some(vec![Some("x".into()), Some("y".into())])).unwrap();
        assert_eq!(script.last()["response"]["response"]["updatedInput"]["answers"], json!({"A?": "x", "B?": "y"}));
        claude.answer("2", Some(vec![Some("x".into()), None])).unwrap();
        assert!(script.last()["response"]["response"]["message"].as_str().unwrap().contains("A?: x"));
        claude.answer("3", None).unwrap();
        assert_eq!(script.last()["response"]["response"]["behavior"], "deny");
    }

    #[test]
    fn a_stopped_turn_is_not_an_error() {
        let (mut claude, script) = open("read");
        claude.interrupt().unwrap();
        script.push([json!({"type": "result", "subtype": "error_during_execution", "is_error": true})]);
        assert!(matches!(&drain(&mut claude, &script)[..], [Event::Done(outcome)] if outcome.stop_reason == "cancelled" && outcome.error.is_none()));
    }
}
