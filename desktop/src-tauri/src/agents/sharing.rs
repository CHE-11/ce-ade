//! What a paired device can see and do in the projects that this computer shares.
//! Every operation names a workspace by its ID and a file by its path inside that workspace.
use super::*;
use crate::connect::Access;
use crate::daemon::client::Client;
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

mod files;
mod language;
mod integration;
mod processes;
mod transfer;
mod workspaces;
use workspaces::{Identity, Workspace};

const WAIT: Duration = Duration::from_secs(12);
const DENIED: &str = "That chat is unavailable in the shared projects.";
const STALE: &str = "That turn is no longer active. Refresh the chat.";

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    List { offset: Option<usize> },
    Attention,
    Worktrees {},
    Models { provider: String },
    PickerQuota { provider: String },
    Create { project: usize, provider: String, workspace: Option<Uuid>, source: Option<String> },
    Entries { workspace: Uuid, path: String },
    OpenFile { workspace: Uuid, path: String },
    RefreshFile { workspace: Uuid, path: String, revision: String },
    Inspect { workspace: Uuid, path: String, revision: String, tool: language::Tool },
    Save { workspace: Uuid, path: String, revision: String, text: String },
    NewFile { workspace: Uuid, path: String },
    MoveFile { workspace: Uuid, path: String, revision: String, destination: String },
    RemoveFile { workspace: Uuid, path: String, revision: String },
    NewFolder { workspace: Uuid, path: String },
    MovePath { workspace: Uuid, path: String, destination: String, replace: bool },
    RemovePath { workspace: Uuid, path: String },
    Stat { workspace: Uuid, path: String },
    FileIndex { workspace: Uuid },
    Download { workspace: Uuid, path: String, offset: u64 },
    /// Without data it gives up on the upload.
    Upload { upload: Uuid, offset: u64, data: Option<String> },
    Place { workspace: Uuid, upload: Uuid, path: String, size: u64, sha256: String, replace: bool },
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
    Send { chat: String, text: String, turn: Uuid, mode: Option<String>, model: Option<String>, thinking: Option<String>, queue: Option<bool>, workspace: Option<Uuid>, images: Option<Vec<Uuid>>, fast: Option<bool> },
    Cancel { chat: String, turn: String },
    Archive { chat: String },
    Permission { chat: String, turn: String, request: String, choice: String },
    Question { chat: String, turn: String, request: String, answers: Vec<Option<String>> },
}

impl Request {
    /// The one place that decides what a device needs. A managed workspace is a worktree that
    /// ce-ade made for an agent. The others are the user's own folders.
    fn needs(&self, managed: impl Fn(&Uuid) -> bool) -> Access {
        use Request::*;
        match self {
            Save { workspace, .. } | NewFile { workspace, .. } | MoveFile { workspace, .. } | RemoveFile { workspace, .. }
            | NewFolder { workspace, .. } | MovePath { workspace, .. } | RemovePath { workspace, .. } | Place { workspace, .. } =>
                if managed(workspace) { Access::Edit } else { Access::Full },
            Integrate { action: integration::Action::Merge | integration::Action::Publish, .. } => Access::Full,
            Integrate { .. } => Access::Edit,
            Inspect { tool: language::Tool::Outline, .. } => Access::Chat,
            // These run programs that the project chooses.
            Inspect { .. } | Runs { .. } | Launch { .. } | Control { .. } => Access::Full,
            // Uploads stay outside the projects until `Place` or `Send` uses them.
            Upload { .. } | PickerQuota { .. } => Access::Chat,
            Send { images: Some(_), .. } => Access::Chat,
            Attention | List { .. } | Models { .. } | Create { .. } | Archive { .. } | Read { .. } | Live { .. } | Send { .. } | Cancel { .. } | Permission { .. } | Question { .. } => Access::Phone,
            Worktrees {} | Entries { .. } | OpenFile { .. } | RefreshFile { .. } | Changes { .. } | Diff { .. } | Review { .. } | Search { .. }
            | Stat { .. } | FileIndex { .. } | Download { .. } => Access::Chat,
        }
    }
}

/// Whether a file with this name may move between computers. The path uses forward slashes.
pub(crate) fn travels(path: &str) -> bool {
    files::safe_name(path)
}

type Changed = Arc<dyn Fn(Value) + Send + Sync>;

/// The providers on this computer and their models, as last looked up.
#[derive(Clone)]
struct Installed {
    at: Instant,
    providers: Vec<String>,
    models: std::collections::BTreeMap<String, Vec<String>>,
    defaults: std::collections::BTreeMap<String, String>,
    names: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>,
    efforts: std::collections::BTreeMap<String, std::collections::BTreeMap<String, Vec<String>>>,
    fast: std::collections::BTreeMap<String, Vec<String>>,
}

impl Installed {
    fn find() -> Self {
        let providers: Vec<String> = if fake() { vec!["fake".into()] } else {
            host::AGENTS.iter().filter(|provider| remote::driver_cli_found(provider)).map(|name| name.to_string()).collect()
        };
        let mut found = Self {
            at: Instant::now(), providers: Vec::new(), models: Default::default(), defaults: Default::default(),
            names: Default::default(), efforts: Default::default(), fast: Default::default(),
        };
        for provider in providers {
            found.set_models(&provider, remote::cached_models(&provider).unwrap_or_default());
            found.providers.push(provider);
        }
        found
    }

    // Cached lists and live responses must allow exactly the same IDs. Never
    // pass a client-supplied CLI flag or advertise an unknown thinking level.
    fn set_models(&mut self, provider: &str, rows: Vec<remote::Model>) -> bool {
        let (mut ids, mut fast) = (Vec::new(), Vec::new());
        let mut efforts = std::collections::BTreeMap::new();
        let mut names = std::collections::BTreeMap::new();
        self.defaults.remove(provider);
        for row in rows {
            let id = row.id.trim();
            if id.is_empty() || id.starts_with('-') || id.len() > 128 ||
                !id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_./:@+".contains(&b)) ||
                efforts.contains_key(id) {
                continue;
            }
            if row.current {
                self.defaults.insert(provider.into(), id.into());
            }
            let name = row.name.trim();
            if !name.is_empty() && name != id && name.len() <= 160 {
                names.insert(id.to_owned(), name.to_owned());
            }
            efforts.insert(id.to_owned(), advertised_efforts(&row.efforts).unwrap_or_default());
            // Only Codex lets one message choose its speed. A window offers it there too.
            if row.fast && provider == "codex" { fast.push(id.to_owned()); }
            ids.push(id.to_owned());
            if ids.len() == 96 { break; }
        }
        let available = !ids.is_empty();
        self.models.insert(provider.into(), ids);
        self.efforts.insert(provider.into(), efforts);
        self.names.insert(provider.into(), names);
        self.fast.insert(provider.into(), fast);
        available
    }
}

struct Share {
    spaces: Mutex<Vec<Workspace>>,
    directory: PathBuf,
    processes: processes::Pool,
    watches: files::Watches,
    installed: Mutex<Arc<Installed>>,
    changed: Changed,
}

fn canonical(path: &Path) -> Option<PathBuf> {
    (path.is_absolute() && path.is_dir()).then(|| path.canonicalize().ok()).flatten()
}

/// What a turn waits for, as a device with this access sees it. `choices` holds every answer that it may give.
fn answerable(requests: &[Value], access: Access) -> Vec<Value> {
    requests.iter().cloned().map(|mut request| {
        if request["kind"] != "permission" { return request; }
        let mut take = |key: &str| request.as_object_mut().and_then(|request| request.remove(key));
        let (window, full) = (take("window") == Some(json!(true)), take("fullCanAllow"));
        if let Some(full) = full && access >= Access::Full {
            request["canAllow"] = full;
        }
        if window {
            // This computer's user started the turn with their own rights, and its rules already
            // refused what nobody may allow. The rest waits for that user, who may hold the phone.
            request["canAllow"] = json!(true);
            request["choices"] = json!(["once", "deny", "allowTurn", "alwaysProject", "never"]);
        } else {
            request["choices"] = if request["canAllow"] == true { json!(["once", "deny"]) } else { json!(["deny"]) };
        }
        request
    }).collect()
}

fn clipped(text: &str, limit: usize) -> String {
    if text.len() <= limit { return text.to_owned(); }
    format!("{}…", &text[..text.floor_char_boundary(limit)])
}

/// Keep the companion's text rows, but give desktop Controllers the public
/// boundaries of a saved turn. Never send thoughts, tool payloads or rule bodies.
fn shared_history_row(message: &Value, index: usize, rich: bool) -> Option<Value> {
    if let Some(user) = message.get("User").or_else(|| message.get("user")) {
        let (text, rules, skills) = display_user_message(&joined_text(user.get("content")));
        if text.is_empty() { return None; }
        let mut row = json!({"user": true, "text": clipped(&text, 64_000)});
        if rich {
            row["index"] = json!(index);
            row["ruleCount"] = json!(rules.len());
            row["skillCount"] = json!(skills.map(|names| names.len()));
        }
        return Some(row);
    }
    let agent = message.get("Agent").or_else(|| message.get("agent"))?;
    let text = joined_text(agent.get("content"));
    if !rich {
        return (!text.is_empty()).then(|| json!({"user": false, "text": clipped(&text, 64_000)}));
    }
    let content = agent["content"].as_array()?;
    let mut parts = Vec::new();
    let mut remaining = 64_000usize;
    // Take the tail first so a long run keeps its final reply within the page budget.
    for part in content.iter().rev().take(160) {
        if let Some(value) = part.get("Text").or_else(|| part.get("text")) {
            let text = part_text(value);
            if text.trim().is_empty() { continue; }
            if remaining == 0 { break; }
            let text = clipped(&text, remaining);
            remaining = remaining.saturating_sub(text.len());
            parts.push(json!({"kind": "message", "text": text}));
        } else if let Some(tool) = part.get("ToolUse").or_else(|| part.get("tool_use")) {
            let name = tool["name"].as_str().unwrap_or_default();
            let result = tool["id"].as_str().and_then(|id| agent["tool_results"].get(id));
            let failed = result.is_some_and(|r| r["is_error"] == true || r["isError"] == true);
            let status = if failed { "failed" } else if result.is_some() { "completed" } else { "interrupted" };
            parts.push(json!({"kind": "tool", "toolKind": tool_kind(name, &tool["input"]), "status": status}));
        } else if part.get("Thinking").or_else(|| part.get("thinking")).is_some() {
            parts.push(json!({"kind": "thought"}));
        }
    }
    parts.reverse();
    if parts.is_empty() { return None; }
    let mut row = json!({"user": false, "text": clipped(&text, 64_000), "index": index});
    if parts.len() != 1 || parts[0]["text"] != row["text"] {
        row["parts"] = json!(parts);
    }
    Some(row)
}

#[test]
fn shared_history_keeps_public_boundaries_without_private_details() {
    let agent = json!({"Agent": {"content": [
        {"Text": "Checking the workspace."},
        {"Thinking": {"text": "private thought"}},
        {"ToolUse": {"id": "action", "name": "Read private path", "input": {"path": "private"}}},
        {"Text": "All done."}
    ], "tool_results": {"action": {"is_error": false, "output": "private output"}}}});
    let rich = shared_history_row(&agent, 7, true).unwrap();
    assert_eq!(rich, json!({"user": false, "text": "Checking the workspace.\nAll done.", "index": 7, "parts": [
        {"kind": "message", "text": "Checking the workspace."},
        {"kind": "thought"},
        {"kind": "tool", "toolKind": "read", "status": "completed"},
        {"kind": "message", "text": "All done."}
    ]}));
    assert_eq!(shared_history_row(&agent, 7, false).unwrap(), json!({"user": false, "text": rich["text"]}));

    let prompt = "Follow these project rules from .ce-ade on every turn.\n\n--- rules/private.mdc ---\nprivate rule\n\n<!-- /ce-ade-rules -->\n\nFix this";
    let user = json!({"User": {"content": [{"Text": prompt}]}});
    assert_eq!(shared_history_row(&user, 6, true).unwrap(), json!({"user": true, "text": "Fix this", "index": 6, "ruleCount": 1, "skillCount": null}));
    assert_eq!(shared_history_row(&user, 6, false).unwrap(), json!({"user": true, "text": "Fix this"}));
}

fn fake() -> bool {
    cfg!(debug_assertions) && std::env::var_os("CE_ADE_REMOTE_TEST").is_some()
}

// Controller selections travel as an inline skill group. Keep the group out of
// previews and before mode guidance, alongside the Agent's own skill catalog.
pub(crate) fn controller_message(text: &str) -> (&str, &str) {
    if text.starts_with("The user invoked these skills for this message.")
        && text.contains(SKILL_GROUP_END)
        && let Some(message) = strip_one_skill_group(text)
        && !message.trim().is_empty()
    {
        return text.split_at(text.len() - message.len());
    }
    ("", text)
}

#[test]
fn controller_skills_stay_out_of_previews_and_history() {
    let group = "The user invoked these skills for this message. Follow the instructions below.\n\n### React\nFolder: Controller (text only)\nCheck hooks.\n\n<!-- end of skills -->\n\n";
    let draft = "Check @skill:react";
    let sent = format!("{group}{draft}");
    let (skills, message) = controller_message(&sent);
    assert_eq!((skills, message), (group, draft));
    assert_eq!(controller_message(draft), ("", draft));
    assert_eq!(controller_message(group), ("", group));
    let prompt = format!("{skills}<!-- ce-ade-mode -->\nRead only.\n<!-- /ce-ade-mode -->\n\n{message}");
    let (shown, _, names) = display_user_message(&prompt);
    assert_eq!(shown, draft);
    assert_eq!(names.unwrap(), ["React"]);
}

// Resolve skills from the actual host checkout. Project metadata never expands
// the remotely accessible roots, imports the Controller's library or starts MCPs.
fn project_skills(root: &Path) -> String {
    use files::plain;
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
    /// Shares exactly these projects. Whatever runs in the others stops.
    fn share(&self, projects: &[(Uuid, PathBuf)]) -> Result<(), String> {
        let mut spaces = self.spaces.lock().map_err(|_| DENIED)?;
        let mut gone = Vec::new();
        for space in spaces.iter_mut().filter(|space| !space.retired) {
            if !projects.iter().any(|(id, path)| *id == space.identity.project && (space.managed || *path == space.path)) {
                space.retired = true;
                gone.push(space.identity.id);
            }
        }
        for (id, path) in projects {
            if !spaces.iter().any(|space| !space.retired && space.identity.project == *id) {
                workspaces::load(&self.directory, &mut spaces, *id, path);
            }
        }
        drop(spaces);
        for id in gone {
            self.processes.stop(id);
            self.watches.forget(id);
        }
        Ok(())
    }

    fn installed(&self) -> Arc<Installed> {
        let mut installed = self.installed.lock().unwrap_or_else(|e| e.into_inner());
        if installed.at.elapsed() > Duration::from_secs(60) {
            *installed = Arc::new(Installed::find());
        }
        installed.clone()
    }

    fn project(&self, cwd: &str) -> Option<usize> {
        let path = canonical(Path::new(cwd))?;
        let index = self.spaces.lock().ok()?.iter().position(|space| !space.retired && space.path == path)?;
        self.root(index).ok()?;
        Some(index)
    }

    fn root(&self, index: usize) -> Result<String, String> {
        let (space, main) = {
            let spaces = self.spaces.lock().map_err(|_| DENIED)?;
            let space = spaces.get(index).cloned().ok_or(DENIED)?;
            let main = spaces.get(space.main).ok_or(DENIED)?.path.clone();
            (space, main)
        };
        space.validate(&main)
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

    fn list(&self, state: &State, offset: usize, access: Access) -> Result<Value, String> {
        let dir = chats::Owner::Daemon.dir();
        let mut rows = Vec::new();
        if dir.is_dir() {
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
        let visible: Vec<_> = spaces.iter().enumerate().filter(|(_, s)| !s.retired).collect();
        let indices: HashMap<_, _> = visible.iter().enumerate().map(|(i, (index, _))| (*index, i)).collect();
        rows.retain(|row| indices.contains_key(&row.project));
        let count = rows.len();
        let chats: Vec<_> = rows.iter().skip(offset).take(100).map(|c| {
            let active = state.active.get(&c.id);
            // A phone answers from its list, so what a chat waits for comes along.
            let requests = active.map(|turn| answerable(&turn.requests, access)).unwrap_or_default();
            json!({
                "id":c.id, "title":c.title, "provider":c.provider, "project":indices[&c.project],
                "workspace":spaces[c.project].identity.id, "updated":c.updated,
                "running":active.is_some(), "turn":active.map(|turn| &turn.turn),
                "waiting":!requests.is_empty(), "requests":requests,
                "outcome":state.outcomes.get(&c.id).and_then(|v| v["status"].as_str()),
            })
        }).collect();
        let workspaces: Vec<_> = visible.iter().map(|(index, space)| json!({
            "id":space.identity.id, "project":space.identity.project, "name":space.name,
            "git":space.git, "managed":space.managed,
            "branch":crate::git::worktrees::chat_checkout(&space.path).map(|checkout| checkout.branch),
            "main":indices.get(&space.main).unwrap_or(&indices[index]),
            "writable":access >= if space.managed { Access::Edit } else { Access::Full },
        })).collect();
        let files = access >= Access::Chat;
        let (edit, full) = (access >= Access::Edit, access >= Access::Full);
        let installed = self.installed();
        Ok(json!({"chats":chats, "count":count, "providers":installed.providers, "models":installed.models,
            "efforts":installed.efforts, "defaultModels":installed.defaults, "modelNames":installed.names, "fastModels":installed.fast,
            "continueChat":true, "refreshModels":true, "pickerQuota":access >= Access::Chat, "archive":true,
            "edit":true, "agents":true, "approve":true, "modes":true, "refreshFile":files, "outline":files, "explorer":files, "images":files, "language":full,
            "workspaces":workspaces, "files":if edit { "write" } else if files { "read" } else { "none" },
            "execution":{"terminal":full, "tasks":if full { &["*"][..] } else { &[] }},
            "git":{"commit":edit, "sync":edit, "discard":edit, "merge":full, "publish":full, "worktrees":files},
            "projects":visible.iter().map(|(_, s)| crate::files::display_path(&s.path)).collect::<Vec<_>>()}))
    }

    fn send(&self, client: &Client, chat: Chat, text: String, turn: Uuid, mode: Option<String>, model: Option<String>, thinking: Option<String>, fast: bool, queue: Option<&State>, images: &[Uuid], device: &str, access: Access) -> Result<Value, String> {
        let installed = self.installed();
        if !installed.providers.contains(&chat.provider) { return Err("Install this provider on the server first.".into()); }
        if model.as_ref().is_some_and(|id| !installed.models.get(&chat.provider).is_some_and(|ids| ids.contains(id))) {
            return Err("Choose a model available on this host.".into());
        }
        if let Some(level) = &thinking {
            let selected = model.as_ref().or_else(|| installed.defaults.get(&chat.provider));
            let levels = selected.and_then(|id| installed.efforts.get(&chat.provider)?.get(id));
            if normalize_effort(level) != Some(level.as_str()) || levels.is_some_and(|values| !values.contains(level)) {
                return Err("Choose a thinking level available for this model.".into());
            }
        }
        if fast && !model.as_ref().is_some_and(|id| installed.fast.get(&chat.provider).is_some_and(|ids| ids.contains(id))) {
            return Err("This model has no fast mode.".into());
        }
        if text.trim().is_empty() || text.len() > 64 * 1024 { return Err("Enter a message up to 64 KiB.".into()); }
        let project = self.root(chat.project)?;
        let mode = match mode.as_deref() {
            Some("plan") => "ask", // older controllers
            other => other.unwrap_or("agent"),
        };
        let guidance = match mode {
            "agent" => "",
            "ask" => "Answer the question from this workspace. Read only.",
            "build" if self.mode(chat.project, access) == "edit-project-ask" =>
                "Implement the plan reviewed in this conversation within the current workspace. Verify the result and report what remains.",
            "build" => return Err("Agents can only read this folder. Build needs a worktree or Full control.".into()),
            _ => return Err("Unknown host agent mode.".into()),
        };
        let images = transfer::images(&self.directory, device, images)?;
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
        let (skills, message) = controller_message(&text);
        let summary = clip_summary(message);
        let mut req = PromptRequest {
            project, agent: chat.provider, session: chat.name, record_id: Some(chat.id.clone()),
            turn_id: turn.to_string(), prompt: message.to_owned(), model, thinking, fast: Some(fast),
            work_mode: Some(if mode == "build" { "agent" } else { mode }.into()),
            permission_mode: self.mode(chat.project, access).into(),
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
        let prompt = project_skills(root) + skills + &req.prompt;
        let (guided, _) = crate::agent_rules::prepend(root, &prompt, &[]);
        let guided = crate::agent_ignore::wrap_prompt(root, &guided);
        req.prompt = wrap_project_policy(&req.permission_mode, req.cwd(), &guided, &[], &[]);
        let questions = crate::agent_questions::agent_server(&req.project, &req.session)?;
        let tools = mcp_document(&[questions])["mcpServers"].take().as_array().cloned().unwrap_or_default();
        let mut spec = remote::spec(None, &req, &chat.id, tools)?;
        spec.images.extend(images);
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

    fn managed(&self, workspace: &Uuid) -> bool {
        self.spaces.lock().is_ok_and(|spaces| spaces.iter().any(|space| space.identity.id == *workspace && space.managed && !space.retired))
    }

    fn request(&self, request: Request, state: &State, client: &Client, device: &str, access: Access) -> Result<Value, String> {
        use Request::*;
        if access < request.needs(|workspace| self.managed(workspace)) {
            return Err("This device's access does not include that. Change it on the computer that shares the project.".into());
        }
        let owned = |id: &str| self.chat(id, None).ok_or_else(|| DENIED.to_owned());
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
            Attention => {
                // Count requests across all pages without sending chat titles or prompts.
                // Recheck visibility since a workspace can disappear during a turn.
                let waiting: Vec<_> = state.lock().map_err(|_| DENIED)?.active.iter()
                    .filter(|(_, turn)| !turn.requests.is_empty())
                    .map(|(id, turn)| (id.clone(), turn.project, turn.requests.len()))
                    .collect();
                let count: usize = waiting.into_iter()
                    .filter(|(id, project, _)| self.chat(id, None).is_some_and(|row| row.project == *project))
                    .map(|(_, _, n)| n).sum();
                Ok(json!({"count":count}))
            }
            Inspect { workspace, path, revision, tool } => {
                language::inspect(&self.folder(workspace)?, &path, &revision, tool)
            }
            Worktrees {} => self.worktree_summaries(),
            Review { workspace } => self.review(workspace, None, access),
            Integrate { workspace, revision, action } => {
                if state.lock().map_err(|_| DENIED)?.active.values().any(|a| self.spaces.lock().ok()
                    .is_some_and(|spaces| spaces[a.project].identity.id == workspace)) {
                    return Err("Wait for the agent to finish before changing Git state.".into());
                }
                self.review(workspace, Some((revision, action)), access)
            }
            Runs { workspace } => self.processes.list(self, workspace, device),
            Launch { workspace, task, revision } => self.processes.launch(self, workspace, device, task, revision),
            Control { workspace, run, action } => self.processes.control(self, workspace, device, run, action),
            PickerQuota { provider } => {
                if !self.installed().providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                Ok(crate::provider_usage::probe(&provider).picker_quota())
            }
            Models { provider } => {
                // An explicit lookup should also pick up CLI installs and removals
                // since the last list, even inside the one-minute cache window.
                let found = Installed::find();
                {
                    let mut installed = self.installed.lock().map_err(|_| DENIED)?;
                    if installed.providers != found.providers {
                        *installed = Arc::new(found);
                    }
                    if !installed.providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                }
                let rows = remote::models_with_client(client, &provider)
                    .map_err(|_| "Could not refresh models. Check the provider sign-in on that computer.")?;
                // The cache write is best effort. Use the actual reply immediately,
                // without replacing a different provider's concurrent refresh.
                let mut installed = self.installed.lock().map_err(|_| DENIED)?;
                if !installed.providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                let refreshed = Arc::make_mut(&mut installed).set_models(&provider, rows);
                Ok(json!({"refreshed":refreshed}))
            }
            Create { project, provider, workspace, source } => {
                if !self.installed().providers.contains(&provider) { return Err("Choose an installed agent.".into()); }
                // A device counts only the workspaces that it can see.
                let project = self.spaces.lock().map_err(|_| DENIED)?.iter().enumerate().filter(|(_, space)| !space.retired)
                    .nth(project).ok_or(workspaces::UNAVAILABLE)?.0;
                // Carry only the visible conversation. Provider handles, tools and private
                // instructions belong to the original session and must never be replayed.
                let previous = if let Some(chat) = source {
                    if owned(&chat)?.project != project || workspace.is_none() { return Err(DENIED.into()); }
                    let page = self.request(Read { chat, before: None }, state, client, device, access)?;
                    if !page["turn"].is_null() { return Err("Wait for this turn to finish first.".into()); }
                    let messages: Vec<_> = page["history"].as_array().ok_or(DENIED)?.iter().map(|row| {
                        let role = if row["user"] == true { "User" } else { "Agent" };
                        json!({(role):{"id":Uuid::new_v4(), "content":[{"Text":row["text"]}]}})
                    }).collect();
                    Some(json!({"messages":messages}))
                } else { None };
                let project = self.chat_workspace(project, workspace)?;
                let root = self.root(project)?;
                let name = format!("remote-{}", Uuid::new_v4());
                let chat = if let Some(previous) = previous {
                    chats::adopt(&root, &provider, &name, &previous)?
                } else {
                    chats::create(chats::Owner::Daemon, &chats::Owner::Daemon.dir(), &root, &provider, &name)?
                };
                crate::project_identity::remember_chat(&root, &chat.record_id)?;
                let audience = self.spaces.lock().map_err(|_| DENIED)?[project].identity.clone();
                (self.changed)(json!({"changed":chat.record_id,"audience":audience,"list":true,"history":true}));
                Ok(json!({"chat":chat.record_id}))
            }
            Entries { workspace, ref path } | OpenFile { workspace, ref path }
            | RefreshFile { workspace, ref path, .. } => {
                let root = self.folder(workspace)?;
                let audience = self.spaces.lock().map_err(|_| DENIED)?.iter()
                    .find(|s| s.identity.id == workspace).ok_or(DENIED)?.identity.clone();
                self.watches.observe(audience, &root, path, self.changed.clone());
                if matches!(request, Entries { .. }) { return files::entries(&root, path); }
                let file = files::open(&root, path)?;
                if let RefreshFile { revision, .. } = request && file["revision"] == revision {
                    return Ok(Value::Null);
                }
                Ok(file)
            }
            Save { workspace, path, revision, text } => files::save(&self.folder(workspace)?, &path, &revision, &text),
            NewFile { workspace, path } => files::create(&self.folder(workspace)?, &path),
            MoveFile { workspace, path, revision, destination } => files::rename(&self.folder(workspace)?, &path, &revision, &destination),
            RemoveFile { workspace, path, revision } => files::remove(&self.folder(workspace)?, &path, &revision),
            NewFolder { workspace, path } => files::create_folder(&self.folder(workspace)?, &path),
            MovePath { workspace, path, destination, replace } => files::relocate(&self.folder(workspace)?, &path, &destination, replace),
            RemovePath { workspace, path } => files::discard(&self.folder(workspace)?, &path),
            Stat { workspace, path } => files::stat(&self.folder(workspace)?, &path),
            FileIndex { workspace } => files::index(&self.folder(workspace)?),
            Download { workspace, path, offset } => transfer::download(&self.folder(workspace)?, &path, offset),
            Upload { upload, offset, data: Some(data) } => transfer::stage(&self.directory, device, upload, offset, &data),
            Upload { upload, data: None, .. } => {
                transfer::discard(&self.directory, device, upload);
                Ok(json!({}))
            }
            Place { workspace, upload, path, size, sha256, replace } =>
                transfer::place(&self.directory, device, upload, &self.folder(workspace)?, &path, size, &sha256, replace),
            Changes { workspace } => files::changes(&self.folder(workspace)?),
            Diff { workspace, path } => files::diff(&self.folder(workspace)?, &path),
            Search { workspace, query, content } => files::search(&self.folder(workspace)?, &query, content),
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
                let rich = access >= Access::Chat;
                while start > 0 && history.len() < 80 && bytes < 90_000 {
                    start -= 1;
                    if let Some(entry) = shared_history_row(&messages[start], start, rich) {
                        bytes += if rich { entry.to_string().len() } else { entry["text"].as_str().unwrap_or_default().len() };
                        history.push(entry);
                    }
                }
                // Keep the oldest reply with its prompt even when the page fills between them.
                if rich && start > 0 && history.last().is_some_and(|row| row["user"] == false)
                    && let Some(prompt) = shared_history_row(&messages[start - 1], start - 1, true).filter(|row| row["user"] == true)
                {
                    history.push(prompt);
                    start -= 1;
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
                let mut reply = json!({"turn":turn, "prompt":if offset == 0 { a.prompt.as_str() } else { "" }, "requests":answerable(&a.requests, access), "tool":a.tool,
                    "text":text, "offset":offset+text.len(), "more":offset+text.len()<a.text.len()});
                if access >= Access::Chat && offset == 0 {
                    reply["ruleCount"] = json!(a.rule_count);
                    reply["skillCount"] = json!(a.skill_count);
                }
                Ok(reply)
            }
            Send { chat, text, turn, mode, model, thinking, queue, workspace, images, fast } => {
                let row = owned(&chat)?;
                if let Some(id) = workspace && self.spaces.lock().map_err(|_| DENIED)?[row.project].identity.id != id {
                    return Err(DENIED.into());
                }
                let (images, queue) = (images.unwrap_or_default(), queue.unwrap_or(false).then_some(state));
                let sent = self.send(client, row, text, turn, mode, model, thinking, fast.unwrap_or(false), queue, &images, device, access)?;
                if queue.is_none() {
                    images.into_iter().for_each(|image| transfer::discard(&self.directory, device, image));
                }
                Ok(sent)
            }
            Cancel { chat, turn } => {
                current(&chat, &turn, None)?;
                client.call(json!({"op":"cancel", "turn":turn}), WAIT)
            }
            Archive { chat } => {
                let row = owned(&chat)?;
                if state.lock().map_err(|_| DENIED)?.active.contains_key(&chat) {
                    return Err("Wait for the current turn to finish before archiving.".into());
                }
                client.call(json!({"op":"close", "chat":chat}), WAIT)?;
                let file = session_file(&row.provider, &chat)?;
                crate::fs_edit::atomic_write(&file.with_extension("ce-ade-closed"), b"true")
                    .map_err(|e| format!("Could not archive the chat: {e}"))?;
                state.lock().unwrap_or_else(|e| e.into_inner()).outcomes.remove(&chat);
                let audience = self.spaces.lock().map_err(|_| DENIED)?[row.project].identity.clone();
                (self.changed)(json!({"changed":chat, "audience":audience, "list":true, "history":false}));
                Ok(json!({"archived":true}))
            }
            Permission { chat, turn, request, choice } => {
                current(&chat, &turn, Some(&request))?;
                let choices = state.lock().unwrap_or_else(|e| e.into_inner()).active.get(&chat).filter(|a| a.turn == turn)
                    .and_then(|a| answerable(&a.requests, access).into_iter().find(|r| r["id"] == request))
                    .and_then(|mut r| r["choices"].take().as_array().cloned()).unwrap_or_default();
                if !choices.iter().any(|allowed| allowed == choice.as_str()) {
                    return Err(if choice == "once" { "Approve this operation on the server desktop." }
                        else { "This device cannot give that answer. Choose Allow once or Deny." }.into());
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
    /// Started in a window of this computer, not by a paired device.
    window: bool,
    turn: String,
    prompt: String,
    rule_count: usize,
    skill_count: Option<usize>,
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

// Build only the public view. Raw daemon events include private rules and provider metadata.
fn observe(share: &Share, state: &State, frame: Value) -> Option<Value> {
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
        // A window names the project of a worktree chat. A paired device names the worktree itself.
        let main = share.spaces.lock().ok()?.get(project)?.main;
        let belongs = |path: &str| share.project(path).is_some_and(|index| index == project || index == main);
        if request["additionalProjects"].as_array().is_some_and(|projects| projects.iter()
            .any(|p| !p["path"].as_str().is_some_and(belongs))) { return None; }
        if !belongs(request["project"].as_str()?) || share.chat(chat, None)?.project != project {
            return None;
        }
        let (prompt, rules, skills) = display_user_message(request["prompt"].as_str().unwrap_or_default());
        state.active.insert(chat.to_owned(), Active {
            read_only: matches!(request["workMode"].as_str(), Some("plan" | "ask")),
            window: data["rules"]["window"] == true,
            project, turn: turn.to_owned(),
            prompt: clipped(&prompt, 64_000), rule_count: rules.len(), skill_count: skills.map(|names| names.len()),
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
                // Another device can have started the turn with broader rights than this one has.
                let root = share.root(a.project).ok()?;
                let can_allow = |access| {
                    let limit = PromptRequest {
                        project: root.clone(),
                        permission_mode: if a.read_only { "read-project-strict" } else { share.mode(a.project, access) }.into(),
                        ..Default::default()
                    };
                    protection::block(&limit, Some(&data["call"])).is_none()
                };
                let (can_allow, full) = (can_allow(Access::Chat), can_allow(Access::Full));
                a.requests.push(json!({"kind":kind,"id":data["id"],"canAllow":can_allow,"fullCanAllow":full,"window":a.window,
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
    Some(json!({"changed":chat, "audience":audience, "notice":notice,
        "list":kind != "update", "history":matches!(kind, "started" | "finished")}))
}

/// The shared projects, with a connection to the daemon that runs their agents.
pub(crate) struct Hosting {
    share: Arc<Share>,
    turns: Mutex<State>,
    agents: PathBuf,
    client: Mutex<Option<Arc<Client>>>,
    /// The newest event that was reported. After a reconnect the earlier ones only rebuild the state.
    seen: Arc<AtomicU64>,
    inspecting: AtomicBool,
}

impl Hosting {
    /// `changed` runs on the thread that reads the daemon's events, so it must not wait for the daemon.
    pub fn new(agents: &Path, directory: &Path, changed: impl Fn(Value) + Send + Sync + 'static) -> Self {
        Self {
            share: Arc::new(Share {
                spaces: Mutex::default(), directory: directory.to_owned(), processes: processes::Pool::default(),
                watches: files::Watches::default(), installed: Mutex::new(Arc::new(Installed::find())), changed: Arc::new(changed),
            }),
            turns: Mutex::default(), agents: agents.to_owned(), client: Mutex::default(), seen: Arc::default(), inspecting: AtomicBool::new(false),
        }
    }

    pub fn share(&self, projects: &[(Uuid, PathBuf)]) -> Result<(), String> {
        self.share.share(projects)?;
        // Chats that already run in a new project become visible with a fresh look at the events.
        self.client.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.connect().map(drop)
    }

    /// The daemon hangs up on a reader that fell behind. Connecting again also keeps it running.
    pub fn connect(&self) -> Result<Arc<Client>, String> {
        let mut current = self.client.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(client) = current.as_ref().filter(|client| client.alive()) {
            return Ok(client.clone());
        }
        let turns = State::default();
        let (share, state, seen) = (self.share.clone(), turns.clone(), self.seen.clone());
        let client = Client::connect(&self.agents, move |event| {
            let Some(frame) = event else { return };
            let number = frame["seq"].as_u64().unwrap_or_default();
            if let Some(event) = observe(&share, &state, frame) && seen.fetch_max(number, Ordering::SeqCst) < number {
                (share.changed)(event);
            }
        })?;
        client.call(json!({"op":"subscribe"}), WAIT)?;
        // This answer comes after the replayed events, so the state is complete.
        client.call(json!({"op":"host"}), WAIT)?;
        *self.turns.lock().unwrap_or_else(|e| e.into_inner()) = turns;
        Ok(current.insert(Arc::new(client)).clone())
    }

    pub fn request(&self, request: Value, device: &str, access: Access) -> Result<Value, String> {
        let client = self.connect()?;
        let inspect = request["op"] == "inspect";
        let changed = matches!(request["op"].as_str(), Some("save" | "newFile" | "moveFile" | "removeFile"
            | "newFolder" | "movePath" | "removePath" | "place" | "integrate"))
            .then(|| request["workspace"].as_str().and_then(|id| Uuid::parse_str(id).ok())).flatten();
        let request = serde_json::from_value(request)
            .map_err(|_| "The other computer does not know this request. Update ce-ade on both.")?;
        // A language server can take all the memory there is. One at a time.
        if inspect && self.inspecting.swap(true, Ordering::SeqCst) {
            return Err("The host is busy. Try again.".into());
        }
        let turns = self.turns.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let result = self.share.request(request, &turns, &client, device, access);
        if inspect {
            self.inspecting.store(false, Ordering::SeqCst);
        }
        let result = result?;
        if let Some(id) = changed && let Ok(spaces) = self.share.spaces.lock()
            && let Some(space) = spaces.iter().rev().find(|space| space.identity.id == id) {
            let event = json!({"changed":id,"audience":space.identity,"files":true,"list":space.retired});
            drop(spaces);
            (self.share.changed)(event);
        }
        Ok(result)
    }
}
