//! The Agent Client Protocol, for Antigravity, Grok Build, GitHub Copilot, OpenCode and custom agents.
//! The chat already speaks ACP, so most updates pass through as they are.
use super::*;
use crate::daemon::driver::{Answers, Driver, Event, Outcome, Spec};
use std::collections::HashMap;

const GROK: &str = "grok-build";
const COPILOT: &str = "copilot";
const OPENCODE: &str = "opencode";
const OPENCODE_MCP_PREFIX: &str = "mcp-";
/// Fields that name a file. Agents disagree about the name.
const PATH_KEYS: [&str; 8] = ["target_file", "path", "Path", "file_path", "filePath", "fileName", "directory", "target_directory"];
/// What an agent adds to a request that does not change what it does.
const EXTRA_KEYS: [&str; 14] = [
    "variant", "diff", "commands", "description", "toolSummary", "WaitMsBeforeAsync",
    "is_background", "Overwrite", "replace_all", "replaceAll", "view_range",
    "StartLine", "EndLine", "ImageOptions",
];
/// These only narrow a search. `access` can check the folder without them.
const SEARCH_FILTERS: [&str; 13] = [
    "-i", "-A", "-B", "-C", "glob", "multiline", "output_mode", "head_limit",
    "ignoreCase", "literal", "context", "type", "include",
];
/// Config option IDs/categories used by ACP providers for reasoning effort.
const EFFORT_KEYS: [&str; 4] = ["thought_level", "reasoning_effort", "effort", "variant"];

/// The mode in which each ACP agent asks before it edits a file or runs something.
fn ask_mode(provider: &str) -> &'static str {
    match provider {
        COPILOT => "https://agentclientprotocol.com/protocol/session-modes#agent",
        OPENCODE => "build",
        _ => "default",
    }
}

/// OpenCode has tools that do not ask by default (and allows `external_directory` in v2 unless
/// overridden). Last matching rule wins: deny everything unlisted first, ask for every supported
/// tool action, and block secret globs directly inside OpenCode whenever access is limited.
fn opencode_config(limited: bool) -> Value {
    const ASK_ACTIONS: [&str; 12] = [
        "read", "edit", "glob", "grep", "list", "shell", "subagent",
        "skill", "external_directory", "webfetch", "websearch", "mcp-*",
    ];
    let mut rules = vec![json!({"action": "*", "resource": "*", "effect": "deny"})];
    for action in ASK_ACTIONS {
        rules.push(json!({"action": action, "resource": "*", "effect": "ask"}));
    }
    if limited {
        for glob in crate::agents::protection::SECRET_GLOBS {
            rules.push(json!({"action": "read", "resource": glob, "effect": "deny"}));
            rules.push(json!({"action": "edit", "resource": glob, "effect": "deny"}));
        }
    }
    json!({
        "permissions": rules,
        "agents": {
            "build": {"permissions": rules},
            "general": {"permissions": rules},
            "explore": {"permissions": rules},
        }
    })
}

/// Formats an MCP server entry to strictly match `agent-client-protocol-schema`'s untagged
/// `McpServer` enum (`Stdio` requires `args` and `env` arrays and no `type`; `Http`/`Sse`
/// require `type`, `name`, `url`, and a `headers` array).
fn mcp_server(server: &Value, can: &Value, provider: &str) -> Result<Value, String> {
    let raw_name = server["name"]
        .as_str()
        .filter(|name| !name.is_empty())
        .ok_or("An MCP server has no name.")?;
    let name = if provider == OPENCODE {
        format!("{OPENCODE_MCP_PREFIX}{raw_name}")
    } else {
        raw_name.to_owned()
    };
    let array = |key: &str| Value::Array(server[key].as_array().cloned().unwrap_or_default());
    match server["type"].as_str().unwrap_or("stdio") {
        "stdio" => {
            let command = server["command"]
                .as_str()
                .filter(|cmd| !cmd.is_empty())
                .ok_or_else(|| format!("The {raw_name} MCP server has no command."))?;
            Ok(json!({
                "name": name,
                "command": command,
                "args": array("args"),
                "env": array("env"),
            }))
        }
        kind @ ("http" | "sse") => {
            if can["mcpCapabilities"][kind] != true {
                return Err(format!(
                    "This agent cannot use the {raw_name} tools, because it does not support {kind} servers."
                ));
            }
            let url = server["url"]
                .as_str()
                .filter(|url| !url.is_empty())
                .ok_or_else(|| format!("The {raw_name} MCP server has no URL."))?;
            Ok(json!({
                "type": kind,
                "name": name,
                "url": url,
                "headers": array("headers"),
            }))
        }
        other => Err(format!(
            "The {raw_name} MCP server uses an unsupported transport ({other})."
        )),
    }
}

/// Flattens both ungrouped and grouped (`SessionConfigSelectGroup`) ACP select options.
fn select_options(option: &Value) -> Vec<&Value> {
    let mut rows = Vec::new();
    for item in option["options"].as_array().into_iter().flatten() {
        if let Some(grouped) = item["options"].as_array() {
            rows.extend(grouped.iter());
        } else {
            rows.push(item);
        }
    }
    rows
}

pub(in crate::agents) struct Acp<W> {
    rpc: Rpc<W>,
    opened: Spec,
    session: String,
    /// The request ID of the running prompt. Its reply ends the turn.
    prompt: Option<u64>,
    events: VecDeque<Event>,
    /// Permission requests that wait: the request's ID, and the options that allow and refuse it once.
    asked: HashMap<String, (Value, Option<String>, Option<String>)>,
    /// Active tool calls announced on `session/update` during the current turn, keyed by `toolCallId`.
    calls: HashMap<String, Value>,
    /// Single resolved file path from a tool call's permission check, used when Copilot names `apply_patch`.
    files: HashMap<String, String>,
    options: Value,
    models: Value,
    current: (Option<String>, Option<String>, bool),
    images: bool,
    stopping: bool,
}

pub(in crate::agents) fn open(spec: &Spec, handle: Option<&Value>, folder: &Path) -> Result<Acp<Process>, String> {
    match spec.provider.as_str() {
        "antigravity" => {
            let home = crate::agent_cli::home_dir().ok_or("Could not find the home folder.")?;
            let command = launch(crate::agent_cli::antigravity_program(), "Antigravity", &antigravity::Rules::args(), &spec.cwd)?;
            let rules = antigravity::Rules::new(&home)?;
            let opened = Acp::connect(Process::spawn(command)?, spec, handle)?;
            rules.wait(Duration::from_secs(5))?;
            Ok(opened)
        }
        COPILOT => {
            let command = launch(crate::agent_cli::copilot_program(), "GitHub Copilot", &["--acp"], &spec.cwd)?;
            Acp::connect(Process::spawn(command)?, spec, handle)
        }
        OPENCODE => {
            let mut command = launch(crate::agent_cli::opencode_program(), "OpenCode", &["acp"], &spec.cwd)?;
            command.env("OPENCODE_CONFIG_CONTENT", opencode_config(limited(spec)).to_string());
            Acp::connect(Process::spawn(command)?, spec, handle)
        }
        GROK => {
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
        other if !spec.launch.is_empty() => {
            let command = launch_argv(&spec.launch, other, &spec.cwd)?;
            Acp::connect(Process::spawn(command)?, spec, handle)
        }
        other => Err(format!("ce-ade does not know how to start {other}.")),
    }
}

fn launch_argv(argv: &[String], name: &str, cwd: &str) -> Result<Command, String> {
    let program = argv.first().map(String::as_str).filter(|part| !part.is_empty())
        .ok_or_else(|| format!("{name} has no command."))?;
    let path = if Path::new(program).is_absolute() || program.contains(['/', '\\']) {
        PathBuf::from(program)
    } else {
        crate::editor::resolve_program(program).unwrap_or_else(|_| PathBuf::from(program))
    };
    let args: Vec<&str> = argv.iter().skip(1).map(String::as_str).collect();
    launch(Some(path), name, &args, cwd)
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

/// Resolves an OpenCode `mcp-<server>_<tool>` title back to `<server>.<tool>` only when
/// `<server>` uniquely matches an MCP server that ce-ade supplied for this session.
fn opencode_mcp_tool<'a>(title: &'a str, servers: &[Value]) -> Option<String> {
    let mut matches = servers.iter().filter_map(|server| {
        let name = server["name"].as_str().filter(|name| !name.is_empty())?;
        let prefix = format!("{OPENCODE_MCP_PREFIX}{name}_");
        let tool = title.strip_prefix(&prefix).filter(|tool| !tool.is_empty())?;
        Some(format!("{name}.{tool}"))
    });
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

fn collect_paths<'a>(source: &'a Value, raw: &'a Value, ignore_apply_patch: bool) -> Vec<&'a str> {
    let mut named = Vec::new();
    named.extend(
        PATH_KEYS
            .iter()
            .filter_map(|key| raw.get(*key))
            .map(|path| path.as_str().unwrap_or_default()),
    );
    if let Some(diff) = raw["diff"].as_str() {
        named.extend(patch_paths(diff).unwrap_or_else(|| vec![""]));
    }
    named.extend(
        source["locations"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|location| location["path"].as_str().unwrap_or_default())
            .filter(|path| !ignore_apply_patch || *path != "apply_patch"),
    );
    named.extend(
        source["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "diff")
            .map(|block| block["path"].as_str().unwrap_or_default()),
    );
    named
}

/// The tool call that `access` checks. A field this does not know stays in, and `access` refuses what
/// it does not know. A file is only named when every part of the request means the same one.
#[cfg(test)]
fn describe(tool: &Value, cwd: &str) -> Value {
    describe_with(tool, None, cwd, &[], "")
}

fn describe_with(
    tool: &Value,
    seen: Option<&Value>,
    cwd: &str,
    servers: &[Value],
    provider: &str,
) -> Value {
    let external_dir = tool["title"].as_str() == Some("external_directory");
    let raw = if tool["rawInput"].as_object().is_some_and(|map| !map.is_empty()) || external_dir {
        &tool["rawInput"]
    } else {
        seen.map(|s| &s["rawInput"])
            .filter(|v| v.is_object())
            .unwrap_or(&tool["rawInput"])
    };
    let seen_raw = seen.map(|s| &s["rawInput"]).unwrap_or(&Value::Null);
    let raw_title = tool["title"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| seen.and_then(|s| s["title"].as_str()))
        .unwrap_or_default();
    let title = grok::plain_title(raw_title);
    let call = |kind: &str, input: Value| json!({
        "toolCallId": tool["toolCallId"], "kind": kind, "title": if title.is_empty() { kind } else { title }, "rawInput": input,
    });
    let command = [
        &raw["command"],
        &raw["CommandLine"],
        &seen_raw["command"],
        &seen_raw["CommandLine"],
    ]
    .into_iter()
    .find(|value| !value.is_null());
    // The agents describe an MCP call in fields that the model cannot set.
    let mcp = if raw["variant"] == "MCPTool" {
        raw["tool_name"].as_str().map(|name| (name.replacen("__", ".", 1), &raw["tool_input"]))
    } else if let (Some(server), Some(name), None) = (raw["ServerName"].as_str(), raw["ToolName"].as_str(), command) {
        Some((format!("{server}.{name}"), &raw["Arguments"]))
    } else if provider == OPENCODE && command.is_none() {
        opencode_mcp_tool(raw_title, servers).map(|name| (name, raw))
    } else {
        None
    };
    if let Some((name, input)) = mcp {
        return call("other", with(input, json!({"name": name})));
    }
    if raw["variant"] == "SearchTool" || tool["rawInput"]["variant"] == "SearchTool" {
        return call("other", json!({"name": "SearchTool", "query": raw["query"]}));
    }
    let mut rest: Map<String, Value> = raw
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| !EXTRA_KEYS.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    if !external_dir {
        for (key, value) in seen_raw.as_object().into_iter().flatten() {
            if !EXTRA_KEYS.contains(&key.as_str())
                && !PATH_KEYS.contains(&key.as_str())
                && !rest.contains_key(key)
            {
                rest.insert(key.clone(), value.clone());
            }
        }
    }
    if let Some(command) = command {
        rest.remove("CommandLine");
        rest.insert("command".into(), command.clone());
        return call("execute", Value::Object(rest));
    }
    // Copilot asks to "read" a folder even when the underlying tool wants to write or execute there.
    let requested_kind = tool["kind"].as_str();
    let seen_kind = seen.and_then(|s| s["kind"].as_str());
    let mut kind = if external_dir {
        "other"
    } else if matches!(requested_kind, None | Some("read" | "search"))
        && seen_kind.is_some_and(|sk| !matches!(sk, "read" | "search"))
    {
        seen_kind.unwrap_or("other")
    } else {
        requested_kind.or(seen_kind).unwrap_or("other")
    };
    if !matches!(kind, "read" | "edit" | "write" | "delete" | "move" | "search")
        && (rest.contains_key("pattern") || rest.contains_key("glob") || rest.contains_key("target_directory"))
    {
        kind = "search";
    }
    if !matches!(kind, "read" | "edit" | "write" | "delete" | "move" | "search") {
        return call(kind, Value::Object(rest));
    }
    // An empty name or conflicting paths between the announced tool call and permission check stay unclear.
    let mut named = collect_paths(tool, &tool["rawInput"], false);
    if let Some(seen) = seen {
        named.extend(collect_paths(seen, seen_raw, true));
    }
    let glob = rest.get("glob").and_then(Value::as_str).or_else(|| seen_raw.get("glob").and_then(Value::as_str)).unwrap_or_default().to_owned();
    if matches!(kind, "search" | "read") {
        for key in SEARCH_FILTERS {
            rest.remove(key);
        }
        if named.iter().all(|path| path.is_empty()) {
            named.clear();
            named.push(if glob.is_empty() { cwd } else { glob.as_str() });
        }
        named = named.into_iter().map(|path| search_root(path, cwd)).collect();
    }
    for key in PATH_KEYS {
        rest.remove(key);
    }
    for (theirs, ours) in [
        ("Content", "content"),
        ("file_text", "content"),
        ("Target", "old_string"),
        ("oldString", "old_string"),
        ("old_str", "old_string"),
        ("Replacement", "new_string"),
        ("newString", "new_string"),
        ("new_str", "new_string"),
    ] {
        if let Some(value) = rest.remove(theirs) {
            rest.insert(ours.into(), value);
        }
    }
    rest.insert("path".into(), one_path(named.into_iter().map(local_path), cwd));
    call(kind, Value::Object(rest))
}

/// A glob is a filter. The folder before the first wildcard is the path `access` can check.
fn search_root<'a>(path: &'a str, cwd: &'a str) -> &'a str {
    let path = local_path(path);
    if !path.contains(['*', '?', '[']) {
        return path;
    }
    if path.split(['/', '\\']).any(|part| part == "..") {
        return path;
    }
    let cut = path.find(['*', '?', '[']).unwrap_or(path.len());
    let prefix = path[..cut].trim_end_matches(['/', '\\']);
    if prefix.is_empty() { cwd } else { prefix }
}

/// The same update with readable paths and without output that is too long to show.
fn tidy(mut update: Value) -> Value {
    use super::super::tool_images::is_image;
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
        // Some providers put MCP images only in rawOutput. Avoid repeating an
        // image already supplied as ACP content or forwarding the entire raw file.
        if let Some(raw) = fields.remove("rawOutput")
            && matches!(fields.get("sessionUpdate").and_then(Value::as_str), Some("tool_call" | "tool_call_update"))
            && let Some(blocks) = raw["content"].as_array().or_else(|| raw.as_array())
            && blocks.iter().any(is_image)
        {
            let content = fields.entry("content").or_insert_with(|| json!([]));
            if content.is_null() {
                *content = json!([]);
            }
            if let Some(content) = content.as_array_mut()
                && !content.iter().any(|block| is_image(&block["content"]))
            {
                content.extend(blocks.iter().filter(|block| is_image(block))
                    .map(|block| json!({"type":"content","content":block})));
            }
        }
    }
    update
}

fn usage(result: &Value) -> Value {
    let used = [&result["usage"], &result["_meta"]["usage"]].into_iter().find(|usage| usage.is_object()).cloned().unwrap_or(Value::Null);
    if !used.is_object() {
        return Value::Null;
    }
    let cached = [&used["cachedReadTokens"], &used["cachedInputTokens"]].into_iter().find(|count| !count.is_null()).cloned().unwrap_or(Value::Null);
    json!({
        "inputTokens": used["inputTokens"], "outputTokens": used["outputTokens"],
        "cachedInputTokens": cached, "cachedWriteTokens": used["cachedWriteTokens"],
        "totalTokens": used["totalTokens"], "thoughtTokens": used["thoughtTokens"],
        "cost": used.get("cost").unwrap_or(&result["cost"]),
        "totalCostUsd": used.get("totalCostUsd").unwrap_or(&result["totalCostUsd"]),
    })
}

impl<W: Wire> Acp<W> {
    fn connect(wire: W, spec: &Spec, handle: Option<&Value>) -> Result<Self, String> {
        let mut rpc = Rpc::new(wire, true);
        // Without a terminal and files of the client's, every operation goes through the agent's own approvals.
        let mut client_capabilities = json!({"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false});
        if spec.provider == COPILOT {
            client_capabilities["_meta"] = json!({"github.com/copilot": {"interactive": true}});
        }
        let agent = rpc.call("initialize", json!({
            "protocolVersion": 1, "clientInfo": {"name": "ce-ade", "title": "ce-ade", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": client_capabilities,
        }))?;
        let can = &agent["agentCapabilities"];
        let servers = spec
            .servers
            .iter()
            .map(|server| mcp_server(server, can, &spec.provider))
            .collect::<Result<Vec<_>, String>>()?;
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
        let wanted_mode = ask_mode(&spec.provider);
        let mut options = opened["configOptions"].take();
        let mode = opened["modes"]["currentModeId"].as_str();
        let in_modes = opened["modes"]["availableModes"].as_array().into_iter().flatten().any(|row| row["id"] == wanted_mode);
        let mode_option = options
            .as_array()
            .and_then(|list| list.iter().find(|opt| opt["category"] == "mode" || opt["id"] == "mode"))
            .filter(|opt| select_options(opt).into_iter().any(|row| row["value"] == wanted_mode))
            .cloned();
        if in_modes {
            if mode != Some(wanted_mode) {
                rpc.call("session/set_mode", json!({"sessionId": session, "modeId": wanted_mode}))?;
            }
        } else if let Some(opt) = mode_option {
            if opt["currentValue"] != wanted_mode {
                let mut set = rpc.call("session/set_config_option", json!({"sessionId": session, "configId": opt["id"], "value": wanted_mode}))?;
                options = set["configOptions"].take();
                let applied = options
                    .as_array()
                    .and_then(|list| list.iter().find(|item| item["category"] == "mode" || item["id"] == "mode"))
                    .is_some_and(|item| item["currentValue"] == wanted_mode);
                if !applied {
                    return Err(format!("The agent did not accept mode {wanted_mode}."));
                }
            }
        } else {
            return Err("This agent has no mode that asks before it changes something, so ce-ade did not start it.".into());
        }
        Ok(Self {
            rpc, session, opened: spec.clone(), prompt: None, events: VecDeque::new(), asked: HashMap::new(),
            calls: HashMap::new(), files: HashMap::new(), options, models: opened["models"].take(),
            current: (None, None, false), images: can["promptCapabilities"]["image"] == true, stopping: false,
        })
    }

    fn option(&self, name: &str) -> Option<&Value> {
        self.options.as_array()?.iter().find(|option| option["category"] == name || option["id"] == name)
    }

    fn effort_option(&self) -> Option<&Value> {
        EFFORT_KEYS.into_iter().find_map(|name| self.option(name))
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
        let in_options = |model: &str| {
            self.option("model")
                .is_some_and(|opt| select_options(opt).into_iter().any(|row| row["value"] == model))
        };
        let in_models = |model: &str| {
            self.models["availableModels"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|row| row["modelId"] == model || row["id"] == model)
        };
        let has_catalog = self.option("model").is_some()
            || self.models["availableModels"].as_array().is_some_and(|list| !list.is_empty());
        let (mut model, mut effort) = (spec.model.clone(), spec.effort.clone());
        if let Some(name) = &model && has_catalog && !in_options(name) {
            match split_level(name).filter(|(base, _)| in_options(base)) {
                Some((base, level)) => {
                    effort = effort.or(Some(level.to_owned()));
                    model = Some(base.to_owned());
                }
                None if in_models(name) => {}
                None => return Err(format!("This agent does not offer the model {name}. Choose another one.")),
            }
        }
        if self.opened.provider != GROK {
            if spec.fast {
                return Err("Fast mode is not available for this model.".into());
            }
            if let Some(model) = &model {
                if self.option("model").is_some() {
                    self.set_option("model", model)?;
                } else {
                    let set = self.rpc.call("session/set_model", json!({"sessionId": self.session, "modelId": model}))?;
                    if set["models"].is_object() {
                        self.models = set["models"].clone();
                    } else if self.models.is_object() {
                        self.models["currentModelId"] = json!(model);
                    }
                }
            }
            // A model without thinking levels takes the setting away.
            if let Some(effort) = &effort
                && let Some(key) = self.effort_option().and_then(|opt| opt["id"].as_str()).map(str::to_owned)
            {
                self.set_option(&key, effort)?;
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

    fn remember_tool(&mut self, update: &mut Value) {
        let Some(id) = update["toolCallId"].as_str().filter(|id| !id.is_empty()).map(str::to_owned) else { return };
        if let Some(known_file) = self.files.get(&id) {
            for location in update["locations"].as_array_mut().into_iter().flatten() {
                if location["path"] == "apply_patch" {
                    location["path"] = json!(known_file);
                }
            }
        }
        if matches!(update["status"].as_str(), Some("completed" | "failed" | "cancelled")) {
            self.calls.remove(&id);
            return;
        }
        let entry = self.calls.entry(id).or_insert_with(|| json!({}));
        if let (Some(saved), Some(incoming)) = (entry.as_object_mut(), update.as_object()) {
            for (key, value) in incoming {
                if !value.is_null() {
                    saved.insert(key.clone(), value.clone());
                }
            }
        }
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
                let mut update = params["update"].take();
                if matches!(update["sessionUpdate"].as_str(), Some("tool_call" | "tool_call_update")) {
                    self.remember_tool(&mut update);
                }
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
        let call_id = params["toolCall"]["toolCallId"].as_str().unwrap_or_default();
        let call = describe_with(
            &params["toolCall"],
            self.calls.get(call_id),
            &self.opened.cwd,
            &self.opened.servers,
            &self.opened.provider,
        );
        if let Some(path) = call["rawInput"]["path"].as_str() && !call_id.is_empty() {
            self.files.insert(call_id.to_owned(), path.to_owned());
        }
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
        self.calls.clear();
        self.files.clear();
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
        let shared_efforts = |this: &Self| -> Vec<Value> {
            this.effort_option()
                .map(select_options)
                .unwrap_or_default()
                .into_iter()
                .filter_map(|level| level.get("value").cloned())
                .collect()
        };
        if let Some(option) = self.option("model").cloned() {
            let rows: Vec<Value> = select_options(&option).into_iter().cloned().collect();
            let probe_each = self.effort_option().is_some() && rows.len() <= 24;
            let fallback_efforts = shared_efforts(self);
            return rows.iter().filter_map(|row| Some((row, row["value"].as_str()?))).map(|(row, id)| {
                let efforts = if probe_each {
                    // Each model can expose levels of its own, and only the active one's are listed.
                    self.set_option("model", id)?;
                    shared_efforts(self)
                } else {
                    fallback_efforts.clone()
                };
                let name = row["name"].as_str().unwrap_or(id);
                Ok(json!({"id": id, "name": name, "fast": false, "current": option["currentValue"] == id, "efforts": efforts}))
            }).collect::<Result<Vec<_>, String>>().map(Value::Array);
        }
        let current = &self.models["currentModelId"];
        let efforts = shared_efforts(self);
        if self.opened.provider == COPILOT && self.models["availableModels"].as_array().is_none_or(Vec::is_empty) {
            // Some plans have no list. Copilot refuses every name there except this one.
            return Ok(json!([{"id": "auto", "name": "Auto", "fast": false, "current": true, "efforts": efforts}]));
        }
        Ok(self.models["availableModels"].as_array().into_iter().flatten().filter_map(|row| {
            let id = row["modelId"].as_str().or_else(|| row["id"].as_str())?;
            let name = row["name"].as_str().unwrap_or(id);
            Some(json!({"id": id, "name": name, "fast": false, "current": *current == id, "efforts": efforts}))
        }).collect())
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
            // Grok and OpenCode bake hidden secret-file rules into process startup.
            && (!matches!(spec.provider.as_str(), GROK | OPENCODE) || limited(&self.opened) == limited(spec))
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

    #[test]
    fn tool_images_in_raw_output_are_used_only_when_missing() {
        let image = json!({"type":"image","data":"AQID","mimeType":"image/png"});
        let mut update = json!({"sessionUpdate":"tool_call_update","rawOutput":{"content":[image]}});
        let result = tidy(update.clone());
        assert_eq!(result["content"][0]["content"], image);
        assert!(result.get("rawOutput").is_none());
        update["content"] = result["content"].clone();
        assert_eq!(tidy(update), result);
    }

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
        script.push([json!({"id": prompt, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 3, "outputTokens": 2, "cachedReadTokens": 1, "cachedWriteTokens": 4, "totalTokens": 10}}})]);
        assert!(matches!(acp.next(Duration::ZERO).unwrap(), Some(Event::Done(done)) if done.stop_reason == "end_turn" && done.usage["cachedInputTokens"] == 1
            && done.usage["cachedWriteTokens"] == 4 && done.usage["totalTokens"] == 10));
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
        let missing = Path::new(CWD).join(".ce-ade").join("skills").join("ce-ade-plan-mode").join("SKILL.md").display().to_string();
        let guessed = ask("read", json!({"variant": "ReadFile", "target_file": missing.clone()}));
        assert_eq!(guessed["rawInput"], json!({"path": missing}));
        let grep = ask("search", json!({"-i": false, "glob": "src/**/*.rs", "multiline": false, "offset": 0, "output_mode": "content", "pattern": "plan"}));
        assert_eq!(grep["rawInput"], json!({"pattern": "plan", "offset": 0, "path": folder}));
        let listed = ask("other", json!({"target_directory": format!("{}/**/*permission*", CWD.replace('\\', "/"))}));
        assert_eq!(listed["kind"], "search");
        assert_eq!(listed["rawInput"]["path"].as_str().unwrap().replace('/', "\\"), CWD.replace('/', "\\"));
        let tools = ask("other", json!({"query": "*", "variant": "SearchTool"}));
        assert_eq!(tools["rawInput"]["name"], "SearchTool");
    }

    #[test]
    fn plan_mode_reads_keep_one_path() {
        let file = Path::new(CWD).join("src").join("a.rs").display().to_string();
        let ranged = ask("read", json!({"Path": format!("/{}", file.replace('\\', "/")), "StartLine": 1, "EndLine": 40}));
        assert_eq!(ranged["kind"], "read");
        assert_eq!(ranged["rawInput"], json!({"path": file.replace('\\', "/")}));
        let image = ask("read", json!({"Path": file.clone(), "ImageOptions": {"maxWidth": 800}}));
        assert_eq!(image["rawInput"], json!({"path": file}));
        let same = |left: &str, right: &str| left.replace('/', "\\").eq_ignore_ascii_case(&right.replace('/', "\\"));
        let opencode = describe_with(
            &json!({"toolCallId": "t", "kind": "read", "rawInput": {"filePath": "src/a.rs", "offset": 2, "limit": 20}}),
            None, CWD, &[], OPENCODE,
        );
        assert!(same(opencode["rawInput"]["path"].as_str().unwrap(), &file));
        assert_eq!(opencode["rawInput"]["offset"], 2);
        assert_eq!(opencode["rawInput"]["limit"], 20);
        let copilot = ask("read", json!({"path": "src/a.rs"}));
        assert!(same(copilot["rawInput"]["path"].as_str().unwrap(), &file));
        let grep = describe_with(
            &json!({"toolCallId": "t", "kind": "search", "rawInput": {"pattern": "plan", "path": "src", "include": "*.rs"}}),
            None, CWD, &[], OPENCODE,
        );
        assert!(same(grep["rawInput"]["path"].as_str().unwrap(), &Path::new(CWD).join("src").display().to_string()));
        assert!(grep["rawInput"].get("include").is_none());
    }

    #[test]
    fn an_agent_that_never_asks_does_not_start() {
        let [init, mut new] = opened();
        new["modes"] = json!({"currentModeId": "auto", "availableModes": [{"id": "auto"}]});
        assert!(Acp::connect(Script::new([init, new]), &spec(), None).is_err());
    }

    #[test]
    fn mcp_servers_always_match_strict_acp_schema_variants() {
        let [init, new] = opened();
        let script = Script::new([init, new]);
        let mut s = spec();
        s.provider = GROK.into();
        s.servers = vec![
            // Mirrors `mcp_document`: stdio server with args and omitted `env`.
            json!({"name": "ce-ade-browser", "type": "stdio", "command": "ce-ade.exe", "args": ["--ce-ade-browser-mcp"]}),
            // User stdio server with neither `args` nor `env` nor `type`.
            json!({"name": "plain-stdio", "command": "node"}),
            // HTTP server with omitted `headers`.
            json!({"name": "remote-http", "type": "http", "url": "https://example.test/mcp"}),
        ];
        Acp::connect(script.clone(), &s, None).unwrap();
        let sent = script.sent.lock().unwrap().clone();
        let servers = sent[1]["params"]["mcpServers"].as_array().unwrap();
        assert_eq!(
            servers[0],
            json!({"name": "ce-ade-browser", "command": "ce-ade.exe", "args": ["--ce-ade-browser-mcp"], "env": []})
        );
        assert_eq!(
            servers[1],
            json!({"name": "plain-stdio", "command": "node", "args": [], "env": []})
        );
        assert_eq!(
            servers[2],
            json!({"type": "http", "name": "remote-http", "url": "https://example.test/mcp", "headers": []})
        );
        // SSE fails cleanly when the agent did not advertise `mcpCapabilities.sse`.
        let [init_no_sse, new_no_sse] = opened();
        let mut bad = spec();
        bad.servers = vec![json!({"name": "events", "type": "sse", "url": "https://example.test/sse"})];
        assert!(Acp::connect(Script::new([init_no_sse, new_no_sse]), &bad, None).is_err());
    }

    #[test]
    fn copilot_uses_agent_mode_available_models_and_never_downgrades_writes_to_reads() {
        let mode_id = "https://agentclientprotocol.com/protocol/session-modes#agent";
        let init = json!({"agentCapabilities": {"mcpCapabilities": {}}});
        let new = json!({
            "sessionId": "cp-1",
            "modes": {"currentModeId": "autopilot", "availableModes": [{"id": "autopilot"}, {"id": mode_id}]},
            "models": {"currentModelId": "gpt-4.1", "availableModels": [{"modelId": "gpt-4.1", "name": "GPT-4.1"}, {"modelId": "claude-sonnet-4.5", "name": "Claude Sonnet 4.5"}]}
        });
        let script = Script::new([init, new, json!({}), json!({})]);
        let cp_spec = Spec { provider: COPILOT.into(), model: Some("claude-sonnet-4.5".into()), ..spec() };
        let mut acp = Acp::connect(script.clone(), &cp_spec, None).unwrap();
        let sent = script.sent.lock().unwrap().clone();
        assert_eq!(sent[0]["method"], "initialize");
        assert_eq!(sent[0]["params"]["clientCapabilities"]["_meta"]["github.com/copilot"]["interactive"], true);
        assert_eq!(acp.models().unwrap().as_array().unwrap().len(), 2);
        acp.start(&cp_spec).unwrap();
        let sent = script.sent.lock().unwrap().clone();
        assert!(sent.iter().any(|m| m["method"] == "session/set_mode" && m["params"]["modeId"] == mode_id));
        assert!(sent.iter().any(|m| m["method"] == "session/set_model" && m["params"]["modelId"] == "claude-sonnet-4.5"));

        // Copilot announces an edit on `apply_patch`, then asks permission with `kind: "read"` on the target file.
        let outside = Path::new(CWD).join("..").join("outside.txt").display().to_string();
        script.push([
            json!({"method": "session/update", "params": {"sessionId": "cp-1", "update": {
                "sessionUpdate": "tool_call", "toolCallId": "patch-1", "kind": "edit", "status": "in_progress",
                "locations": [{"path": "apply_patch"}]
            }}}),
            json!({"id": 11, "method": "session/request_permission", "params": {"sessionId": "cp-1",
                "toolCall": {"toolCallId": "patch-1", "kind": "read", "rawInput": {"path": &outside}},
                "options": [{"optionId": "once", "kind": "allow_once"}]
            }}),
        ]);
        let _ = acp.next(Duration::ZERO).unwrap();
        let Some(Event::Permission { call, .. }) = acp.next(Duration::ZERO).unwrap() else { panic!("expected permission") };
        assert_eq!(call["kind"], "edit");
        assert_eq!(call["rawInput"]["path"], outside);
    }

    #[test]
    fn copilot_without_a_model_list_still_offers_auto() {
        let init = json!({"agentCapabilities": {}});
        let new = json!({"sessionId": "cp-2", "configOptions": [{"id": "mode", "category": "mode", "currentValue": ask_mode(COPILOT), "options": [{"value": ask_mode(COPILOT)}]}]});
        let open = |provider: &str, new: Value| Acp::connect(Script::new([init.clone(), new]), &Spec { provider: provider.into(), ..spec() }, None).unwrap().models().unwrap();
        assert_eq!(open(COPILOT, new.clone()), json!([{"id": "auto", "name": "Auto", "fast": false, "current": true, "efforts": []}]));
        let other = json!({"sessionId": "s", "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}]}});
        assert_eq!(open("antigravity", other), json!([]), "only Copilot has this name");
    }

    #[test]
    fn opencode_locks_permissions_prefixes_mcp_and_accepts_mode_via_config_options() {
        let cfg = opencode_config(true);
        let rules = cfg["permissions"].as_array().unwrap();
        assert_eq!(rules[0], json!({"action": "*", "resource": "*", "effect": "deny"}));
        assert!(rules.iter().any(|r| r["action"] == "external_directory" && r["effect"] == "ask"));
        assert!(rules.iter().any(|r| r["action"] == "read" && r["resource"] == "**/.env" && r["effect"] == "deny"));
        assert!(!opencode_config(false)["permissions"].as_array().unwrap().iter().any(|r| r["resource"] == "**/.env"));

        // OpenCode v2 exposes `mode` and grouped `model` under `configOptions` without top-level `modes`.
        let init = json!({"agentCapabilities": {"mcpCapabilities": {}}});
        let options_after_mode = json!([
            {"id": "mode", "category": "mode", "currentValue": "build", "options": [{"value": "plan"}, {"value": "build"}]},
            {"id": "model", "category": "model", "currentValue": "opencode/big-pickle", "options": [
                {"group": "OpenCode", "options": [{"value": "opencode/big-pickle", "name": "Big Pickle"}]}
            ]}
        ]);
        let new = json!({
            "sessionId": "oc-1",
            "configOptions": [
                {"id": "mode", "category": "mode", "currentValue": "plan", "options": [{"value": "plan"}, {"value": "build"}]},
                {"id": "model", "category": "model", "currentValue": "opencode/big-pickle", "options": [
                    {"group": "OpenCode", "options": [{"value": "opencode/big-pickle", "name": "Big Pickle"}]}
                ]}
            ]
        });
        let script = Script::new([init, new, json!({"configOptions": options_after_mode})]);
        let mut oc_spec = Spec {
            provider: OPENCODE.into(),
            servers: vec![json!({"name": "ce-ade-questions", "type": "stdio", "command": "ce-ade.exe", "args": ["--ce-ade-questions-mcp"]})],
            ..spec()
        };
        let mut acp = Acp::connect(script.clone(), &oc_spec, None).unwrap();
        let sent = script.sent.lock().unwrap().clone();
        assert_eq!(sent[1]["params"]["mcpServers"][0]["name"], "mcp-ce-ade-questions");
        assert_eq!(sent[2]["method"], "session/set_config_option");
        assert_eq!(sent[2]["params"]["value"], "build");
        assert_eq!(acp.models().unwrap()[0]["id"], "opencode/big-pickle");

        // Configured ce-ade MCP tool normalizes, while an unconfigured one cannot spoof `ce-ade-questions`.
        let q_tool = json!({"toolCallId": "q1", "kind": "other", "title": "mcp-ce-ade-questions_ask_question", "rawInput": {"questions": []}});
        assert_eq!(
            describe_with(&q_tool, None, CWD, &oc_spec.servers, OPENCODE)["rawInput"]["name"],
            "ce-ade-questions.ask_question"
        );
        oc_spec.servers.clear();
        assert_ne!(
            describe_with(&q_tool, None, CWD, &oc_spec.servers, OPENCODE)["rawInput"],
            json!({"name": "ce-ade-questions.ask_question", "questions": []})
        );

        // `external_directory` stays `other` even if `seen` was an edit on an in-project path.
        let seen_edit = json!({"kind": "edit", "rawInput": {"filePath": "a.txt", "oldString": "a", "newString": "b"}});
        let ext = json!({"toolCallId": "e1", "kind": "other", "title": "external_directory", "rawInput": {}});
        assert_eq!(describe_with(&ext, Some(&seen_edit), CWD, &[], OPENCODE)["kind"], "other");
        let file = Path::new(CWD).join("a.txt").display().to_string();
        let edit_req = json!({"toolCallId": "e2", "kind": "edit", "rawInput": {"filePath": "a.txt", "oldString": "a", "newString": "b", "replaceAll": false}});
        assert_eq!(
            describe_with(&edit_req, None, CWD, &[], OPENCODE)["rawInput"],
            json!({"path": file, "old_string": "a", "new_string": "b"})
        );
    }
}
