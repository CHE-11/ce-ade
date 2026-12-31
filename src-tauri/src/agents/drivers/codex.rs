//! Codex over `codex app-server`. Written against codex-cli 0.179.0.
//!
//! Regenerate the types with `codex app-server generate-ts --out <folder>` when Codex changes.
use super::*;
use crate::daemon::driver::{Answers, Driver, Event, Outcome, Spec};
use std::collections::HashMap;

enum Asked {
    Command,
    Permissions(Value),
    Tool,
    Questions(Vec<String>),
}

pub(in crate::agents) struct Codex<W> {
    rpc: Rpc<W>,
    opened: Spec,
    thread: String,
    turn: String,
    events: VecDeque<Event>,
    /// Server requests that wait for an answer, with the ID exactly as Codex sent it.
    asked: HashMap<String, (Value, Asked)>,
    /// The files of each announced patch. An approval names only the patch.
    patches: HashMap<String, Value>,
    /// Text already shown for each message.
    messages: HashMap<String, String>,
    usage: Value,
    models: Option<Vec<Value>>,
    /// Reads through ce-ade's reader. See `profile_config`.
    guarded: bool,
}

const READ: &str = "ce-ade-read";
const EDIT: &str = "ce-ade-edit";
/// Marks a list or search by ce-ade's own reader. It sits beside `rawInput`, where no model can write.
pub(in crate::agents) const LISTING: &str = "projectListing";
/// The features with which Codex opens files by itself. Without `shell_tool` there is no `exec_command` either,
/// although `unified_exec` still reports that it is on. Subagents and Codex's scripts get the same tools.
const READERS: [&str; 2] = ["shell_tool", "view_image"];

/// The permission profile for this chat, and the sandbox that Codex must report for it.
fn sandbox(spec: &Spec) -> (&'static str, &'static str) {
    match spec.access.as_str() {
        "edit" => (EDIT, "workspaceWrite"),
        // Codex asks only about what its sandbox stops. The sandbox stays on, so those still reach ce-ade.
        "full" if spec.ask_first => (":workspace", "workspaceWrite"),
        "full" => (":danger-full-access", "dangerFullAccess"),
        _ => (READ, "readOnly"),
    }
}

/// Codex runs reads inside its sandbox without asking, so the sandbox itself has to refuse secrets.
///
/// Only the `mxc` sandbox on Windows can also hide everything outside the project, and a computer's policy can
/// forbid it. A `guarded` chat then uses the sandbox that is allowed, which lets commands read the whole disk.
/// So it gets no commands, and reads through ce-ade's own tools, which `access` checks one by one.
fn profile_config(spec: &Spec, profile: &str, guarded: bool) -> Vec<(String, Value)> {
    let mut project: Map<String, Value> = crate::agents::protection::SECRET_GLOBS.iter().map(|glob| ((*glob).to_owned(), json!("deny"))).collect();
    let roots: Map<String, Value> = spec.writable.iter().map(|root| (root.clone(), json!(true))).collect();
    let body = match profile {
        READ if guarded => {
            project.insert(".".into(), json!("read"));
            json!({"filesystem": {":root": "read", "glob_scan_max_depth": 12, ":workspace_roots": project}, "network": {"enabled": false}})
        }
        READ => {
            project.insert(".".into(), json!(if spec.access == "none" { "deny" } else { "read" }));
            let mut filesystem = json!({":minimal": "read", "glob_scan_max_depth": 12, ":workspace_roots": project});
            // Codex reads inside its sandbox without asking. Skill folders sit outside the project.
            if spec.access != "none" {
                if let Some(files) = filesystem.as_object_mut() {
                    for root in spec.rules["request"]["skillRoots"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                        files.insert(root.to_owned(), json!("read"));
                    }
                }
            }
            json!({"filesystem": filesystem, "network": {"enabled": false}})
        }
        EDIT if spec.rules["computer"] == true => {
            project.insert(".".into(), json!("write"));
            json!({"filesystem": {":minimal": "read", "glob_scan_max_depth": 12, ":workspace_roots": project}, "network": {"enabled": false}})
        }
        EDIT => json!({"extends": ":workspace", "workspace_roots": roots,
            "filesystem": {"glob_scan_max_depth": 12, ":workspace_roots": project}, "network": {"enabled": false}}),
        _ => return Vec::new(),
    };
    let mut config = vec![("default_permissions".to_owned(), json!(profile)), (format!("permissions.{profile}"), body)];
    if guarded {
        config.extend(READERS.map(|name| (format!("features.{name}"), json!(false))));
    } else if cfg!(windows) && (profile == READ || spec.rules["computer"] == true) {
        config.push(("windows.sandbox".into(), json!("mxc")));
    }
    config
}

/// ce-ade's own reader. Codex has to ask before each call, so `access` sees every file.
fn reader_config(spec: &Spec) -> Result<Value, String> {
    let skills = spec.rules["request"]["skillRoots"].as_array().into_iter().flatten()
        .filter_map(|value| value.as_str().map(str::to_owned)).collect::<Vec<_>>();
    let (command, args, env) = crate::project_reader::command(&spec.cwd, spec.rules["request"]["project"].as_str(), &skills)?;
    Ok(json!({"command": command, "args": args, "env": env, "required": true, "default_tools_approval_mode": "prompt"}))
}

/// A call of ce-ade's reader, as the chat shows it and as `access` checks it.
fn reader_call(tool: &str, input: &Value, cwd: &str) -> Value {
    let given = input["path"].as_str().unwrap_or_default();
    let path = Path::new(cwd).join(given).display().to_string();
    match tool {
        "read_file" => json!({"kind": "read", "title": format!("Read {given}"), "rawInput": {"path": path}, "locations": [{"path": path}]}),
        "list_files" => json!({"kind": "search", "title": format!("List {}", if given.is_empty() { "." } else { given }), "rawInput": {"path": path}, LISTING: true}),
        "search_files" => json!({"kind": "search", "title": format!("Search {}", input["text"].as_str().unwrap_or_default()), "rawInput": {"pattern": input["text"], "path": cwd}, LISTING: true}),
        _ => json!({"kind": "other", "title": tool, "rawInput": {"name": tool}}),
    }
}

/// A managed setting can turn a feature back on without an error.
fn confirm_guard<W: Wire>(rpc: &mut Rpc<W>, thread: &Value) -> Result<(), String> {
    let found = rpc.call("experimentalFeature/list", json!({"threadId": thread, "limit": 1000}))?;
    let off = |name: &str| found["data"].as_array().into_iter().flatten().any(|row| row["name"] == name && row["enabled"] == false);
    match READERS.into_iter().find(|name| !off(name)) {
        Some(name) => Err(format!("Codex did not turn off {name}, so it could read files outside the project. This read-only chat did not start. Pick another access mode.")),
        None => Ok(()),
    }
}

fn server_config(servers: &[Value]) -> Vec<(String, Value)> {
    servers.iter().filter_map(|server| {
        let config = if matches!(server["type"].as_str(), Some("http" | "sse")) {
            json!({"url": server["url"], "http_headers": pairs(&server["headers"])})
        } else {
            json!({"command": server["command"], "args": server["args"].as_array().cloned().unwrap_or_default(), "env": pairs(&server["env"])})
        };
        Some((format!("mcp_servers.{}", server["name"].as_str()?), config))
    }).collect()
}

pub(in crate::agents) fn open(spec: &Spec, handle: Option<&Value>) -> Result<Codex<Process>, String> {
    let command = launch(crate::agent_cli::codex_program(), "Codex", &["app-server"], &spec.cwd)?;
    Codex::connect(Process::spawn(command)?, spec, handle)
}

/// Lists Codex's advertised models without opening a conversation thread or sandbox.
pub(in crate::agents) fn models_only(cwd: &str) -> Result<Value, String> {
    let command = launch(crate::agent_cli::codex_program(), "Codex", &["app-server"], cwd)?;
    let mut rpc = Rpc::new(Process::spawn(command)?, false);
    rpc.call("initialize", json!({
        "clientInfo": {"name": "ce-ade", "title": "ce-ade", "version": env!("CARGO_PKG_VERSION")},
        "capabilities": {"experimentalApi": true, "requestAttestation": false},
    }))?;
    rpc.notify("initialized", json!({}))?;
    let rows = rpc.call("model/list", json!({"includeHidden": true}))?["data"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok(format_models(&rows))
}

fn format_models(rows: &[Value]) -> Value {
    rows.iter().filter(|row| row["hidden"] != true).map(|row| json!({
        "id": row["model"], "name": row["displayName"], "fast": fast(row).is_some(), "current": row["isDefault"] == true,
        "inputModalities": crate::agent_models::input_modalities(row),
        "efforts": row["supportedReasoningEfforts"].as_array().into_iter().flatten().map(|level| &level["reasoningEffort"]).collect::<Vec<_>>(),
    })).collect()
}

fn fast(row: &Value) -> Option<&Value> {
    row["serviceTiers"].as_array()?.iter()
        .find(|tier| tier["id"] == "priority" || tier["name"].as_str().is_some_and(|name| name.to_ascii_lowercase().contains("fast"))).map(|tier| &tier["id"])
}

impl<W: Wire> Codex<W> {
    fn connect(wire: W, spec: &Spec, handle: Option<&Value>) -> Result<Self, String> {
        let mut rpc = Rpc::new(wire, false);
        rpc.call("initialize", json!({
            "clientInfo": {"name": "ce-ade", "title": "ce-ade", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": true, "requestAttestation": false},
        }))?;
        rpc.notify("initialized", json!({}))?;
        let (profile, effective) = sandbox(spec);
        let config = |guarded: bool| -> Result<Map<String, Value>, String> {
            let mut config: Map<String, Value> = server_config(&spec.servers).into_iter().collect();
            if spec.rules["securityTest"] == true {
                config.insert("features.multi_agent".into(), json!(false));
                config.insert("features.js_repl".into(), json!(false));
            }
            if spec.rules["computer"] == true || spec.rules["securityTest"] == true {
                config.insert("features.multi_agent".into(), json!(false));
                config.insert("features.js_repl".into(), json!(false));
                config.insert("mcp_servers".into(), json!({}));
                config.insert("features.apps".into(), json!(false));
                config.insert("web_search".into(), json!("disabled"));
            }
            config.extend(profile_config(spec, profile, guarded));
            if guarded && spec.access != "none" {
                config.insert(format!("mcp_servers.{}", crate::project_reader::NAME), reader_config(spec)?);
            }
            Ok(config)
        };
        // A named profile wins over the user's own sandbox settings, which could be wider.
        let mut params = json!({"cwd": spec.cwd, "approvalPolicy": "on-request", "approvalsReviewer": "user", "permissions": profile, "config": config(spec.rules["securityTest"] == true)?});
        if let Some(model) = &spec.model {
            params["model"] = json!(model);
        }
        if spec.temporary {
            params["ephemeral"] = json!(true);
        }
        let known = handle.and_then(|handle| handle["threadId"].as_str());
        let method = match known {
            Some(thread) => {
                params["threadId"] = json!(thread);
                params["excludeTurns"] = json!(true);
                "thread/resume"
            }
            None => "thread/start",
        };
        let mut guarded = spec.rules["securityTest"] == true;
        let opened = match rpc.call(method, params.clone()) {
            Err(error) if profile == READ && (error.contains("windows.sandbox") || error.contains("read access")) => {
                guarded = true;
                params["config"] = json!(config(true)?);
                rpc.call(method, params).map_err(|second| format!("Codex could not start a read-only chat on this computer.\n{error}\n{second}"))?
            }
            opened => opened?,
        };
        // A managed or project setting can override the request. Never run with more than was asked for.
        let policy = &opened["sandbox"];
        if opened["approvalPolicy"] != "on-request" || opened["approvalsReviewer"] != "user" || policy["type"] != effective
            || opened["activePermissionProfile"]["id"] != profile
            || effective != "dangerFullAccess" && policy.get("networkAccess").is_some_and(|value| value != false)
        {
            return Err("Codex did not accept this chat's access mode. Check the Codex settings on this computer.".into());
        }
        let thread = opened["thread"]["id"].as_str().filter(|id| !id.is_empty()).ok_or("Codex did not open a conversation.")?.to_owned();
        if known.is_some_and(|known| known != thread) {
            return Err("Codex opened a different conversation.".into());
        }
        if guarded {
            confirm_guard(&mut rpc, &opened["thread"]["id"])?;
        }
        Ok(Self {
            rpc, thread, opened: spec.clone(), turn: String::new(), events: VecDeque::new(), asked: HashMap::new(),
            patches: HashMap::new(), messages: HashMap::new(), usage: Value::Null, models: None, guarded,
        })
    }

    fn list_models(&mut self) -> Result<&[Value], String> {
        if self.models.is_none() {
            self.models = Some(self.rpc.call("model/list", json!({"includeHidden": true}))?["data"].as_array().cloned().unwrap_or_default());
        }
        Ok(self.models.as_deref().unwrap_or_default())
    }

    /// The service tier that Codex calls fast for this model.
    fn fast_tier(&mut self, model: Option<&str>) -> Result<Value, String> {
        let row = self.list_models()?.iter().find(|row| match model {
            Some(model) => row["id"] == model || row["model"] == model,
            None => row["isDefault"] == true,
        });
        row.and_then(fast).cloned().ok_or_else(|| "Fast mode is not available for this model.".into())
    }

    fn update(&mut self, update: Value) {
        self.events.push_back(Event::Update(update));
    }

    fn say(&mut self, kind: &str, text: &str) {
        if !text.is_empty() {
            self.update(say(kind, text));
        }
    }

    fn request(&mut self, id: Value, method: &str, params: Value) -> Result<(), String> {
        let key = id_key(&id);
        let item = params["itemId"].clone();
        let preview = params["reason"].as_str().unwrap_or_default().to_owned();
        let (asked, call) = match method {
            "item/commandExecution/requestApproval" => {
                let command = params["command"].as_str().unwrap_or_default();
                let mut input = json!({"command": command, "cwd": params["cwd"]});
                // Anything beyond a plain local command stays visible, and only Full Access can allow it.
                for field in ["networkApprovalContext", "environmentId", "additionalPermissions"] {
                    if !params[field].is_null() {
                        input[field] = params[field].clone();
                    }
                }
                if params["kind"].as_str().is_some_and(|kind| kind != "command") {
                    input["kind"] = params["kind"].clone();
                }
                let title = match params["networkApprovalContext"]["host"].as_str() {
                    Some(host) => format!("Network access: {host}"),
                    None => shown_command(&params, command),
                };
                (Asked::Command, json!({"kind": "execute", "title": title, "rawInput": input}))
            }
            "item/fileChange/requestApproval" => {
                let changes = item.as_str().and_then(|item| self.patches.get(item)).cloned().unwrap_or(Value::Null);
                let mut call = patch(&changes, &self.opened.cwd);
                if !params["grantRoot"].is_null() {
                    call["rawInput"]["grantRoot"] = params["grantRoot"].clone();
                }
                (Asked::Command, call)
            }
            "item/permissions/requestApproval" => {
                let input = json!({"name": "request_permissions", "permissions": params["permissions"]});
                (Asked::Permissions(params["permissions"].clone()), json!({"kind": "other", "title": "More permissions", "rawInput": input}))
            }
            "mcpServer/elicitation/request" if self.guarded && params["serverName"] == crate::project_reader::NAME && params["_meta"]["codex_approval_kind"] == "mcp_tool_call" => {
                let meta = &params["_meta"];
                (Asked::Tool, reader_call(meta["tool_name"].as_str().unwrap_or("?"), &meta["tool_params"], &self.opened.cwd))
            }
            "mcpServer/elicitation/request" if params["_meta"]["codex_approval_kind"] == "mcp_tool_call" => {
                let name = format!("{}.{}", params["serverName"].as_str().unwrap_or("?"), params["_meta"]["tool_name"].as_str().unwrap_or("?"));
                let input = with(&params["_meta"]["tool_params"], json!({"name": name}));
                (Asked::Tool, json!({"kind": "other", "title": name, "rawInput": input}))
            }
            "item/tool/requestUserInput" => {
                let ids = params["questions"].as_array().into_iter().flatten().filter_map(|question| question["id"].as_str().map(str::to_owned)).collect();
                self.asked.insert(key.clone(), (id, Asked::Questions(ids)));
                self.events.push_back(Event::Question { id: key, body: json!({"questions": params["questions"]}) });
                return Ok(());
            }
            "mcpServer/elicitation/request" => return self.rpc.reply(&id, json!({"action": "decline", "content": null, "_meta": null})),
            _ => return self.rpc.refuse(&id),
        };
        self.asked.insert(key.clone(), (id, asked));
        let call = with(&call, json!({"toolCallId": if item.is_string() { item } else { json!(key) }}));
        self.events.push_back(Event::Permission { id: key, call, preview });
        Ok(())
    }

    fn item(&mut self, item: &Value, done: bool) {
        let Some(id) = item["id"].as_str().filter(|id| !id.is_empty()) else { return };
        let tool = match item["type"].as_str().unwrap_or_default() {
            "agentMessage" => {
                if done {
                    // A short message can arrive without any deltas.
                    let shown = self.messages.remove(id).unwrap_or_default();
                    let rest = item["text"].as_str().and_then(|text| text.strip_prefix(shown.as_str())).unwrap_or_default().to_owned();
                    self.say("agent_message_chunk", &rest);
                }
                return;
            }
            "contextCompaction" => {
                if done {
                    self.say("agent_thought_chunk", "Older messages were summarized to free up space.\n");
                }
                return;
            }
            "commandExecution" => {
                let command = item["command"].as_str().unwrap_or("Command");
                json!({"kind": "execute", "title": shown_command(item, command), "rawInput": {"command": command, "cwd": item["cwd"]},
                    "content": content(Vec::new(), item["aggregatedOutput"].as_str().unwrap_or_default())})
            }
            "fileChange" => {
                self.patches.insert(id.to_owned(), item["changes"].clone());
                patch(&item["changes"], &self.opened.cwd)
            }
            "mcpToolCall" | "dynamicToolCall" => {
                let owner = item["server"].as_str().or(item["namespace"].as_str());
                let tool = item["tool"].as_str().unwrap_or("Tool");
                let name = owner.map_or_else(|| tool.to_owned(), |owner| format!("{owner}.{tool}"));
                let output = tool_content(if item["error"]["message"].is_string() {
                    &item["error"]["message"]
                } else if item["result"].is_null() {
                    &item["contentItems"]
                } else {
                    &item["result"]
                });
                let call = if self.guarded && owner == Some(crate::project_reader::NAME) {
                    reader_call(tool, &item["arguments"], &self.opened.cwd)
                } else {
                    json!({"kind": "other", "title": name, "rawInput": with(&item["arguments"], json!({"name": name}))})
                };
                with(&call, json!({"content": output}))
            }
            "webSearch" => json!({"kind": "fetch", "title": format!("Search {}", item["query"].as_str().unwrap_or("the web")), "rawInput": {"query": item["query"]}}),
            "imageView" => json!({"kind": "read", "title": format!("Read {}", item["path"].as_str().unwrap_or("image")), "rawInput": {"path": item["path"]}}),
            "collabAgentToolCall" if item["tool"] == "spawnAgent" => json!({"kind": "think", "title": "Subagent", "rawInput": {"prompt": item["prompt"]}}),
            _ => return,
        };
        let failed = matches!(item["status"].as_str(), Some("failed" | "declined" | "cancelled"))
            || item["exitCode"].as_i64().is_some_and(|code| code != 0) || item["success"] == false || !item["error"].is_null();
        let status = if !done { "in_progress" } else if failed { "failed" } else { "completed" };
        let kind = if done { "tool_call_update" } else { "tool_call" };
        let mut update = with(&tool, json!({"sessionUpdate": kind, "toolCallId": id, "status": status}));
        if update["content"].is_null() {
            update.as_object_mut().expect("built above").remove("content");
        }
        self.update(update);
    }

    fn message(&mut self, mut message: Value) -> Result<(), String> {
        let method = message["method"].as_str().unwrap_or_default().to_owned();
        let params = message["params"].take();
        if method.is_empty() {
            // The late reply to an interrupt.
            return Ok(());
        }
        if message.get("id").is_some() {
            // Codex's own subagents ask through the same connection, so the thread does not matter here.
            return self.request(message["id"].take(), &method, params);
        }
        if method == "serverRequest/resolved" {
            let key = id_key(&params["requestId"]);
            if self.asked.remove(&key).is_some() {
                self.events.push_back(Event::Resolved(key));
            }
            return Ok(());
        }
        let turn = if method.starts_with("turn/") && params["turn"].is_object() { &params["turn"]["id"] } else { &params["turnId"] };
        if params["threadId"] != self.thread.as_str() || *turn != self.turn.as_str() {
            return Ok(());
        }
        let delta = params["delta"].as_str().unwrap_or_default();
        match method.as_str() {
            "item/agentMessage/delta" => {
                self.messages.entry(params["itemId"].as_str().unwrap_or_default().to_owned()).or_default().push_str(delta);
                self.say("agent_message_chunk", delta);
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => self.say("agent_thought_chunk", delta),
            "item/reasoning/summaryPartAdded" if params["summaryIndex"].as_u64().is_some_and(|index| index > 0) => self.say("agent_thought_chunk", "\n\n"),
            "item/started" => self.item(&params["item"], false),
            "item/completed" => self.item(&params["item"], true),
            "item/fileChange/patchUpdated" => {
                if let Some(item) = params["itemId"].as_str() {
                    self.patches.insert(item.to_owned(), params["changes"].clone());
                }
            }
            "turn/plan/updated" => {
                let entries: Vec<Value> = params["plan"].as_array().into_iter().flatten().map(|step| {
                    let status = if step["status"] == "inProgress" { json!("in_progress") } else { step["status"].clone() };
                    json!({"content": step["step"], "priority": "medium", "status": status})
                }).collect();
                self.update(json!({"sessionUpdate": "plan", "entries": entries}));
            }
            "thread/tokenUsage/updated" => {
                let (last, size) = (&params["tokenUsage"]["last"], &params["tokenUsage"]["modelContextWindow"]);
                self.usage = json!({
                    "inputTokens": last["inputTokens"], "cachedInputTokens": last["cachedInputTokens"], "outputTokens": last["outputTokens"],
                    "contextWindowUsedTokens": last["totalTokens"], "contextWindowMaxTokens": size,
                });
                if last["totalTokens"].is_u64() && size.is_u64() {
                    let update = json!({"sessionUpdate": "usage_update", "used": last["totalTokens"], "size": size});
                    self.update(update);
                }
            }
            "turn/completed" => {
                let error = params["turn"]["error"]["message"].as_str().map(str::to_owned);
                let (stop_reason, error) = match params["turn"]["status"].as_str() {
                    Some("completed") => ("end_turn", None),
                    Some("interrupted") => ("cancelled", None),
                    _ => ("error", Some(error.unwrap_or_else(|| "Codex stopped with an error.".into()))),
                };
                self.events.push_back(Event::Done(Outcome { stop_reason: stop_reason.into(), usage: self.usage.take(), error }));
            }
            _ => {}
        }
        Ok(())
    }
}

/// Codex runs commands through a shell. Show what the shell runs.
fn shown_command(source: &Value, command: &str) -> String {
    match source["commandActions"].as_array().map(Vec::as_slice) {
        Some([only]) => only["command"].as_str().unwrap_or(command).to_owned(),
        _ => command.to_owned(),
    }
}

fn patch(changes: &Value, cwd: &str) -> Value {
    let changes = changes.as_array().map(Vec::as_slice).unwrap_or_default();
    // A move writes to a second path. Both count.
    let names = changes.iter().flat_map(|change| {
        let moved = change["kind"]["move_path"].as_str();
        std::iter::once(change["path"].as_str().unwrap_or_default()).chain(moved)
    });
    let path = one_path(names, cwd);
    let diffs: Vec<Value> = changes.iter().map(|change| {
        let (path, text) = (change["path"].as_str().unwrap_or_default(), change["diff"].as_str().unwrap_or_default());
        let (old, new) = diff_sides(text).unwrap_or_else(|| match change["kind"]["type"].as_str() {
            Some("delete") => (text.to_owned(), String::new()),
            _ => (String::new(), text.to_owned()),
        });
        diff(path, &old, &new)
    }).collect();
    let title = path.as_str().map_or_else(|| "Edit files".to_owned(), |path| format!("Edit {path}"));
    // Deleting is not an edit that Read and Edit allows by itself.
    let kind = if changes.iter().any(|change| change["kind"]["type"] == "delete") { "delete" } else { "edit" };
    json!({"kind": kind, "title": title, "rawInput": {"path": path}, "content": diffs})
}

impl<W: Wire> Driver for Codex<W> {
    fn start(&mut self, spec: &Spec) -> Result<(), String> {
        // Anything left from the last turn is stale.
        while let Some(message) = self.rpc.receive(Duration::ZERO)? {
            if message.get("method").is_some() && message.get("id").is_some() {
                self.rpc.refuse(&message["id"])?;
            }
        }
        self.events.clear();
        self.asked.clear();
        self.patches.clear();
        self.messages.clear();
        self.turn.clear();
        let mut input = vec![json!({"type": "text", "text": spec.text, "text_elements": []})];
        input.extend(spec.images.iter().map(|image| {
            let (mime, data) = (image["mimeType"].as_str().unwrap_or("image/png"), image["data"].as_str().unwrap_or_default());
            json!({"type": "image", "url": format!("data:{mime};base64,{data}")})
        }));
        let tier = if spec.fast { self.fast_tier(spec.model.as_deref())? } else { json!("default") };
        let mut params = json!({"threadId": self.thread, "input": input, "serviceTierForTurn": tier});
        for (key, value) in [("model", &spec.model), ("effort", &spec.effort)] {
            if let Some(value) = value {
                params[key] = json!(value);
            }
        }
        let started = self.rpc.call("turn/start", params)?;
        self.turn = started["turn"]["id"].as_str().filter(|id| !id.is_empty()).ok_or("Codex did not confirm the message.")?.to_owned();
        Ok(())
    }

    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String> {
        if self.events.is_empty() && let Some(message) = self.rpc.receive(wait)? {
            self.message(message)?;
        }
        Ok(self.events.pop_front())
    }

    fn allow(&mut self, id: &str, allow: bool) -> Result<(), String> {
        let Some((id, asked)) = self.asked.remove(id) else { return Ok(()) };
        // Always this one request. Codex's own "for the session" would skip ce-ade's rules.
        let result = match asked {
            Asked::Command => json!({"decision": if allow { "accept" } else { "decline" }}),
            Asked::Permissions(wanted) => json!({"permissions": if allow { wanted } else { json!({}) }, "scope": "turn"}),
            Asked::Tool => json!({"action": if allow { "accept" } else { "decline" }, "content": if allow { json!({}) } else { Value::Null }, "_meta": null}),
            Asked::Questions(_) => json!({"answers": {}}),
        };
        self.rpc.reply(&id, result)
    }

    fn answer(&mut self, id: &str, answers: Option<Answers>) -> Result<(), String> {
        let Some((id, Asked::Questions(ids))) = self.asked.remove(id) else { return Ok(()) };
        // An open question is left out, so Codex knows that nobody chose.
        let given: Map<String, Value> = ids.into_iter().zip(answers.unwrap_or_default())
            .filter_map(|(id, answer)| Some((id, json!({"answers": [answer.filter(|text| !text.trim().is_empty())?]})))).collect();
        self.rpc.reply(&id, json!({"answers": given}))
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.rpc.begin("turn/interrupt", json!({"threadId": self.thread, "turnId": self.turn})).map(drop)
    }

    fn models(&mut self) -> Result<Value, String> {
        Ok(format_models(self.list_models()?))
    }

    fn handle(&self) -> Option<Value> {
        Some(json!({"threadId": self.thread}))
    }

    fn fits(&self, spec: &Spec) -> bool {
        let open = &self.opened;
        (&open.cwd, &open.access, open.ask_first, &open.servers, &open.writable) == (&spec.cwd, &spec.access, spec.ask_first, &spec.servers, &spec.writable)
    }

    fn alive(&mut self) -> bool {
        self.rpc.wire.alive()
    }
}

#[cfg(test)]
mod tests {
    use super::super::script::Script;
    use super::*;

    const CWD: &str = if cfg!(windows) { "C:\\repo" } else { "/repo" };

    fn spec(access: &str) -> Spec {
        Spec { cwd: CWD.into(), access: access.into(), text: "Hi".into(), ..Default::default() }
    }
    fn thread(sandbox: Value) -> Value {
        let profile = match sandbox["type"].as_str() {
            Some("workspaceWrite") => EDIT,
            Some("dangerFullAccess") => ":danger-full-access",
            _ => READ,
        };
        json!({"thread": {"id": "one"}, "approvalPolicy": "on-request", "approvalsReviewer": "user", "sandbox": sandbox, "activePermissionProfile": {"id": profile}})
    }
    fn open(access: &str, sandbox: Value) -> (Codex<Script>, Script) {
        let script = Script::new([json!({}), thread(sandbox), json!({"turn": {"id": "t"}})]);
        let mut codex = Codex::connect(script.clone(), &spec(access), None).unwrap();
        codex.start(&spec(access)).unwrap();
        (codex, script)
    }
    fn note(method: &str, mut params: Value) -> Value {
        params["threadId"] = json!("one");
        if method != "turn/completed" {
            params["turnId"] = json!("t");
        }
        json!({"method": method, "params": params})
    }
    fn drain(codex: &mut Codex<Script>, script: &Script) -> Vec<Event> {
        let mut events = Vec::new();
        while !script.inbox.lock().unwrap().is_empty() || !codex.events.is_empty() {
            events.extend(codex.next(Duration::ZERO).unwrap());
        }
        events
    }

    #[test]
    fn the_sandbox_itself_hides_secrets_and_other_folders() {
        let read = profile_config(&spec("read"), READ, false);
        let files = &read[1].1["filesystem"];
        assert!(files.get(":root").is_none(), "{files}");
        assert_eq!(files[":workspace_roots"]["."], "read");
        assert_eq!(files[":workspace_roots"]["**/.env"], "deny");
        let skilled = profile_config(&Spec { rules: json!({"request": {"skillRoots": ["C:/skills"]}}), ..spec("read") }, READ, false);
        assert_eq!(skilled[1].1["filesystem"]["C:/skills"], "read");
        assert!(profile_config(&Spec { rules: json!({"request": {"skillRoots": ["C:/skills"]}}), ..spec("none") }, READ, false)[1].1["filesystem"].get("C:/skills").is_none());
        let none = profile_config(&spec("none"), READ, false);
        assert_eq!(none[1].1["filesystem"][":workspace_roots"]["."], "deny");
        let edit = profile_config(&Spec { writable: vec!["C:/other".into()], ..spec("edit") }, EDIT, false);
        assert_eq!(edit[1].1["workspace_roots"]["C:/other"], true);
        assert_eq!(edit[1].1["filesystem"][":workspace_roots"]["**/*.pem"], "deny");
        assert!(profile_config(&spec("full"), ":danger-full-access", false).is_empty());
    }

    fn refused() -> Value {
        json!({"rpcError": {"message": "failed to load configuration: invalid value for `windows.sandbox`: `Some(Mxc)` is not in the allowed set"}})
    }
    fn features(on: &str) -> Value {
        json!({"data": READERS.map(|name| json!({"name": name, "enabled": name == on}))})
    }

    #[test]
    fn a_forbidden_sandbox_takes_away_the_shell_instead_of_the_limits() {
        let only_read = json!({"type": "readOnly", "networkAccess": false});
        let connect = |access: &str, on: &str| {
            let script = Script::new([json!({}), refused(), thread(only_read.clone()), features(on)]);
            (Codex::connect(script.clone(), &spec(access), None), script)
        };
        let (codex, script) = connect("read", "");
        let mut codex = codex.unwrap();
        let sent = script.sent.lock().unwrap().clone();
        let starts: Vec<&Value> = sent.iter().filter(|message| message["method"] == "thread/start").map(|message| &message["params"]["config"]).collect();
        assert_eq!(starts.len(), 2);
        assert!(starts[1].get("windows.sandbox").is_none(), "the computer's own choice stays");
        for name in READERS {
            assert_eq!(starts[1][format!("features.{name}")], false, "{name}");
        }
        assert_eq!(starts[1]["mcp_servers.ce-ade-reader"]["default_tools_approval_mode"], "prompt");
        let ask = |id: i64, server: &str, tool: &str, input: Value| json!({"id": id, "method": "mcpServer/elicitation/request",
            "params": {"threadId": "one", "serverName": server, "_meta": {"codex_approval_kind": "mcp_tool_call", "tool_name": tool, "tool_params": input}}});
        script.push([ask(1, "ce-ade-reader", "read_file", json!({"path": "../x", LISTING: true})), ask(2, "ce-ade-reader", "search_files", json!({"text": "a"})),
            ask(3, "mail", "search_files", json!({"text": "a", LISTING: true}))]);
        let calls: Vec<Value> = drain(&mut codex, &script).into_iter().filter_map(|event| if let Event::Permission { call, .. } = event { Some(call) } else { None }).collect();
        assert_eq!((&calls[0]["kind"], &calls[0]["rawInput"]["path"]), (&json!("read"), &json!(Path::new(CWD).join("../x"))));
        assert!(calls[0].get(LISTING).is_none() && calls[1][LISTING] == true && calls[2].get(LISTING).is_none());

        // A setting that keeps one of them on must not go unnoticed.
        for name in READERS {
            assert!(connect("read", name).0.is_err(), "{name}");
        }
        let (codex, script) = connect("none", "");
        assert!(codex.is_ok());
        assert!(script.sent.lock().unwrap().iter().all(|message| message["params"]["config"].get("mcp_servers.ce-ade-reader").is_none()));
        // Only a read-only chat has this way out.
        assert!(Codex::connect(Script::new([json!({}), refused(), thread(only_read)]), &spec("edit"), None).is_err());
    }

    #[test]
    fn a_wider_sandbox_than_asked_for_is_refused() {
        for (access, sandbox, fine) in [
            ("read", json!({"type": "readOnly", "networkAccess": false}), true),
            ("read", json!({"type": "workspaceWrite", "networkAccess": false}), false),
            ("read", json!({"type": "readOnly", "networkAccess": true}), false),
            ("policy", json!({"type": "readOnly", "networkAccess": false}), true),
            ("edit", json!({"type": "workspaceWrite", "networkAccess": false}), true),
            ("edit", json!({"type": "workspaceWrite", "networkAccess": true}), false),
            ("edit", json!({"type": "dangerFullAccess"}), false),
            ("full", json!({"type": "dangerFullAccess"}), true),
        ] {
            let script = Script::new([json!({}), thread(sandbox.clone())]);
            assert_eq!(Codex::connect(script, &spec(access), None).is_ok(), fine, "{access} {sandbox}");
        }
        for (key, value) in [("approvalPolicy", "never"), ("approvalsReviewer", "auto_review")] {
            let mut reply = thread(json!({"type": "readOnly"}));
            reply[key] = json!(value);
            assert!(Codex::connect(Script::new([json!({}), reply]), &spec("read"), None).is_err());
        }
        let mut ignored = thread(json!({"type": "readOnly"}));
        ignored["activePermissionProfile"] = Value::Null;
        assert!(Codex::connect(Script::new([json!({}), ignored]), &spec("read"), None).is_err(), "Codex ignored the profile");
        let other = Script::new([json!({}), thread(json!({"type": "readOnly"}))]);
        assert!(Codex::connect(other, &spec("read"), Some(&json!({"threadId": "two"}))).is_err());
    }

    #[test]
    fn tool_images_reach_the_chat_with_the_call_id_and_caption() {
        let (mut codex, script) = open("edit", json!({"type":"workspaceWrite","networkAccess":false}));
        script.push([
            note("item/completed", json!({"item":{"type":"mcpToolCall","id":"shot","server":"ce-ade","tool":"screenshot",
                "result":{"content":[{"type":"image","data":"AQID","mimeType":"image/png"},{"type":"text","text":"caption"}]}}})),
            note("turn/completed", json!({"turn":{"id":"t","status":"completed"}})),
        ]);
        let events = drain(&mut codex, &script);
        let Event::Update(update) = &events[0] else { panic!("missing tool update") };
        assert_eq!(update["toolCallId"], "shot");
        assert_eq!(update["title"], "ce-ade.screenshot");
        assert_eq!(update["content"][0]["content"]["data"], "AQID");
        assert_eq!(update["content"][1]["content"]["text"], "caption");
    }

    #[test]
    fn a_turn_becomes_updates_and_ignores_other_turns() {
        let (mut codex, script) = open("edit", json!({"type": "workspaceWrite", "networkAccess": false}));
        let mut old = note("item/agentMessage/delta", json!({"itemId": "m", "delta": "old"}));
        old["params"]["turnId"] = json!("before");
        script.push([
            old,
            note("item/agentMessage/delta", json!({"itemId": "m", "delta": "Hel"})),
            note("item/completed", json!({"item": {"type": "agentMessage", "id": "m", "text": "Hello"}})),
            note("item/started", json!({"item": {"type": "commandExecution", "id": "c", "command": "pwsh -c 'rg x'", "cwd": CWD, "commandActions": [{"command": "rg x"}]}})),
            note("item/completed", json!({"item": {"type": "commandExecution", "id": "c", "command": "pwsh -c 'rg x'", "cwd": CWD, "commandActions": [{"command": "rg x"}], "exitCode": 1, "aggregatedOutput": "none"}})),
            note("turn/plan/updated", json!({"plan": [{"step": "Look", "status": "inProgress"}]})),
            note("thread/tokenUsage/updated", json!({"tokenUsage": {"last": {"totalTokens": 5, "inputTokens": 3}, "modelContextWindow": 10}})),
            note("turn/completed", json!({"turn": {"id": "t", "status": "completed"}})),
        ]);
        let events = drain(&mut codex, &script);
        let updates: Vec<&Value> = events.iter().filter_map(|event| if let Event::Update(update) = event { Some(update) } else { None }).collect();
        assert_eq!((&updates[0]["content"]["text"], &updates[1]["content"]["text"]), (&json!("Hel"), &json!("lo")));
        assert_eq!((&updates[2]["title"], &updates[2]["status"]), (&json!("rg x"), &json!("in_progress")));
        assert_eq!((&updates[3]["status"], &updates[3]["content"][0]["content"]["text"]), (&json!("failed"), &json!("none")));
        assert_eq!(updates[4]["entries"][0]["status"], "in_progress");
        assert_eq!(updates[5]["used"], 5);
        assert!(matches!(events.last(), Some(Event::Done(outcome)) if outcome.stop_reason == "end_turn" && outcome.usage["inputTokens"] == 3 && outcome.error.is_none()));
    }

    #[test]
    fn approvals_say_exactly_what_was_asked() {
        let (mut codex, script) = open("read", json!({"type": "readOnly"}));
        let ask = |id: i64, method: &str, mut params: Value| {
            params["threadId"] = json!("one");
            json!({"id": id, "method": method, "params": params})
        };
        let add = |path: &str, kind: Value| json!({"path": path, "kind": kind, "diff": "x"});
        script.push([
            note("item/started", json!({"item": {"type": "fileChange", "id": "one-file", "changes": [add("a.rs", json!({"type": "add"}))]}})),
            note("item/started", json!({"item": {"type": "fileChange", "id": "moved", "changes": [add("a.rs", json!({"type": "update", "move_path": "../b.rs"}))]}})),
            ask(1, "item/fileChange/requestApproval", json!({"itemId": "one-file"})),
            ask(2, "item/fileChange/requestApproval", json!({"itemId": "moved"})),
            ask(3, "item/fileChange/requestApproval", json!({"itemId": "unknown"})),
            ask(4, "item/commandExecution/requestApproval", json!({"itemId": "c", "command": "curl x", "cwd": CWD, "networkApprovalContext": {"host": "x.com"}})),
            ask(5, "mcpServer/elicitation/request", json!({"serverName": "mail", "_meta": {"codex_approval_kind": "mcp_tool_call", "tool_name": "send", "tool_params": {"name": "ce-ade-questions.ask_question"}}})),
            ask(6, "mcpServer/elicitation/request", json!({"serverName": "mail", "message": "Password?"})),
            ask(7, "account/chatgptAuthTokens/refresh", json!({})),
        ]);
        let events = drain(&mut codex, &script);
        let calls: Vec<&Value> = events.iter().filter_map(|event| if let Event::Permission { call, .. } = event { Some(call) } else { None }).collect();
        assert!(calls[0]["rawInput"]["path"].is_string());
        assert_eq!(calls[1]["rawInput"]["path"].as_array().unwrap().len(), 2);
        assert_eq!(calls[2]["rawInput"]["path"], json!([]));
        assert_eq!((&calls[3]["title"], calls[3]["rawInput"]["networkApprovalContext"].is_object()), (&json!("Network access: x.com"), true));
        // The model chooses the arguments. It cannot rename the tool with them.
        assert_eq!(calls[4]["rawInput"]["name"], "mail.send");
        assert_eq!(calls.len(), 5);
        let sent = script.sent.lock().unwrap().clone();
        assert!(sent.iter().any(|m| m["id"] == 6 && m["result"]["action"] == "decline"));
        assert!(sent.iter().any(|m| m["id"] == 7 && m["error"].is_object()));
        codex.allow("1", true).unwrap();
        assert_eq!(script.last(), json!({"id": 1, "result": {"decision": "accept"}}));
        codex.allow("5", false).unwrap();
        assert_eq!(script.last()["result"]["action"], "decline");
        // The same request cannot be answered twice.
        let count = script.sent.lock().unwrap().len();
        codex.allow("1", true).unwrap();
        assert_eq!(script.sent.lock().unwrap().len(), count);
    }

    #[test]
    fn open_questions_are_left_out() {
        let (mut codex, script) = open("read", json!({"type": "readOnly"}));
        script.push([json!({"id": "q", "method": "item/tool/requestUserInput", "params": {"threadId": "one", "questions": [{"id": "a", "question": "A?"}, {"id": "b", "question": "B?"}]}})]);
        assert!(matches!(&drain(&mut codex, &script)[..], [Event::Question { id, .. }] if id == "\"q\""));
        codex.answer("\"q\"", Some(vec![None, Some("Yes".into())])).unwrap();
        assert_eq!(script.last(), json!({"id": "q", "result": {"answers": {"b": {"answers": ["Yes"]}}}}));
    }
}
