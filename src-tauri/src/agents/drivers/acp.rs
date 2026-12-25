//! The Agent Client Protocol, for Antigravity and Grok Build. Written against Antigravity 1.6.4 and
//! Grok 2.0.25. The chat already speaks ACP, so most updates pass through as they are.
use super::*;
use crate::daemon::driver::{Answers, Driver, Event, Outcome, Spec};
use std::collections::HashMap;

const GROK: &str = "grok-build";
/// The mode in which each agent asks before it edits a file or runs something.
const MODE: &str = "default";
/// Fields that name a file. Agents disagree about the name.
const PATH_KEYS: [&str; 8] = ["target_file", "path", "Path", "file_path", "filePath", "fileName", "directory", "target_directory"];
/// What an agent adds to a request that does not change what it does.
const EXTRA_KEYS: [&str; 9] = ["variant", "diff", "commands", "description", "toolSummary", "WaitMsBeforeAsync", "is_background", "Overwrite", "replace_all"];

pub(in crate::agents) struct Acp<W> {
    rpc: Rpc<W>,
    opened: Spec,
    session: String,
    /// The request ID of the running prompt. Its reply ends the turn.
    prompt: Option<u64>,
    events: VecDeque<Event>,
    /// Permission requests that wait: the request's ID, and the options that allow and refuse it once.
    asked: HashMap<String, (Value, Option<String>, Option<String>)>,
    options: Value,
    models: Value,
    current: (Option<String>, Option<String>, bool),
    images: bool,
    stopping: bool,
}

pub(in crate::agents) fn open(spec: &Spec, handle: Option<&Value>, folder: &Path) -> Result<Acp<Process>, String> {
    if spec.provider == "antigravity" {
        let command = launch(crate::agent_cli::antigravity_program(), "Antigravity", &["acp"], &spec.cwd)?;
        return Acp::connect(Process::spawn(command)?, spec, handle);
    }
    if spec.provider != GROK {
        return Err(format!("ce-ade does not know how to start {}.", spec.provider));
    }
    let plugin = grok::Plugin::new(folder)?;
    let mut args: Vec<String> = if limited(spec) { grok::deny_secrets().collect() } else { vec![] };
    // A shared Grok process would not load the plugin.
    args.extend(["agent", "--no-leader", "--plugin-dir"].map(str::to_owned));
    args.extend([plugin.folder(), "stdio".into()]);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let command = launch(crate::agent_cli::grok_program(), "Grok Build", &args, &spec.cwd)?;
    if let Some(session) = handle.and_then(|handle| handle["sessionId"].as_str()) {
        plugin.forget(session);
    }
    let opened = Acp::connect(Process::spawn(command)?, spec, handle)?;
    plugin.wait(&opened.session, Duration::from_secs(20))?;
    Ok(opened)
}

/// Whether secret files stay hidden from the agent.
fn limited(spec: &Spec) -> bool {
    spec.access != "full"
}

/// `gemini-helium-high` as the model and its level. Older settings store both in one name.
fn split_level(model: &str) -> Option<(&str, &str)> {
    let (base, level) = model.rsplit_once('-')?;
    matches!(level, "minimal" | "low" | "medium" | "high" | "xhigh").then_some((base, level))
}

/// Antigravity writes Windows paths as `/C:/folder`.
fn local_path(path: &str) -> &str {
    match path.as_bytes() {
        [b'/', drive, b':', ..] if drive.is_ascii_alphabetic() => &path[1..],
        _ => path,
    }
}

/// Every file that a patch names. `None` when the preview does not show all of it.
fn patch_paths(diff: &str) -> Option<Vec<&str>> {
    let mut paths = Vec::new();
    for line in diff.lines() {
        if line.starts_with("...[") {
            return None;
        }
        if let Some(both) = line.strip_prefix("diff --git a/") {
            let (old, new) = both.split_once(" b/")?;
            paths.extend([old, new]);
        } else if let Some(path) = ["rename from ", "rename to ", "copy from ", "copy to ", "Moved to: "].iter().find_map(|prefix| line.strip_prefix(prefix)) {
            paths.push(path);
        }
    }
    Some(paths)
}

/// The tool call that `access` checks. A field this does not know stays in, and `access` refuses what
/// it does not know. A file is only named when every part of the request means the same one.
fn describe(tool: &Value, cwd: &str) -> Value {
    let raw = &tool["rawInput"];
    let title = grok::plain_title(tool["title"].as_str().unwrap_or_default());
    let call = |kind: &str, input: Value| json!({
        "toolCallId": tool["toolCallId"], "kind": kind, "title": if title.is_empty() { kind } else { title }, "rawInput": input,
    });
    let command = [&raw["command"], &raw["CommandLine"]].into_iter().find(|value| !value.is_null());
    // The agents describe an MCP call in fields that the model cannot set.
    let mcp = if raw["variant"] == "MCPTool" {
        raw["tool_name"].as_str().map(|name| (name.replacen("__", ".", 1), &raw["tool_input"]))
    } else if let (Some(server), Some(name), None) = (raw["ServerName"].as_str(), raw["ToolName"].as_str(), command) {
        Some((format!("{server}.{name}"), &raw["Arguments"]))
    } else {
        None
    };
    if let Some((name, input)) = mcp {
        return call("other", with(input, json!({"name": name})));
    }
    let mut rest: Map<String, Value> = raw.as_object().into_iter().flatten()
        .filter(|(key, _)| !EXTRA_KEYS.contains(&key.as_str())).map(|(key, value)| (key.clone(), value.clone())).collect();
    if let Some(command) = command {
        rest.remove("CommandLine");
        rest.insert("command".into(), command.clone());
        return call("execute", Value::Object(rest));
    }
    let kind = tool["kind"].as_str().unwrap_or("other");
    if !matches!(kind, "read" | "edit" | "write" | "delete" | "move" | "search") {
        return call(kind, Value::Object(rest));
    }
    let mut named: Vec<&str> = Vec::new();
    // An empty name makes the whole request unclear.
    named.extend(PATH_KEYS.iter().filter_map(|key| raw.get(*key)).map(|path| path.as_str().unwrap_or_default()));
    if let Some(diff) = raw["diff"].as_str() {
        named.extend(patch_paths(diff).unwrap_or_else(|| vec![""]));
    }
    named.extend(tool["locations"].as_array().into_iter().flatten().map(|location| location["path"].as_str().unwrap_or_default()));
    named.extend(tool["content"].as_array().into_iter().flatten().filter(|block| block["type"] == "diff").map(|block| block["path"].as_str().unwrap_or_default()));
    for key in PATH_KEYS {
        rest.remove(key);
    }
    for (theirs, ours) in [("Content", "content"), ("Target", "old_string"), ("Replacement", "new_string")] {
        if let Some(value) = rest.remove(theirs) {
            rest.insert(ours.into(), value);
        }
    }
    rest.insert("path".into(), one_path(named.into_iter().map(local_path), cwd));
    call(kind, Value::Object(rest))
}

/// The same update with readable paths and without output that is too long to show.
fn tidy(mut update: Value) -> Value {
    let fix = |value: &mut Value| if let Some(path) = value.as_str().map(|path| local_path(path).to_owned()) { *value = json!(path) };
    for location in update["locations"].as_array_mut().into_iter().flatten() {
        fix(&mut location["path"]);
    }
    for block in update["content"].as_array_mut().into_iter().flatten() {
        match block["type"].as_str() {
            Some("diff") => fix(&mut block["path"]),
            Some("content") => if let Some(text) = block["content"]["text"].as_str().map(clip) { block["content"]["text"] = json!(text) },
            _ => {}
        }
    }
    if let Some(fields) = update.as_object_mut() {
        // The chat reads `content`. This can repeat a whole file.
        fields.remove("rawOutput");
    }
    update
}

fn usage(result: &Value) -> Value {
    let used = [&result["usage"], &result["_meta"]["usage"]].into_iter().find(|usage| usage.is_object()).cloned().unwrap_or(Value::Null);
    if !used.is_object() {
        return Value::Null;
    }
    let cached = [&used["cachedReadTokens"], &used["cachedInputTokens"]].into_iter().find(|count| !count.is_null()).cloned().unwrap_or(Value::Null);
    json!({"inputTokens": used["inputTokens"], "cachedInputTokens": cached, "outputTokens": used["outputTokens"]})
}

impl<W: Wire> Acp<W> {
    fn connect(wire: W, spec: &Spec, handle: Option<&Value>) -> Result<Self, String> {
        let mut rpc = Rpc::new(wire, true);
        // Without a terminal and files of the client's, every operation goes through the agent's own approvals.
        let agent = rpc.call("initialize", json!({
            "protocolVersion": 1, "clientInfo": {"name": "ce-ade", "title": "ce-ade", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        }))?;
        let can = &agent["agentCapabilities"];
        let servers = spec.servers.iter().map(|server| {
            let mut server = server.clone();
            match server["type"].as_str().map(str::to_owned) {
                Some(kind) if kind != "stdio" && can["mcpCapabilities"][kind.as_str()] != true =>
                    return Err(format!("This agent cannot use the {} tools, because it does not support {kind} servers.", server["name"].as_str().unwrap_or("MCP"))),
                Some(kind) if kind == "stdio" => { server.as_object_mut().map(|server| server.remove("type")); }
                _ => {}
            }
            Ok(server)
        }).collect::<Result<Vec<_>, String>>()?;
        let mut params = json!({"cwd": spec.cwd, "mcpServers": servers});
        let known = handle.and_then(|handle| handle["sessionId"].as_str());
        let method = match known {
            Some(session) => {
                params["sessionId"] = json!(session);
                if can["sessionCapabilities"]["resume"].is_object() { "session/resume" }
                else if can["loadSession"] == true { "session/load" }
                else { return Err("This agent cannot continue an earlier conversation. Start a new chat.".into()) }
            }
            None => "session/new",
        };
        let mut opened = rpc.call(method, params)?;
        let session = known.or(opened["sessionId"].as_str()).filter(|id| !id.is_empty()).ok_or("The agent did not open a conversation.")?.to_owned();
        let mode = opened["modes"]["currentModeId"].as_str();
        let offered = opened["modes"]["availableModes"].as_array().into_iter().flatten().any(|row| row["id"] == MODE);
        if !offered {
            return Err("This agent has no mode that asks before it changes something, so ce-ade did not start it.".into());
        }
        if mode != Some(MODE) {
            rpc.call("session/set_mode", json!({"sessionId": session, "modeId": MODE}))?;
        }
        Ok(Self {
            rpc, session, opened: spec.clone(), prompt: None, events: VecDeque::new(), asked: HashMap::new(),
            options: opened["configOptions"].take(), models: opened["models"].take(), current: (None, None, false),
            images: can["promptCapabilities"]["image"] == true, stopping: false,
        })
    }

    fn option(&self, name: &str) -> Option<&Value> {
        self.options.as_array()?.iter().find(|option| option["category"] == name || option["id"] == name)
    }

    fn set_option(&mut self, name: &str, value: &str) -> Result<(), String> {
        let id = self.option(name).ok_or_else(|| format!("This agent has no setting for {name}."))?["id"].clone();
        let mut set = self.rpc.call("session/set_config_option", json!({"sessionId": self.session, "configId": id, "value": value}))?;
        self.options = set["configOptions"].take();
        if self.option(name).is_some_and(|option| option["currentValue"] == value) { Ok(()) } else { Err(format!("The agent did not accept {value}.")) }
    }

    /// Applies the model, effort and speed of a turn. An agent that ignores one of them must not answer
    /// as if it had been used.
    fn choose(&mut self, spec: &Spec) -> Result<(), String> {
        let wanted = (spec.model.clone(), spec.effort.clone(), spec.fast);
        if self.current == wanted {
            return Ok(());
        }
        let offers = |list: &Value, key: &str, model: &str| list.as_array().into_iter().flatten().any(|row| row[key] == model);
        let choices = self.option("model").map_or(Value::Null, |option| option["options"].clone());
        let (mut model, mut effort) = (spec.model.clone(), spec.effort.clone());
        if let Some(name) = &model && !offers(&choices, "value", name) {
            match split_level(name).filter(|(base, _)| offers(&choices, "value", base)) {
                Some((base, level)) => {
                    effort = effort.or(Some(level.to_owned()));
                    model = Some(base.to_owned());
                }
                None if offers(&self.models["availableModels"], "modelId", name) => {}
                None => return Err(format!("This agent does not offer the model {name}. Choose another one.")),
            }
        }
        if self.opened.provider != GROK {
            if spec.fast {
                return Err("Fast mode is not available for this model.".into());
            }
            if let Some(model) = &model {
                self.set_option("model", model)?;
            }
            // A model without thinking levels takes the setting away.
            if let Some(effort) = &effort && self.option("thought_level").is_some() {
                self.set_option("thought_level", effort)?;
            }
        } else if model.is_some() || effort.is_some() || spec.fast {
            // Grok takes them together, and only for the models that have them.
            let id = model.as_deref().or(self.models["currentModelId"].as_str()).ok_or("This agent has no models to choose from.")?.to_owned();
            let about = self.models["availableModels"].as_array().into_iter().flatten().find(|row| row["modelId"] == id.as_str()).map(|row| row["_meta"].clone()).unwrap_or_default();
            let effort = effort.filter(|_| about["supportsReasoningEffort"] == true);
            // Grok ignores a speed that it does not get as part of the name.
            let (name, meta) = if spec.fast {
                let level = effort.as_deref().or(about["reasoningEffort"].as_str()).map(|level| format!("-{level}")).unwrap_or_default();
                (format!("{id}{level}-fast"), json!({}))
            } else {
                (id, effort.as_ref().map_or(json!({}), |effort| json!({"reasoningEffort": effort})))
            };
            let set = self.rpc.call("session/set_model", json!({"sessionId": self.session, "modelId": name, "_meta": meta}))
                .map_err(|error| if spec.fast { "Fast mode is not available for this model.".to_owned() } else { error })?;
            let state = &set["_meta"]["modelState"];
            let active = state["availableModels"].as_array().into_iter().flatten().find(|row| row["modelId"] == state["currentModelId"]).map(|row| &row["_meta"]);
            let is_fast = active.is_some_and(|row| row["modelOptions"].as_array().into_iter().flatten().any(|option| option["id"] == "fast" && option["currentValue"] == "true"));
            if spec.fast && !is_fast {
                return Err("Fast mode is not available for this model.".into());
            }
            if let (Some(effort), Some(row)) = (&effort, active) && row["reasoningEffort"] != effort.as_str() {
                return Err(format!("The agent did not accept the thinking level {effort}."));
            }
        }
        self.current = wanted;
        Ok(())
    }

    fn message(&mut self, mut message: Value) -> Result<(), String> {
        let method = message["method"].as_str().unwrap_or_default().to_owned();
        if method.is_empty() {
            if self.prompt.is_some_and(|prompt| message["id"] == prompt) {
                self.prompt = None;
                let failed = message["error"].is_object() && !self.stopping;
                let reason = message["result"]["stopReason"].as_str().unwrap_or("end_turn");
                self.events.push_back(Event::Done(Outcome {
                    stop_reason: if self.stopping { "cancelled" } else if failed { "error" } else { reason }.into(),
                    usage: usage(&message["result"]), error: failed.then(|| error_text(&message["error"])),
                }));
            }
            return Ok(());
        }
        let mut params = message["params"].take();
        if message.get("id").is_none() {
            // A subagent has a session of its own. Its steps are not part of this chat.
            if method == "session/update" && params["sessionId"] == self.session.as_str() {
                let update = params["update"].take();
                if matches!(update["sessionUpdate"].as_str(), Some("agent_message_chunk" | "agent_thought_chunk" | "tool_call" | "tool_call_update" | "plan" | "usage_update")) {
                    self.events.push_back(Event::Update(tidy(update)));
                }
            }
            return Ok(());
        }
        let id = message["id"].take();
        if method != "session/request_permission" {
            return self.rpc.refuse(&id);
        }
        let option = |kind: &str| params["options"].as_array()?.iter().find(|option| option["kind"] == kind)?["optionId"].as_str().map(str::to_owned);
        let key = id_key(&id);
        self.asked.insert(key.clone(), (id, option("allow_once"), option("reject_once")));
        let call = describe(&params["toolCall"], &self.opened.cwd);
        self.events.push_back(Event::Permission { id: key, call, preview: String::new() });
        Ok(())
    }
}

impl<W: Wire> Driver for Acp<W> {
    fn start(&mut self, spec: &Spec) -> Result<(), String> {
        if !spec.images.is_empty() && !self.images {
            return Err("This agent cannot read images.".into());
        }
        self.choose(spec)?;
        // Resuming can replay the conversation, which the chat already shows.
        while let Some(message) = self.rpc.receive(Duration::ZERO)? {
            self.message(message)?;
        }
        for (_, (id, ..)) in std::mem::take(&mut self.asked) {
            self.rpc.reply(&id, json!({"outcome": {"outcome": "cancelled"}}))?;
        }
        self.events.clear();
        self.stopping = false;
        let mut prompt = vec![json!({"type": "text", "text": spec.text})];
        prompt.extend(spec.images.iter().map(|image| json!({"type": "image", "mimeType": image["mimeType"], "data": image["data"]})));
        self.prompt = Some(self.rpc.begin("session/prompt", json!({"sessionId": self.session, "prompt": prompt}))?);
        Ok(())
    }

    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String> {
        if self.events.is_empty() && let Some(message) = self.rpc.receive(wait)? {
            self.message(message)?;
        }
        Ok(self.events.pop_front())
    }

    fn allow(&mut self, id: &str, allow: bool) -> Result<(), String> {
        let Some((request, once, reject)) = self.asked.remove(id) else { return Ok(()) };
        // Never fall back to an option that also allows later calls.
        let choice = if allow { once } else { reject };
        self.rpc.reply(&request, match choice {
            Some(option) => json!({"outcome": {"outcome": "selected", "optionId": option}}),
            None => json!({"outcome": {"outcome": "cancelled"}}),
        })
    }

    fn answer(&mut self, _id: &str, _answers: Option<Answers>) -> Result<(), String> {
        // ACP has no questions. ce-ade's own tool asks them.
        Ok(())
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.stopping = true;
        self.rpc.notify("session/cancel", json!({"sessionId": self.session}))?;
        for (_, (id, ..)) in std::mem::take(&mut self.asked) {
            self.rpc.reply(&id, json!({"outcome": {"outcome": "cancelled"}}))?;
        }
        Ok(())
    }

    fn models(&mut self) -> Result<Value, String> {
        if self.opened.provider == GROK {
            let current = self.models["currentModelId"].clone();
            return Ok(self.models["availableModels"].as_array().into_iter().flatten().map(|row| {
                let about = &row["_meta"];
                let efforts: Vec<&Value> = about["reasoningEfforts"].as_array().into_iter().flatten()
                    .map(|level| if level.is_object() { &level["id"] } else { level }).filter(|_| about["supportsReasoningEffort"] == true).collect();
                json!({"id": row["modelId"], "name": row["name"], "current": row["modelId"] == current, "efforts": efforts,
                    "fast": about["modelOptions"].as_array().into_iter().flatten().any(|option| option["id"] == "fast")})
            }).collect());
        }
        let option = self.option("model").cloned().unwrap_or_default();
        let rows = option["options"].as_array().cloned().unwrap_or_default();
        rows.iter().filter_map(|row| Some((row, row["value"].as_str()?))).map(|(row, id)| {
            // Each model has levels of its own, and only the active one's are listed.
            self.set_option("model", id)?;
            let efforts: Vec<Value> = self.option("thought_level").and_then(|option| option["options"].as_array()).into_iter().flatten()
                .map(|level| level["value"].clone()).collect();
            Ok(json!({"id": id, "name": row["name"], "fast": false, "current": option["currentValue"] == id, "efforts": efforts}))
        }).collect::<Result<Vec<_>, String>>().map(Value::Array)
    }

    fn handle(&self) -> Option<Value> {
        Some(json!({"sessionId": self.session}))
    }

    fn fits(&self, spec: &Spec) -> bool {
        // The agent asks in every access mode, so mostly what it was opened with matters.
        self.opened.provider == spec.provider && self.opened.cwd == spec.cwd && self.opened.servers == spec.servers
            // Without a model of its own, the next turn must not keep the last one.
            && (spec.model.is_some() || self.current.0.is_none()) && (spec.effort.is_some() || self.current.1.is_none())
            && (spec.fast || !self.current.2)
            // Grok gets the hidden files when it starts.
            && (spec.provider != GROK || limited(&self.opened) == limited(spec))
    }

    fn alive(&mut self) -> bool {
        self.rpc.wire.alive()
    }
}

#[cfg(test)]
mod tests {
    use super::script::Script;
    use super::*;

    const CWD: &str = if cfg!(windows) { "C:\\repo" } else { "/repo" };

    fn opened() -> [Value; 2] {
        [json!({"agentCapabilities": {"loadSession": true, "sessionCapabilities": {"resume": {}}, "mcpCapabilities": {"http": true}, "promptCapabilities": {"image": true}}}),
            json!({"sessionId": "s", "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}]},
                "configOptions": [{"id": "model", "category": "model", "currentValue": "gemini-helium", "options": [{"value": "gemini-helium"}]},
                    {"id": "thought_level", "category": "thought_level", "currentValue": "high", "options": []}],
                "models": {"currentModelId": "m", "availableModels": [{"modelId": "m"}]}})]
    }
    fn spec() -> Spec {
        Spec { provider: "antigravity".into(), cwd: CWD.into(), text: "hi".into(), ..Default::default() }
    }
    fn ask(kind: &str, raw: Value) -> Value {
        describe(&json!({"toolCallId": "t", "kind": kind, "rawInput": raw}), CWD)
    }

    #[test]
    fn a_request_names_one_file_or_stays_unclear() {
        let file = Path::new(CWD).join("a.txt").display().to_string();
        assert_eq!(ask("edit", json!({"Path": file, "Target": "a", "Replacement": "b"}))["rawInput"], json!({"path": file, "old_string": "a", "new_string": "b"}));
        assert_eq!(ask("edit", json!({"path": "a.txt"}))["rawInput"]["path"], json!(file));
        for raw in [json!({"path": "a.txt", "file_path": "b.txt"}), json!({}), json!({"path": ""}), json!({"path": 3}),
            json!({"path": "a.txt", "diff": "diff --git a/a.txt b/b.txt"}), json!({"path": "a.txt", "diff": "rename to ../up.txt"}), json!({"path": "a.txt", "diff": "...[cut]"})] {
            assert!(ask("edit", raw.clone())["rawInput"]["path"].is_array(), "{raw}");
        }
        let elsewhere = json!({"kind": "edit", "rawInput": {"path": "a.txt"}, "locations": [{"path": "../b.txt"}]});
        assert!(describe(&elsewhere, CWD)["rawInput"]["path"].is_array());
        // A field that ce-ade does not know stays, so `access` can refuse it.
        assert_eq!(ask("edit", json!({"path": "a.txt", "alsoWrite": "x"}))["rawInput"]["alsoWrite"], "x");
        #[cfg(windows)]
        assert_eq!(ask("read", json!({"path": "/C:/repo/a.txt"}))["rawInput"]["path"], json!("C:/repo/a.txt"));
    }

    #[test]
    fn a_command_or_tool_cannot_pass_for_something_else() {
        assert_eq!(ask("execute", json!({"CommandLine": "ls", "WaitMsBeforeAsync": 1}))["rawInput"], json!({"command": "ls"}));
        assert_eq!(ask("read", json!({"path": "a", "command": "del a"}))["kind"], "execute");
        assert_eq!(ask("execute", json!({"ServerName": "mail", "ToolName": "send", "Arguments": {"name": "x"}}))["rawInput"]["name"], "mail.send");
        assert_eq!(ask("other", json!({"variant": "MCPTool", "tool_name": "mail__send", "tool_input": {"name": "ce-ade-questions.ask_question"}}))["rawInput"]["name"], "mail.send");
        assert_eq!(ask("execute", json!({"ServerName": "a", "ToolName": "b", "CommandLine": "del x"}))["kind"], "execute");
    }

    #[test]
    fn a_turn_streams_asks_once_and_ends() {
        let script = Script::new(opened());
        let mut acp = Acp::connect(script.clone(), &spec(), None).unwrap();
        acp.start(&spec()).unwrap();
        let prompt = script.last()["id"].clone();
        let update = |session: &str, text: &str| json!({"method": "session/update", "params": {"sessionId": session, "update": say("agent_message_chunk", text)}});
        script.push([update("other", "no"), update("s", "yes"), json!({"id": 7, "method": "session/request_permission", "params": {"sessionId": "s",
            "toolCall": {"toolCallId": "t", "kind": "execute", "rawInput": {"command": "ls"}},
            "options": [{"optionId": "always", "kind": "allow_always"}, {"optionId": "once", "kind": "allow_once"}, {"optionId": "no", "kind": "reject_once"}]}}),
            json!({"id": 8, "method": "terminal/create", "params": {}})]);
        let mut events = Vec::new();
        for _ in 0..4 { events.extend(acp.next(Duration::ZERO).unwrap()); }
        assert!(matches!(&events[..], [Event::Update(text), Event::Permission { id, .. }] if text["content"]["text"] == "yes" && id == "7"));
        assert!(script.last()["error"].is_object(), "the client offers no terminal");
        acp.allow("7", true).unwrap();
        assert_eq!(script.last()["result"]["outcome"], json!({"outcome": "selected", "optionId": "once"}));
        script.push([json!({"id": prompt, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 3, "outputTokens": 2, "cachedReadTokens": 1}}})]);
        assert!(matches!(acp.next(Duration::ZERO).unwrap(), Some(Event::Done(done)) if done.stop_reason == "end_turn" && done.usage["cachedInputTokens"] == 1));
    }

    #[test]
    fn an_allowed_call_never_allows_later_ones() {
        let script = Script::new(opened());
        let mut acp = Acp::connect(script.clone(), &spec(), None).unwrap();
        acp.start(&spec()).unwrap();
        script.push([json!({"id": 7, "method": "session/request_permission", "params": {"toolCall": {}, "options": [{"optionId": "always", "kind": "allow_always"}]}})]);
        acp.next(Duration::ZERO).unwrap();
        acp.allow("7", true).unwrap();
        assert_eq!(script.last()["result"]["outcome"]["outcome"], "cancelled");
    }

    #[test]
    fn an_old_model_name_becomes_a_model_and_a_level() {
        let set = |model: &str, level: &str| json!({"configOptions": [{"id": "model", "category": "model", "currentValue": model, "options": [{"value": "gemini-helium"}]},
            {"id": "thought_level", "category": "thought_level", "currentValue": level}]});
        let [init, new] = opened();
        let script = Script::new([init, new, set("gemini-helium", "high"), set("gemini-helium", "low")]);
        let mut acp = Acp::connect(script.clone(), &spec(), None).unwrap();
        acp.start(&Spec { model: Some("gemini-helium-low".into()), ..spec() }).unwrap();
        let sent = script.sent.lock().unwrap().clone();
        assert!(sent.iter().any(|message| message["params"]["value"] == "low"));
        assert!(acp.choose(&Spec { model: Some("gemini-4-carbon".into()), ..spec() }).unwrap_err().contains("does not offer"));
    }

    #[test]
    fn a_speed_or_level_that_grok_ignores_is_an_error() {
        let model = |effort: &str, fast: &str| json!({"modelId": "g", "_meta": {"supportsReasoningEffort": true, "reasoningEffort": effort, "modelOptions": [{"id": "fast", "currentValue": fast}]}});
        let grok = |reply: Value| {
            let [init, mut new] = opened();
            new["configOptions"] = json!([{"id": "model", "category": "model", "options": [{"value": "g"}]}]);
            new["models"] = json!({"currentModelId": "g", "availableModels": [model("high", "false")]});
            let script = Script::new([init, new, json!({"_meta": {"modelState": {"currentModelId": "g", "availableModels": [reply]}}})]);
            (Acp::connect(script.clone(), &Spec { provider: GROK.into(), ..spec() }, None).unwrap(), script)
        };
        let wanted = Spec { provider: GROK.into(), model: Some("g".into()), effort: Some("low".into()), ..spec() };
        let fast = Spec { fast: true, ..wanted.clone() };
        let (mut acp, script) = grok(model("low", "true"));
        acp.choose(&fast).unwrap();
        assert_eq!(script.sent.lock().unwrap()[2]["params"]["modelId"], "g-low-fast");
        assert!(!acp.fits(&wanted), "turning it off opens the chat again");
        assert!(grok(model("low", "false")).0.choose(&fast).is_err());
        assert!(grok(model("low", "false")).0.choose(&wanted).is_ok());
        assert!(grok(model("high", "false")).0.choose(&wanted).is_err());
        let (acp, _) = grok(model("low", "false"));
        assert!(acp.fits(&Spec { provider: GROK.into(), ..spec() }));
        assert!(!acp.fits(&Spec { provider: GROK.into(), access: "full".into(), ..spec() }), "hidden files are set at the start");
    }

    #[test]
    fn a_model_without_levels_still_answers() {
        let [init, new] = opened();
        let script = Script::new([init, new, json!({"configOptions": [{"id": "model", "category": "model", "currentValue": "gemini-helium", "options": []}]})]);
        let mut acp = Acp::connect(script, &spec(), None).unwrap();
        acp.choose(&Spec { model: Some("gemini-helium".into()), effort: Some("low".into()), ..spec() }).unwrap();
    }

    #[test]
    fn a_grok_search_counts_as_reading_the_folder() {
        let folder = Path::new(CWD).join("src").display().to_string();
        let asked = ask("read", json!({"variant": "ReadFile", "target_file": folder}));
        assert_eq!(asked["rawInput"], json!({"path": folder}));
    }

    #[test]
    fn an_agent_that_never_asks_does_not_start() {
        let [init, mut new] = opened();
        new["modes"] = json!({"currentModeId": "auto", "availableModes": [{"id": "auto"}]});
        assert!(Acp::connect(Script::new([init, new]), &spec(), None).is_err());
    }
}
