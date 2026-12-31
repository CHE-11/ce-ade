//! Local stdio adapter for the headless relay host. The CLI chooses the roots once.
//! Only explicitly granted workspace operations accept root-relative file names.
use super::*;
use crate::daemon::{self, client::Client};
use std::io::Write;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

mod access;
mod files;
mod language;
mod integration;
mod processes;
mod workspaces;
use workspaces::{Identity, Workspace};

const WAIT: Duration = Duration::from_secs(12);
const DENIED: &str = "That chat is unavailable in the shared projects.";
const STALE: &str = "That turn is no longer active. Refresh the chat.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    projects: Vec<PathBuf>,
    edit: bool,
    directory: PathBuf,
    identities: Vec<Identity>,
    files: files::Access,
    #[serde(default)]
    execution: processes::Grant,
    #[serde(default)]
    git: integration::Grant,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    List { offset: Option<usize> },
    Create { project: usize, provider: String, workspace: Option<Uuid> },
    Entries { workspace: Uuid, path: String },
    OpenFile { workspace: Uuid, path: String },
    RefreshFile { workspace: Uuid, path: String, revision: String },
    Inspect { workspace: Uuid, path: String, revision: String, tool: language::Tool },
    Save { workspace: Uuid, path: String, revision: String, text: String },
    NewFile { workspace: Uuid, path: String },
    MoveFile { workspace: Uuid, path: String, revision: String, destination: String },
    RemoveFile { workspace: Uuid, path: String, revision: String },
    Changes { workspace: Uuid },
    Diff { workspace: Uuid, path: String },
    Review { workspace: Uuid },
    Integrate { workspace: Uuid, revision: String, action: integration::Action },
    Runs { workspace: Uuid },
    Launch { workspace: Uuid, task: Option<String>, revision: Option<String> },
    Control { workspace: Uuid, run: Uuid, action: processes::Action },
    Search { workspace: Uuid, query: String, content: bool },
    Read { chat: String, before: Option<usize> },
    Live { chat: String, turn: String, offset: usize },
    Send { chat: String, text: String, turn: Uuid, mode: Option<String>, model: Option<String>, queue: Option<bool>, workspace: Option<Uuid> },
    Cancel { chat: String, turn: String },
    Permission { chat: String, turn: String, request: String, choice: String },
    Question { chat: String, turn: String, request: String, answers: Vec<Option<String>> },
}

struct Share {
    roots: Vec<PathBuf>,
    spaces: Mutex<Vec<Workspace>>,
    directory: PathBuf,
    files: files::Access,
    processes: processes::Pool,
    watches: files::Watches,
    git: integration::Grant,
    providers: Vec<String>,
    models: std::collections::BTreeMap<String, Vec<String>>,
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

// Only providers discovered on this host can supply model IDs. Never turn
// a list request into a provider launch or pass a client-supplied CLI flag.
fn cached_models(provider: &str) -> Vec<String> {
    if fake() && provider == "fake" { return vec!["fixture".into()]; }
    read_cli_models_cache(&cli_models_cache_path(provider)).unwrap_or_default()
        .into_iter().map(|model| model.id)
        .filter(|id| !id.starts_with('-') && id.len() <= 128 &&
            id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_./:@+".contains(&b)))
        .take(96).collect()
}

// Resolve skills from the actual host checkout. Project metadata never expands
// the remotely accessible roots, imports the Controller's library or starts MCPs.
fn project_skills(root: &Path) -> String {
    use crate::remote_computers::files::plain;
    use crate::skills::{SkillScope, list_root};
    let ade = root.join(".ce-ade");
    let folder = ade.join("skills");
    if !plain(&ade).is_ok_and(|m| m.is_dir()) || !plain(&folder).is_ok_and(|m| m.is_dir()) {
        return String::new();
    }
    let mut entries = Vec::new();
    list_root(&folder, "", SkillScope::Project, &mut entries);
    let mut catalog = String::new();
    for skill in entries.into_iter().filter(|s| s.enabled && s.error.is_none()).take(64) {
        let name = skill.name.split_whitespace().collect::<Vec<_>>().join(" ");
        let description = skill.description.split_whitespace().collect::<Vec<_>>().join(" ");
        if skill.folder.contains(['\n', '\r']) || name.contains("<!--") || description.contains("<!--") {
            continue;
        }
        let item = format!("### {}\n{}\nSKILL.md: .ce-ade/skills/{}/SKILL.md\n\n",
            clipped(&name, 128), clipped(&description, 500), skill.folder);
        if catalog.len() + item.len() > 16 * 1024 { break; }
        catalog.push_str(&item);
    }
    if catalog.is_empty() { catalog }
    else { format!("{}{catalog}{SKILL_GROUP_END}\n\n", SKILL_LEADS[2]) }
}

#[test]
fn host_skill_catalog_stays_in_the_selected_checkout_and_out_of_history() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (name, enabled) in [("enabled", true), ("disabled", false)] {
        let path = root.join(".ce-ade/skills").join(name);
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("SKILL.md"),
            format!("---\nname: {name}\nenabled: {enabled}\ndescription: Host guidance\n---\nPrivate body")).unwrap();
    }
    let catalog = project_skills(root);
    assert!(catalog.contains(".ce-ade/skills/enabled/SKILL.md"));
    assert!(!catalog.contains("disabled") && !catalog.contains("Private body"));
    assert!(project_skills(&root.join("different")).is_empty());
    let prompt = format!("{catalog}<!-- ce-ade-mode -->\nRead only.\n<!-- /ce-ade-mode -->\n\nHello");
    assert_eq!(display_user_text(root.to_str().unwrap(), &prompt), "Hello");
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
        let spaces = workspaces::load(&settings.directory, &roots, settings.identities, settings.edit)?;
        let models = providers.iter().map(|p| (p.clone(), cached_models(p))).collect();
        Ok(Self { roots, providers, models, edit: settings.edit, files: settings.files, git: settings.git,
            spaces: Mutex::new(spaces), directory: settings.directory,
            watches: files::Watches::default(),
            processes: processes::Pool::new(settings.execution) })
    }

    fn project(&self, cwd: &str) -> Option<usize> {
        let path = canonical(Path::new(cwd))?;
        let index = self.spaces.lock().ok()?.iter().position(|space| space.path == path)?;
        self.root(index).ok()?;
        Some(index)
    }

    fn root(&self, index: usize) -> Result<String, String> {
        let space = self.spaces.lock().map_err(|_| DENIED)?.get(index).cloned().ok_or(DENIED)?;
        space.validate(&self.roots)
    }

    fn chat(&self, id: &str, mut listing: Option<&mut HashMap<String, Option<usize>>>) -> Option<Chat> {
        if !valid_record_id(id) || !id.starts_with("chat-") { return None; }
        let path = chats::Owner::Daemon.dir().join(format!("{id}.json"));
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || path.with_extension("ce-ade-closed").exists() { return None; }
        let h = if listing.is_some() { cached_session_header(&path, Ok(meta)) } else { read_session_header(&path) }?;
        if h.closed || h.record_id != id || h.name == "ce-ade-git"
            || h.name.starts_with("ce-ade-swarm-") || h.name.starts_with("ce-ade-cheap-") { return None; }
        // Worktree membership requires Git. Validate once per directory in
        // this listing, and again on every subsequent operation.
        let project = match listing.as_mut() {
            Some(cache) => *cache.entry(h.cwd.clone()).or_insert_with(|| self.project(&h.cwd)),
            None => self.project(&h.cwd),
        }?;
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

    fn list(&self, state: &State, offset: usize, access: access::Access<'_>) -> Result<Value, String> {
        let dir = chats::Owner::Daemon.dir();
        let mut rows = Vec::new();
        if access.allows("agents") && dir.is_dir() {
            let mut directories = HashMap::new();
            for entry in fs::read_dir(dir).map_err(|_| "Cannot read the saved chats.")?.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|s| s == "json")
                    && let Some(id) = path.file_stem().and_then(|s| s.to_str())
                    && let Some(chat) = self.chat(id, Some(&mut directories)) {
                    rows.push(chat);
                }
            }
        }
        rows.sort_by(|a,b| b.updated.cmp(&a.updated).then(a.id.cmp(&b.id)));
        let state = state.lock().unwrap_or_else(|e| e.into_inner());
        let spaces = self.spaces.lock().map_err(|_| DENIED)?;
        let visible: Vec<_> = spaces.iter().enumerate().filter(|(_, s)| access.visible(s)).collect();
        let indices: HashMap<_, _> = visible.iter().enumerate().map(|(i, (index, _))| (*index, i)).collect();
        rows.retain(|row| indices.contains_key(&row.project));
        let count = rows.len();
        let chats: Vec<_> = rows.iter().skip(offset).take(100).map(|c| json!({
            "id":c.id, "title":c.title, "provider":c.provider, "project":indices[&c.project],
            "workspace":spaces[c.project].identity.id,
            "running":state.active.contains_key(&c.id),
            "waiting":state.active.get(&c.id).is_some_and(|t| !t.requests.is_empty()),
            "outcome":state.outcomes.get(&c.id).and_then(|v| v["status"].as_str()),
        })).collect();
        let workspaces: Vec<_> = visible.iter().map(|(index, space)| json!({
            "id":space.identity.id, "project":space.identity.project, "name":space.name,
            "git":space.git, "managed":space.managed,
            "main":indices.get(&space.main).unwrap_or(&indices[index]),
            "writable":access.files(self.files, space.managed) == files::Access::Write,
        })).collect();
        let agents = access.allows("agents");
        let tasks = &self.processes.grant;
        Ok(json!({"chats":chats, "count":count, "providers":if agents { &self.providers[..] } else { &[] },
            "edit":self.edit && agents, "agents":agents, "approve":access.allows("approve"),
            "modes":agents, "models":agents.then_some(&self.models), "refreshFile":true,
            "outline":true, "language":tasks.terminal && access.0.is_some() && access.allows("language"),
            "workspaces":workspaces, "files":access.files(self.files,true),
            "execution":{"terminal":tasks.terminal && access.run(false),
                "tasks":if access.run(true) { &tasks.tasks[..] } else { &[] }},
            "git":{"commit":self.git.commit && access.allows("commit"),
                "sync":self.git.sync && access.allows("sync"), "discard":self.git.discard && access.allows("discard"),
                "merge":self.git.merge && access.allows("merge"), "publish":self.git.publish && access.allows("publish")},
            "projects":visible.iter().map(|(_, s)| crate::files::display_path(&s.path)).collect::<Vec<_>>()}))
    }

    fn send(&self, client: &Client, chat: Chat, text: String, turn: Uuid, mode: Option<String>, model: Option<String>, queue: Option<&State>) -> Result<Value, String> {
        if !self.providers.contains(&chat.provider) { return Err("Install this provider on the server first.".into()); }
        if model.as_ref().is_some_and(|id| !self.models.get(&chat.provider).is_some_and(|ids| ids.contains(id))) {
            return Err("Choose a model available on this host.".into());
        }
        if text.trim().is_empty() || text.len() > 64 * 1024 { return Err("Enter a message up to 64 KiB.".into()); }
        let project = self.root(chat.project)?;
        let mode = mode.as_deref().unwrap_or("agent");
        let guidance = match mode {
            "agent" => "",
            "ask" => "Answer the question from this workspace. Read only.",
            "plan" => "Investigate read only. Return a Markdown implementation plan with a title and checklist. Ask clarifying questions when needed.",
            "build" if self.mode(chat.project) == "edit-project-ask" =>
                "Implement the plan reviewed in this conversation within the current workspace. Verify the result and report what remains.",
            "build" => return Err("Build requires a host workspace with agent edits enabled.".into()),
            _ => return Err("Unknown host agent mode.".into()),
        };
        // Validate a follow-up with the same permissions and options as a normal send.
        // The host prepares fresh context only when the preceding turn has finished.
        if let Some(state) = queue {
            let state = state.lock().map_err(|_| DENIED)?;
            let active = state.active.get(&chat.id).filter(|a| a.project == chat.project)
                .ok_or("The chat is idle. Send the message again.")?;
            if active.turn == turn.to_string() { return Err("This message was already sent.".into()); }
            let audience = self.spaces.lock().map_err(|_| DENIED)?[chat.project].identity.clone();
            return Ok(json!({"audience":audience, "turn":turn}));
        }
        let summary = clip_summary(&text);
        let mut req = PromptRequest {
            project, agent: chat.provider, session: chat.name, record_id: Some(chat.id.clone()),
            turn_id: turn.to_string(), prompt: text, model,
            work_mode: Some(if mode == "build" { "agent" } else { mode }.into()),
            permission_mode: self.mode(chat.project).into(),
            always_ask: vec!["edit".into(), "write".into()],
            ..Default::default()
        };
        protection::prepare(&mut req)?;
        req.resolve_checkout().map_err(|_| DENIED)?;
        if self.project(req.cwd()) != Some(chat.project) { return Err(DENIED.into()); }
        let root = Path::new(&req.project);
        if !guidance.is_empty() {
            req.prompt = format!("<!-- ce-ade-mode -->\n{guidance}\n<!-- /ce-ade-mode -->\n\n{}", req.prompt);
        }
        let prompt = project_skills(root) + &req.prompt;
        let (guided, _) = crate::agent_rules::prepend(root, &prompt, &[]);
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

    fn request(&self, mut request: Request, state: &State, client: &Client, device: &str, access: access::Access<'_>) -> Result<Value, String> {
        use Request::*;
        access.authorize(self, &mut request)?;
        let owned = |id: &str| self.chat(id, None).filter(|chat| {
            self.spaces.lock().is_ok_and(|s| s.get(chat.project).is_some_and(|space| access.visible(space)))
        }).ok_or_else(|| DENIED.to_owned());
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
            List { offset } => self.list(state, offset.unwrap_or_default(), access),
            Inspect { workspace, path, revision, tool } => {
                if tool != language::Tool::Outline &&
                    (!self.processes.grant.terminal || access.0.is_none() || !access.allows("language")) {
                    return Err("Language tools require separate host permission.".into());
                }
                language::inspect(&self.folder(workspace, false)?, &path, &revision, tool)
            }
            Review { workspace } => self.review(workspace, None, access),
            Integrate { workspace, revision, action } => {
                if state.lock().map_err(|_| DENIED)?.active.values().any(|a| self.spaces.lock().ok()
                    .is_some_and(|spaces| spaces[a.project].identity.id == workspace)) {
                    return Err("Wait for the agent to finish before changing Git state.".into());
                }
                self.review(workspace, Some((revision, action)), access)
            }
            Runs { workspace } => self.processes.list(self, workspace, device, access),
            Launch { workspace, task, revision } => self.processes.launch(self, workspace, device, task, revision),
            Control { workspace, run, action } => self.processes.control(self, workspace, device, run, action, access),
            Create { project, provider, workspace } => {
                if !self.providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                let project = self.chat_workspace(project, workspace)?;
                let root = self.root(project)?;
                let name = format!("remote-{}", Uuid::new_v4());
                let chat = chats::create(chats::Owner::Daemon, &chats::Owner::Daemon.dir(), &root, &provider, &name)?;
                crate::project_identity::remember_chat(&root, &chat.record_id)?;
                let audience = self.spaces.lock().map_err(|_| DENIED)?[project].identity.clone();
                output(json!({"changed":chat.record_id,"audience":audience,"list":true,"history":true}));
                Ok(json!({"chat":chat.record_id}))
            }
            Entries { workspace, ref path } | OpenFile { workspace, ref path }
            | RefreshFile { workspace, ref path, .. } => {
                let root = self.folder(workspace, false)?;
                let audience = self.spaces.lock().map_err(|_| DENIED)?.iter()
                    .find(|s| s.identity.id == workspace).ok_or(DENIED)?.identity.clone();
                self.watches.observe(audience, &root, path);
                if matches!(request, Entries { .. }) { return files::entries(&root, path); }
                let file = files::open(&root, path)?;
                if let RefreshFile { revision, .. } = request && file["revision"] == revision {
                    return Ok(Value::Null);
                }
                Ok(file)
            }
            Save { workspace, path, revision, text } => files::save(&self.folder(workspace, true)?, &path, &revision, &text),
            NewFile { workspace, path } => files::create(&self.folder(workspace, true)?, &path),
            MoveFile { workspace, path, revision, destination } => files::rename(&self.folder(workspace, true)?, &path, &revision, &destination),
            RemoveFile { workspace, path, revision } => files::remove(&self.folder(workspace, true)?, &path, &revision),
            Changes { workspace } => files::changes(&self.folder(workspace, false)?),
            Diff { workspace, path } => files::diff(&self.folder(workspace, false)?, &path),
            Search { workspace, query, content } => files::search(&self.folder(workspace, false)?, &query, content),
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
                    "workspace":self.spaces.lock().map_err(|_| DENIED)?[row.project].identity.id,
                    "outcome":state.outcomes.get(&chat)}))
            }
            Live { chat, turn, offset } => {
                let row = owned(&chat)?;
                let state = state.lock().unwrap_or_else(|e| e.into_inner());
                let Some(a) = state.active.get(&chat).filter(|a| a.turn == turn && a.project == row.project)
                    else { return Ok(Value::Null) };
                let text = a.text.get(offset..).ok_or(STALE)?;
                let text = &text[..text.floor_char_boundary(48_000)];
                let requests: Vec<_> = a.requests.iter().map(|r| {
                    if r["kind"] == "permission" && !access.allows("approve") {
                        json!({"kind":"permission", "canAllow":false, "id":"","title":"Approval required","preview":""})
                    } else { r.clone() }
                }).collect();
                Ok(json!({"turn":turn, "prompt":if offset == 0 { a.prompt.as_str() } else { "" }, "requests":requests, "tool":a.tool,
                    "text":text, "offset":offset+text.len(), "more":offset+text.len()<a.text.len()}))
            }
            Send { chat, text, turn, mode, model, queue, workspace } => {
                let row = owned(&chat)?;
                if let Some(id) = workspace && self.spaces.lock().map_err(|_| DENIED)?[row.project].identity.id != id {
                    return Err(DENIED.into());
                }
                self.send(client, row, text, turn, mode, model, queue.unwrap_or(false).then_some(state))
            }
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
    read_only: bool,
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
    let source;
    if kind == "started" {
        state.active.remove(chat);
        state.outcomes.remove(chat);
        let project = share.project(data["cwd"].as_str()?)?;
        source = project;
        let request = &data["rules"]["request"];
        if request["additionalProjects"].as_array().is_some_and(|projects| projects.iter()
            .any(|p| p["path"].as_str().and_then(|path| share.project(path)) != Some(project))) { return None; }
        if share.project(request["project"].as_str()?)? != project || share.chat(chat, None)?.project != project {
            return None;
        }
        state.active.insert(chat.to_owned(), Active {
            read_only: matches!(request["workMode"].as_str(), Some("plan" | "ask")),
            project, turn: turn.to_owned(),
            prompt: clipped(&display_user_text(data["cwd"].as_str()?, request["prompt"].as_str().unwrap_or_default()), 64_000),
            ..Default::default()
        });
    } else {
        let a = state.active.get_mut(chat).filter(|a| a.turn == turn)?;
        source = a.project;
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
                    permission_mode: if a.read_only { "read-project-strict" } else { share.mode(a.project) }.into(),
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
    let audience = share.spaces.lock().ok()?.get(source)?.identity.clone();
    let notice = match kind {
        "permission" => Some("approval"),
        "question" => Some("question"),
        "finished" => Some(match data["status"].as_str() {
            Some("done") => "done",
            Some("cancelled") => "cancelled",
            _ => "failed",
        }),
        _ => None,
    };
    output(json!({"changed":chat, "audience":audience, "notice":notice,
        "list":kind != "update", "history":matches!(kind, "started" | "finished")}));
    Some(())
}

pub(crate) fn serve() -> Result<(), String> {
    let mut input = std::io::stdin().lock();
    let read = |r: &mut std::io::StdinLock<'_>| daemon::read_frame(r, 512 * 1024).map_err(|_| "Invalid host input.");
    let settings = serde_json::from_value(read(&mut input)?.ok_or("Missing host settings.")?)
        .map_err(|_| "Invalid host settings. Check that the CLI and --exe support the same workspace capabilities.")?;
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
    output(json!({"ready":true, "protocol":1, "deviceAccess":true, "queue":true, "projects":share.roots, "edit":share.edit, "files":share.files,
        "execution":share.processes.grant, "git":share.git, "home":remote::home()}));
    // Keep slow reads off the mutation and approval path. Bound concurrent
    // work and reject excess load instead of queuing requests after revocation.
    let client = Arc::new(client);
    let workers = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let language_busy = Arc::new(std::sync::atomic::AtomicBool::new(false));
    while let Some(mut frame) = read(&mut input)? {
        let Some(id) = frame["id"].as_u64() else { continue; };
        let policy = serde_json::from_value::<Option<access::Policy>>(frame["policy"].take());
        let workspace = frame["request"]["workspace"].as_str().and_then(|id| Uuid::parse_str(id).ok());
        let files = matches!(frame["request"]["op"].as_str(), Some("save" | "newFile" | "moveFile" | "removeFile" | "integrate"));
        let language = frame["request"]["op"] == "inspect";
        if language || matches!(frame["request"]["op"].as_str(), Some("search" | "changes" | "diff" | "review")) {
            use std::sync::atomic::Ordering::SeqCst;
            if workers.load(SeqCst) >= 3 || (language && language_busy.swap(true, SeqCst)) {
                reply(id, Err("The host is busy. Try again.".into()));
                continue;
            }
            let (share, state, client, workers, busy) =
                (share.clone(), state.clone(), client.clone(), workers.clone(), language_busy.clone());
            workers.fetch_add(1, SeqCst);
            std::thread::spawn(move || {
                let result = serde_json::from_value(frame["request"].take())
                    .map_err(|_| "Invalid workspace read.".to_owned())
                    .and_then(|req| {
                        let policy = policy.map_err(|_| "Invalid device access settings.")?;
                        share.request(req, &state, &client, frame["device"].as_str().unwrap_or_default(), access::Access(policy.as_ref()))
                    });
                if language { busy.store(false, SeqCst); }
                workers.fetch_sub(1, SeqCst);
                reply(id, result);
            });
            continue;
        }
        let result = serde_json::from_value(frame["request"].take())
            .map_err(|_| "Invalid remote chat request.".to_string())
            .and_then(|request| {
                let policy = policy.map_err(|_| "Invalid device access settings.")?;
                share.request(request, &state, &client, frame["device"].as_str().unwrap_or_default(), access::Access(policy.as_ref()))
            });
        if files && result.is_ok() && let Some(id) = workspace
            && let Ok(spaces) = share.spaces.lock() && let Some(space) = spaces.iter().find(|s| s.identity.id == id) {
            output(json!({"changed":id,"audience":space.identity,"files":true,"list":space.retired}));
        }
        reply(id, result);
    }
    crate::lsp::stop_all();
    Ok(())
}

fn reply(id: u64, result: Result<Value, String>) {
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
