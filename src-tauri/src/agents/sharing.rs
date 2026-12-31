//! Local stdio adapter for the headless relay host. The CLI chooses the roots once.
//! Network requests never supply paths, provider commands, MCP servers or a daemon Spec.
use super::*;
use crate::daemon::{self, client::Client};
use std::io::Write;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

const WAIT: Duration = Duration::from_secs(12);
const DENIED: &str = "That chat is unavailable in the shared projects.";
const STALE: &str = "That turn is no longer active. Refresh the chat.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    projects: Vec<PathBuf>,
    edit: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    List { offset: Option<usize> },
    Create { project: usize, provider: String },
    Read { chat: String, before: Option<usize> },
    Live { chat: String, turn: String, offset: usize },
    Send { chat: String, text: String, turn: Uuid },
    Cancel { chat: String, turn: String },
    Permission { chat: String, turn: String, request: String, choice: String },
    Question { chat: String, turn: String, request: String, answers: Vec<Option<String>> },
}

struct Share {
    roots: Vec<PathBuf>,
    providers: Vec<String>,
    edit: bool,
}

fn canonical(path: &Path) -> Option<PathBuf> {
    (path.is_absolute() && path.is_dir()).then(|| path.canonicalize().ok()).flatten()
}

fn clipped(text: &str, limit: usize) -> String {
    if text.len() <= limit { return text.to_owned(); }
    format!("{}…", &text[..text.floor_char_boundary(limit)])
}

fn fake() -> bool {
    cfg!(debug_assertions) && std::env::var_os("CE_ADE_REMOTE_TEST").is_some()
}

impl Share {
    fn new(settings: Settings) -> Result<Self, String> {
        if !(1..=32).contains(&settings.projects.len()) {
            return Err("Share between one and 32 project directories.".into());
        }
        let mut roots = Vec::new();
        for path in settings.projects {
            let root = canonical(&path).ok_or("A shared project directory does not exist.")?;
            if root.parent().is_none() || roots.contains(&root) {
                return Err("Use distinct project folders, not a drive root.".into());
            }
            roots.push(root);
        }
        let providers = if fake() { vec!["fake".to_owned()] } else {
            host::AGENTS.iter().filter(|provider| remote::driver_cli_found(provider)).map(|s| s.to_string()).collect()
        };
        Ok(Self { roots, providers, edit: settings.edit })
    }

    fn project(&self, cwd: &str) -> Option<usize> {
        let path = canonical(Path::new(cwd))?;
        self.roots.iter().position(|root| *root == path)
    }

    fn root(&self, index: usize) -> Result<String, String> {
        let path = self.roots.get(index).ok_or(DENIED)?;
        if canonical(path).as_ref() != Some(path) { return Err(DENIED.into()); }
        crate::files::display_path(path).into_os_string().into_string().map_err(|_| DENIED.to_owned())
    }

    fn chat(&self, id: &str, listing: bool) -> Option<Chat> {
        if !valid_record_id(id) || !id.starts_with("chat-") { return None; }
        let path = chats::Owner::Daemon.dir().join(format!("{id}.json"));
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || path.with_extension("ce-ade-closed").exists() { return None; }
        let h = if listing { cached_session_header(&path, Ok(meta)) } else { read_session_header(&path) }?;
        if h.closed || h.record_id != id || h.name == "ce-ade-git"
            || h.name.starts_with("ce-ade-swarm-") || h.name.starts_with("ce-ade-cheap-") { return None; }
        let project = self.project(&h.cwd)?;
        let provider = h.agent_command.strip_prefix("ce-ade ")?;
        if !host::AGENTS.contains(&provider) && !(fake() && provider == "fake") { return None; }
        let summary = read_session_summary(&chats::Owner::Daemon.dir(), id).or(h.request_summary);
        let title = session_title(&path, h.title, summary.is_some()).or(summary).unwrap_or_else(|| {
            if h.name.starts_with("remote-") { "New chat".to_owned() } else { h.name.clone() }
        });
        Some(Chat {
            id: id.to_owned(), project, name: h.name, provider: provider.to_owned(),
            title: clipped(&title, 180), updated: h.last_used_at.or(h.created_at).unwrap_or_default(),
        })
    }

    fn list(&self, state: &State, offset: usize) -> Result<Value, String> {
        let dir = chats::Owner::Daemon.dir();
        let mut rows = Vec::new();
        if dir.is_dir() {
            for entry in fs::read_dir(dir).map_err(|_| "Cannot read the saved chats.")?.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|s| s == "json")
                    && let Some(id) = path.file_stem().and_then(|s| s.to_str())
                    && let Some(chat) = self.chat(id, true) {
                    rows.push(chat);
                }
            }
        }
        rows.sort_by(|a,b| b.updated.cmp(&a.updated).then(a.id.cmp(&b.id)));
        let count = rows.len();
        let state = state.lock().unwrap_or_else(|e| e.into_inner());
        let chats: Vec<_> = rows.iter().skip(offset).take(100).map(|c| json!({
            "id":c.id, "title":c.title, "provider":c.provider, "project":c.project,
            "running":state.active.contains_key(&c.id),
            "waiting":state.active.get(&c.id).is_some_and(|t| !t.requests.is_empty()),
        })).collect();
        Ok(json!({"chats":chats, "count":count, "providers":self.providers, "edit":self.edit,
            "projects":self.roots.iter().map(|p| crate::files::display_path(p)).collect::<Vec<_>>()}))
    }

    fn send(&self, client: &Client, chat: Chat, text: String, turn: Uuid) -> Result<Value, String> {
        if !self.providers.contains(&chat.provider) { return Err("Install this provider on the server first.".into()); }
        if text.trim().is_empty() || text.len() > 64 * 1024 { return Err("Enter a message up to 64 KiB.".into()); }
        let project = self.root(chat.project)?;
        let summary = clip_summary(&text);
        let mut req = PromptRequest {
            project, agent: chat.provider, session: chat.name, record_id: Some(chat.id.clone()),
            turn_id: turn.to_string(), prompt: text, work_mode: Some("agent".into()),
            permission_mode: if self.edit { "edit-project-ask" } else { "read-project-strict" }.into(),
            always_ask: vec!["edit".into(), "write".into()],
            ..Default::default()
        };
        protection::prepare(&mut req)?;
        req.resolve_checkout().map_err(|_| DENIED)?;
        if self.project(req.cwd()) != Some(chat.project) { return Err(DENIED.into()); }
        let root = Path::new(&req.project);
        let (guided, _) = crate::agent_rules::prepend(root, &req.prompt, &[]);
        let guided = crate::agent_ignore::wrap_prompt(root, &guided);
        req.prompt = wrap_project_policy(&req.permission_mode, req.cwd(), &guided, &[], &[]);
        let questions = crate::agent_questions::agent_server(&req.project, &req.session)?;
        let tools = mcp_document(&[questions])["mcpServers"].take().as_array().cloned().unwrap_or_default();
        let mut spec = remote::spec(None, &req, &chat.id, tools)?;
        // Imported chats without a provider handle need the same context as a local reply.
        if let Some(prior) = chats::prior_context(&chat.id) {
            spec.text = format!("Continue this conversation from the earlier transcript.\n\n{prior}\n\n{}", spec.text);
            spec.rules["resumingTranscript"] = json!(true);
        }
        client.call(json!({"op":"prompt","spec":spec}), WAIT)?;
        if let Some(summary) = summary {
            let _ = write_session_summary(&chats::Owner::Daemon.dir(), &chat.id, &summary);
        }
        Ok(json!({"turn":turn}))
    }

    fn request(&self, request: Request, state: &State, client: &Client) -> Result<Value, String> {
        use Request::*;
        let owned = |id: &str| self.chat(id, false).ok_or_else(|| DENIED.to_owned());
        let current = |chat: &str, turn: &str, request: Option<&str>| -> Result<(), String> {
            let row = owned(chat)?;
            let state = state.lock().unwrap_or_else(|e| e.into_inner());
            let active = state.active.get(chat).filter(|a| a.turn == turn && row.project == a.project)
                .ok_or(STALE)?;
            if request.is_some_and(|id| !active.requests.iter().any(|r| r["id"] == id)) {
                return Err(STALE.into());
            }
            Ok(())
        };
        match request {
            List { offset } => self.list(state, offset.unwrap_or_default()),
            Create { project, provider } => {
                if !self.providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                let root = self.root(project)?;
                let name = format!("remote-{}", Uuid::new_v4());
                let chat = chats::create(chats::Owner::Daemon, &chats::Owner::Daemon.dir(), &root, &provider, &name)?;
                crate::project_identity::remember_chat(&root, &chat.record_id)?;
                Ok(json!({"chat":chat.record_id}))
            }
            Read { chat, before } => {
                let row = owned(&chat)?;
                let file = session_file(&row.provider, &chat)?;
                let record = read_session_file(&file).map_err(|_| DENIED)?;
                if self.project(&record_cwd(&record)) != Some(row.project) || find_record_id(&record).as_deref() != Some(&chat) {
                    return Err(DENIED.into());
                }
                let state = state.lock().unwrap_or_else(|e| e.into_inner());
                let active = state.active.get(&chat).filter(|a| row.project == a.project);
                let messages = record["messages"].as_array().ok_or(DENIED)?;
                let end = active.and_then(|a| messages.iter().rposition(|m| m["User"]["id"] == a.turn)).unwrap_or(messages.len());
                let limit = before.unwrap_or(end).min(end);
                let mut start = limit;
                let mut history = Vec::new();
                let mut bytes = 0;
                while start > 0 && history.len() < 80 && bytes < 90_000 {
                    start -= 1;
                    let m = &messages[start];
                    let user = m.get("User").is_some();
                    let mut text = joined_text(m[if user { "User" } else { "Agent" }].get("content"));
                    if user { text = display_user_text(&record_cwd(&record), &text); }
                    if text.is_empty() { continue; }
                    let text = clipped(&text, 64_000);
                    bytes += text.len();
                    history.push(json!({"user":user, "text":text}));
                }
                history.reverse();
                Ok(json!({"history":history, "before":start, "turn":active.map(|a| &a.turn),
                    "outcome":state.outcomes.get(&chat)}))
            }
            Live { chat, turn, offset } => {
                let row = owned(&chat)?;
                let state = state.lock().unwrap_or_else(|e| e.into_inner());
                let Some(a) = state.active.get(&chat).filter(|a| a.turn == turn && a.project == row.project)
                    else { return Ok(Value::Null) };
                let text = a.text.get(offset..).ok_or(STALE)?;
                let text = &text[..text.floor_char_boundary(48_000)];
                Ok(json!({"turn":turn, "prompt":if offset == 0 { a.prompt.as_str() } else { "" }, "requests":a.requests, "tool":a.tool,
                    "text":text, "offset":offset+text.len(), "more":offset+text.len()<a.text.len()}))
            }
            Send { chat, text, turn } => self.send(client, owned(&chat)?, text, turn),
            Cancel { chat, turn } => {
                current(&chat, &turn, None)?;
                client.call(json!({"op":"cancel", "turn":turn}), WAIT)
            }
            Permission { chat, turn, request, choice } => {
                current(&chat, &turn, Some(&request))?;
                if !matches!(choice.as_str(), "once" | "deny") { return Err("Choose Allow once or Deny.".into()); }
                if choice == "once" && !state.lock().unwrap_or_else(|e| e.into_inner()).active.get(&chat)
                    .is_some_and(|a| a.turn == turn && a.requests.iter().any(|r| r["id"] == request && r["canAllow"] == true)) {
                    return Err("Approve this operation on the server desktop.".into());
                }
                client.call(json!({"op":"permission","turn":turn,"request":request,"choice":choice}), WAIT)
            }
            Question { chat, turn, request, answers } => {
                current(&chat, &turn, Some(&request))?;
                if answers.len() > crate::agent_questions::MAX_QUESTIONS
                    || answers.iter().flatten().any(|answer| answer.encode_utf16().count() > 8000) {
                    return Err("Invalid remote answer.".into());
                }
                client.call(json!({"op":"question","turn":turn,"request":request,"answers":answers}), WAIT)
            }
        }
    }
}

struct Chat {
    id: String,
    project: usize,
    name: String,
    provider: String,
    title: String,
    updated: String,
}

#[derive(Default)]
struct Active {
    project: usize,
    turn: String,
    prompt: String,
    text: String,
    requests: Vec<Value>,
    tool: String,
}

#[derive(Default)]
struct Turns {
    active: HashMap<String, Active>,
    outcomes: HashMap<String, Value>,
}
type State = Arc<Mutex<Turns>>;

fn output(frame: Value) {
    let mut out = std::io::stdout().lock();
    if writeln!(out, "{frame}").and_then(|_| out.flush()).is_err() {
        std::process::exit(1);
    }
}

// Build only the public view. Raw daemon events include private rules and provider metadata.
fn observe(share: &Share, state: &State, frame: Value) -> Option<()> {
    let chat = frame["chat"].as_str()?;
    if !chat.starts_with("chat-") { return None; }
    let turn = frame["turn"].as_str()?;
    let kind = frame["event"].as_str()?;
    let data = &frame["data"];
    let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
    if kind == "started" {
        state.active.remove(chat);
        state.outcomes.remove(chat);
        let project = share.project(data["cwd"].as_str()?)?;
        let request = &data["rules"]["request"];
        if request["additionalProjects"].as_array().is_some_and(|projects| projects.iter()
            .any(|p| p["path"].as_str().and_then(|path| share.project(path)).is_none())) { return None; }
        if share.project(request["project"].as_str()?)? != project || share.chat(chat, false)?.project != project {
            return None;
        }
        state.active.insert(chat.to_owned(), Active {
            project, turn: turn.to_owned(), prompt: clipped(request["prompt"].as_str().unwrap_or_default(), 64_000),
            ..Default::default()
        });
    } else {
        let a = state.active.get_mut(chat).filter(|a| a.turn == turn)?;
        match kind {
            "update" => match data["sessionUpdate"].as_str()? {
                "agent_message_chunk" => {
                    if a.text.len() < 4 * 1024 * 1024 { a.text.push_str(data["content"]["text"].as_str()?); }
                }
                "tool_call" => a.tool = clipped(data["title"].as_str()?, 260),
                "tool_call_update" if matches!(data["status"].as_str(), Some("completed" | "failed")) => a.tool.clear(),
                _ => return None,
            },
            "permission" => {
                // A locally started turn can have broader rights than the remote grant.
                let limit = PromptRequest {
                    project: share.root(a.project).ok()?,
                    permission_mode: if share.edit { "edit-project-ask" } else { "read-project-strict" }.into(),
                    ..Default::default()
                };
                let can_allow = protection::block(&limit, Some(&data["call"])).is_none();
                a.requests.push(json!({"kind":kind,"id":data["id"],"canAllow":can_allow,
                    "title":clipped(data["call"]["title"].as_str().unwrap_or("Tool request"), 1024),
                    "preview":clipped(data["preview"].as_str().unwrap_or_default(), 4096)}));
            }
            "question" => {
                // Providers can use strings or objects for choices. Preserve their
                // original labels when returning a selection to the provider.
                let body = &data["body"];
                let (_, items) = crate::agent_questions::normalize_questions(body).ok()?;
                let questions: Vec<_> = items.iter().enumerate().map(|(index, item)| {
                    let choices: Vec<_> = body["questions"][index]["options"].as_array().into_iter().flatten()
                        .take(crate::agent_questions::MAX_OPTIONS)
                        .filter_map(|o| o.as_str().or_else(|| o["label"].as_str()))
                        .filter(|label| !label.trim().is_empty()).map(|label| clipped(label, 600)).collect();
                    json!({"question":item.question, "options":choices, "multiSelect":item.multi_select})
                }).collect();
                a.requests.push(json!({"kind":kind,"id":data["id"],"questions":questions}));
            }
            "permissionCleared" | "questionCleared" => a.requests.retain(|r| r["id"] != data["id"]),
            "finished" => {
                state.active.remove(chat);
                state.outcomes.insert(chat.to_owned(), json!({"status":data["status"],
                    "message":clipped(data["message"].as_str().unwrap_or_default(), 600)}));
            }
            _ => return None,
        }
    }
    drop(state);
    output(json!({"changed":chat, "list":kind != "update", "history":matches!(kind, "started" | "finished")}));
    Some(())
}

pub(crate) fn serve() -> Result<(), String> {
    let mut input = std::io::stdin().lock();
    let read = |r: &mut std::io::StdinLock<'_>| daemon::read_frame(r, 512 * 1024).map_err(|_| "Invalid host input.");
    let settings = serde_json::from_value(read(&mut input)?.ok_or("Missing host settings.")?).map_err(|_| "Invalid host settings.")?;
    let share = Arc::new(Share::new(settings)?);
    let state = State::default();
    let (view, turns) = (share.clone(), state.clone());
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let client = daemon::launch::ensure(&remote::home(), &exe, move |event| {
        let Some(frame) = event else { std::process::exit(1) };
        observe(&view, &turns, frame);
    })?;
    client.call(json!({"op":"host"}), WAIT).map_err(|_| "Stop the old daemon or update it in Settings, then retry.")?;
    client.call(json!({"op":"subscribe"}), WAIT)?;
    output(json!({"ready":true, "projects":share.roots, "edit":share.edit, "home":remote::home()}));
    while let Some(mut frame) = read(&mut input)? {
        let Some(id) = frame["id"].as_u64() else { continue; };
        let result = serde_json::from_value(frame["request"].take())
            .map_err(|_| "Invalid remote chat request.".to_string())
            .and_then(|request| share.request(request, &state, &client));
        let reply = match result {
            Ok(value) => json!({"id":id, "result":value}),
            Err(error) => json!({"id":id, "error":clipped(&error, 600)}),
        };
        if reply.to_string().len() > 1_200_000 {
            output(json!({"id":id, "error":"This response is too large. Open it locally."}));
        } else {
            output(reply);
        }
    }
    Ok(())
}
