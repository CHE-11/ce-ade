//! Local capabilities for the desktop exchange. Only the main window owns the relay.
//! The sender's identifiers are never used as filenames, source handles or daemon turn IDs.
pub(crate) mod files;
pub mod changes;
pub(crate) mod workspace;
use base64::{Engine, engine::general_purpose::STANDARD};
use files::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    config: Option<Configuration>,
    id: Uuid,
    linked: Option<Uuid>,
    model: Option<String>,
    #[serde(default)]
    workflow: Option<workflow::Request>,
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Configuration {
    provider: String,
    model: String,
    thinking: Option<String>,
    fast: bool,
    work_mode: String,
    permission_mode: String,
    capability_revision: u64,
    copy: bool,
}

impl Configuration {
    fn validate(&self, provider:&str, permission:&str) -> Outcome<()> {
        if self.provider != provider || self.permission_mode != permission || self.capability_revision == 0
            || !matches!(self.work_mode.as_str(), "simple"|"agent"|"ask"|"plan")
            || (matches!(self.work_mode.as_str(),"ask"|"plan") && permission!="read-project-strict")
            || self.model.len()>100 || self.model.starts_with('-') || self.model.chars().any(char::is_control)
            || self.thinking.as_deref().is_some_and(|v| !matches!(v,"none"|"minimal"|"low"|"medium"|"high"|"xhigh"|"max"))
        { return Err("Unsupported remote configuration or access mode.".into()); }
        Ok(())
    }
}

#[tauri::command]
pub async fn computer_decide(window:tauri::Webview, workspace:Uuid, turn:Uuid, request:String,
    choice:String, answers:Option<Vec<Option<String>>>) -> Outcome<()> {
    main_window(&window)?;
    crate::blocking(move || crate::agents::remote::computer_decide(workspace, &turn.to_string(), &request, &choice, answers)).await
}

static BUSY: LazyLock<Mutex<std::collections::HashSet<PathBuf>>> = LazyLock::new(Default::default);
struct Lease(PathBuf);
impl Lease {
    fn acquire(path: &std::path::Path) -> Outcome<Self> {
        if !BUSY
            .lock()
            .map_err(|_| "Workspace unavailable")?
            .insert(path.to_owned())
        {
            return Err("A job is already running in this workspace.".into());
        }
        Ok(Self(path.to_owned()))
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut busy) = BUSY.lock() {
            busy.remove(&self.0);
        }
    }
}

pub(crate) mod workflow;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use uuid::Uuid;

type Outcome<T> = Result<T, String>;
#[derive(Serialize)]
pub struct Prepared {
    token: String,
    files: Vec<Entry>,
}
struct Incoming {
    dir: PathBuf,
    files: Vec<Entry>,
    next: usize,
    reused: std::collections::HashSet<usize>,
    offset: u64,
    output: Option<File>,
    complete: bool,
}
struct Operation {
    stopped: AtomicBool,
    body: Mutex<Body>,
}
enum Body {
    Sending(Vec<Source>),
    Receiving(Incoming),
    Running,
}
static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Operation>>>> = LazyLock::new(Default::default);
fn main_window(window: &tauri::Webview) -> Outcome<()> {
    if window.label() != "main" {
        return Err("Use Connect in the main window.".into());
    }
    Ok(())
}
fn register(body: Body) -> Outcome<String> {
    let token = Uuid::new_v4().to_string();
    let mut active = ACTIVE
        .lock()
        .map_err(|_| "Computer exchange unavailable.")?;
    if active.len() >= 64 {
        return Err("Too many active transfers.".into());
    }
    active.insert(
        token.clone(),
        Arc::new(Operation {
            stopped: AtomicBool::new(false),
            body: Mutex::new(body),
        }),
    );
    Ok(token)
}
fn find(token: &str) -> Outcome<Arc<Operation>> {
    ACTIVE
        .lock()
        .map_err(|_| "Exchange unavailable.")?
        .get(token)
        .cloned()
        .ok_or_else(|| "Transfer expired.".into())
}
impl Operation {
    fn check(&self) -> Outcome<()> {
        if self.stopped.load(Ordering::Acquire) {
            return Err("Operation cancelled.".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn computer_prepare(
    window: tauri::Webview,
    project: Option<PathBuf>,
    selections: Vec<PathBuf>,
) -> Outcome<Prepared> {
    main_window(&window)?;
    crate::blocking(move || {
        let sources = collect(project.as_deref(), &selections)?;
        let files = manifest(&sources);
        if files.is_empty() {
            return Err("No eligible files. Check your selection and ignore rules.".into());
        }
        Ok(Prepared {
            token: register(Body::Sending(sources))?,
            files,
        })
    })
    .await
}

#[tauri::command]
pub async fn computer_read(
    window: tauri::Webview,
    token: String,
    index: usize,
    offset: u64,
) -> Outcome<String> {
    main_window(&window)?;
    crate::blocking(move || {
        let op = find(&token)?;
        let body = op.body.lock().map_err(|_| "Transfer unavailable.")?;
        let Body::Sending(files) = &*body else {
            return Err("Invalid selection.".into());
        };
        let src = files
            .get(index)
            .filter(|s| offset < s.file.size)
            .ok_or("Invalid offset.")?;
        op.check()?;
        let mut input = src.open()?;
        input
            .seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut bytes = vec![0; CHUNK.min((src.file.size - offset) as usize)];
        input.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        src.check_chunk(offset, &bytes)?;
        op.check()?;
        Ok(STANDARD.encode(bytes))
    })
    .await
}

impl Incoming {
    fn start(
        inbox: PathBuf,
        peer: Uuid,
        files: Vec<Entry>,
        limit: u64,
        count: usize,
    ) -> Outcome<Self> {
        let size = if files.is_empty() {
            0
        } else {
            validate(&files, limit, count)?
        };
        let root = folder(&inbox)?;
        space(&root, size)?;
        let peer_dir = child(&root, &peer.to_string())?;
        let dir = peer_dir.join(Uuid::new_v4().to_string());
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        fs::create_dir(dir.join(".partial")).map_err(|e| e.to_string())?;
        Ok(Self {
            dir,
            files,
            next: 0,
            reused: Default::default(),
            offset: 0,
            output: None,
            complete: false,
        })
    }
    fn skip_reused(&mut self) {
        while self.reused.contains(&self.next) {
            self.next += 1;
        }
    }
    fn reuse(&mut self, root: PathBuf, op: &Operation) -> Outcome<Vec<usize>> {
        if self.complete || self.next != 0 || self.output.is_some() || !self.reused.is_empty() {
            return Err("Transfer already started.".into());
        }
        // Only a previous, completed transfer under the same paired inbox.
        if root.file_name().and_then(|v| v.to_str()) != Some("Received")
            || root.parent().and_then(|v| v.parent()) != self.dir.parent()
            || folder(&root).ok().as_ref() != Some(&root)
        {
            return Ok(Vec::new());
        }
        let mut indices = Vec::new();
        for (index, file) in self.files.iter().enumerate() {
            op.check()?;
            if verify(&root, file).is_err() { continue; }
            Source {
                path: root.join(&file.path), root: root.clone(), chunks: Vec::new(), file: file.clone()
            }.copy(&self.dir.join(".partial"))?;
            self.reused.insert(index);
            indices.push(index);
        }
        self.skip_reused();
        Ok(indices)
    }
    fn write(&mut self, index: usize, offset: u64, bytes: &[u8]) -> Outcome<()> {
        let f = self.files.get(index).ok_or("Invalid file.")?;
        if self.complete
            || self.next != index
            || self.offset != offset
            || bytes.len() != CHUNK.min((f.size - self.offset) as usize)
        {
            return Err("Unexpected file chunk.".into());
        }
        let partial = self.dir.join(".partial");
        if self.output.is_none() {
            self.output = Some(create(&partial, &f.path)?)
        }
        self.output
            .as_mut()
            .unwrap()
            .write_all(bytes)
            .map_err(|e| e.to_string())?;
        self.offset += bytes.len() as u64;
        if self.offset == f.size {
            drop(self.output.take());
            verify(&partial, f)?;
            self.offset = 0;
            self.next += 1;
            self.skip_reused();
        }
        Ok(())
    }
    fn finish(&mut self, op: &Operation) -> Outcome<PathBuf> {
        if self.complete || self.next != self.files.len() || folder(&self.dir)? != self.dir {
            return Err("Incomplete transfer.".into());
        }
        let received = self.dir.join("Received");
        if received.try_exists().map_err(|e| e.to_string())? {
            return Err("Destination already exists.".into());
        }
        let partial = self.dir.join(".partial");
        if folder(&partial)? != partial {
            return Err("Invalid staging folder.".into());
        }
        for file in &self.files {
            op.check()?;
            verify(&partial, file)?;
        }
        op.check()?;
        fs::rename(partial, &received).map_err(|e| e.to_string())?;
        self.complete = true;
        Ok(received)
    }
}
impl Drop for Incoming {
    fn drop(&mut self) {
        if !self.complete {
            drop(self.output.take());
            let path = self.dir.join(".partial");
            if folder(&path).is_ok_and(|p| p == path) {
                let _ = fs::remove_dir_all(path);
            }
            let _ = fs::remove_dir(&self.dir);
        }
    }
}

#[tauri::command]
pub async fn computer_receive(
    window: tauri::Webview,
    inbox: PathBuf,
    peer: Uuid,
    files: Vec<Entry>,
    limit: u64,
    count: usize,
) -> Outcome<String> {
    main_window(&window)?;
    crate::blocking(move || {
        register(Body::Receiving(Incoming::start(
            inbox, peer, files, limit, count,
        )?))
    })
    .await
}

#[tauri::command]
pub async fn computer_reuse(window: tauri::Webview, token: String, source: PathBuf) -> Outcome<Vec<usize>> {
    main_window(&window)?;
    crate::blocking(move || {
        let op = find(&token)?;
        let mut body = op.body.lock().map_err(|_| "Transfer unavailable.")?;
        let Body::Receiving(input) = &mut *body else { return Err("Invalid transfer.".into()) };
        input.reuse(source, &op)
    }).await
}

#[tauri::command]
pub async fn computer_write(
    window: tauri::Webview,
    token: String,
    index: usize,
    offset: u64,
    data: String,
) -> Outcome<()> {
    main_window(&window)?;
    crate::blocking(move || {
        let op = find(&token)?;
        if data.len() > CHUNK * 4 / 3 {
            return Err("Chunk too large.".into());
        }
        let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
        let mut body = op.body.lock().map_err(|_| "Transfer unavailable.")?;
        let Body::Receiving(input) = &mut *body else {
            return Err("Invalid transfer.".into());
        };
        op.check()?;
        input.write(index, offset, &bytes)
    })
    .await
}
#[tauri::command]
pub async fn computer_finish(window: tauri::Webview, token: String) -> Outcome<PathBuf> {
    main_window(&window)?;
    crate::blocking(move || {
        let op = find(&token)?;
        let mut body = op.body.lock().map_err(|_| "Transfer unavailable.")?;
        let Body::Receiving(input) = &mut *body else {
            return Err("Invalid transfer.".into());
        };
        input.finish(&op)
    })
    .await
}

#[tauri::command]
pub async fn computer_abort(window: tauri::Webview, token: String) -> Outcome<()> {
    main_window(&window)?;
    let op = ACTIVE
        .lock()
        .map_err(|_| "Exchange unavailable.")?
        .remove(&token);
    if let Some(op) = op {
        op.stopped.store(true, Ordering::Release);
        crate::blocking(move || {
            drop(op);
            Ok(())
        })
        .await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn computer_save(
    window: tauri::Webview,
    source: PathBuf,
    destination: PathBuf,
    files: Vec<Entry>,
) -> Outcome<PathBuf> {
    main_window(&window)?;
    crate::blocking(move || {
        let root = folder(&source)?;
        let dest = folder(&destination)?;
        space(&dest, validate(&files, MAX_BYTES, MAX_FILES)?)?;
        let output = dest.join(format!("Received-{}", Uuid::new_v4()));
        fs::create_dir(&output).map_err(|e| e.to_string())?;
        for file in files {
            Source {
                path: root.join(&file.path),
                root: root.clone(),
                chunks: Vec::new(),
                file,
            }
            .copy(&output)?;
        }
        Ok(output)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    workspace: PathBuf,
    changed: Vec<Entry>,
    deleted: Vec<String>,
    conflicts: Vec<String>,
    report: Option<Value>,
}

#[tauri::command]
pub async fn computer_resume(
    window: tauri::Webview,
    turn: Uuid,
    workspace: Uuid,
    reply: tauri::ipc::Channel<Value>,
) -> Outcome<()> {
    main_window(&window)?;
    crate::blocking(move || {
        let token = register(Body::Running)?;
        let op = find(&token)?;
        let result = reply
            .send(json!({"token":token}))
            .map_err(|e| e.to_string())
            .and_then(|_| {
                crate::agents::remote::resume_computer(
                    &turn.to_string(),
                    workspace,
                    &op.stopped,
                    &reply,
                )
            });
        ACTIVE
            .lock()
            .map_err(|_| "Exchange unavailable.")?
            .remove(&token);
        result
    })
    .await
}

// Only counts are eligible for activity sharing. Full paths stay on the Agent.
// Count exact-content moves once, including when multiple files have equal bytes.
fn change_summary(before: &[Entry], after: &[Entry]) -> Option<String> {
    use std::collections::HashMap;
    let previous: HashMap<_,_> = before.iter().map(|f| (&f.path, &f.hash)).collect();
    let current: HashMap<_,_> = after.iter().map(|f| (&f.path, &f.hash)).collect();
    let mut removed = HashMap::new();
    for file in before {
        if !current.contains_key(&file.path) {
            *removed.entry(&file.hash).or_insert(0usize) += 1;
        }
    }
    let (mut added, mut modified, mut renamed) = (0, 0, 0);
    for file in after {
        if let Some(hash) = previous.get(&file.path) {
            if *hash != &file.hash { modified += 1; }
        } else if let Some(count) = removed.get_mut(&file.hash).filter(|n| **n > 0) {
            *count -= 1;
            renamed += 1;
        } else {
            added += 1;
        }
    }
    let deleted: usize = removed.values().sum();
    let summary = [(added,"added"),(modified,"modified"),(deleted,"deleted"),(renamed,"renamed")]
        .into_iter().filter(|(n,_)|*n>0).map(|(n,label)|format!("{n} {label}")).collect::<Vec<_>>();
    (!summary.is_empty()).then(|| format!("Files · {}", summary.join(", ")))
}

fn computer_permission(mode: &str, edit: bool, isolated: bool) -> Outcome<&'static str> {
    match mode {
        "edit-project-ask" | "full-access" | "read-anywhere-edit-project" if edit && isolated =>
            Ok("edit-project-ask"),
        "edit-project-ask" | "full-access" | "read-anywhere-edit-project"
        | "read-project-ask" | "read-project-strict" => Ok("read-project-strict"),
        _ => Err("Current agent permissions do not support remote execution.".into()),
    }
}

// Advisory readiness only. Execution still checks the current settings and driver.
#[tauri::command]
pub async fn computer_access(window: tauri::Webview, app: tauri::AppHandle, provider: String) -> Outcome<Value> {
    main_window(&window)?;
    crate::blocking(move || {
        let settings = crate::app_settings::app_settings(&app)?.agents;
        let supported = matches!(provider.as_str(), "codex" | "claude")
            && crate::app_settings::agent_enabled(&settings, &provider)
            && crate::agent_cli::usage_program(&provider).is_some();
        let access = computer_permission(&settings.permission_mode, true, true);
        Ok(json!({"available":supported && access.is_ok(),
            "edit":supported && access.ok() == Some("edit-project-ask")}))
    }).await
}

#[tauri::command]
pub async fn computer_run(
    window: tauri::Webview,
    app: tauri::AppHandle,
    token: String,
    project: Option<PathBuf>,
    provider: String,
    edit: bool,
    prompt: String,
    reply: tauri::ipc::Channel<Value>,
    session: Option<Session>,
) -> Outcome<JobResult> {
    main_window(&window)?;
    crate::blocking(move || {
        let op = find(&token)?;
        let Body::Receiving(input) = std::mem::replace(
            &mut *op.body.lock().map_err(|_| "Job unavailable.")?,
            Body::Running,
        ) else {
            return Err("Invalid job.".into());
        };
        if !input.complete || prompt.trim().is_empty() || prompt.len() > 128 * 1024 {
            return Err("Incomplete submission.".into());
        }
        let settings = crate::app_settings::app_settings(&app)?.agents;
        if !matches!(provider.as_str(), "codex" | "claude")
            || !crate::app_settings::agent_enabled(&settings, &provider)
        {
            return Err("Enable an approved provider in Agent settings.".into());
        }
        let permission = computer_permission(&settings.permission_mode, edit, provider == "claude" || session.is_some())?;
        let config=session.as_ref().and_then(|s|s.config.as_ref());
        if let Some(c)=config {
            c.validate(&provider,permission)?;
            if crate::agent_cli::usage_program(&provider).is_none() {return Err("Unavailable provider.".into());}
        }
        let home = match &session {
            Some(s) => child(input.dir.parent().ok_or("Invalid inbox")?, &format!("session-{}", s.linked.unwrap_or(s.id)))?,
            None => input.dir.clone(),
        };
        let _lease = Lease::acquire(&home)?;
        let workspace = home.join("Workspace");
        let task = session.as_ref().and_then(|s| s.workflow.as_ref());
        let linked = session.as_ref().is_some_and(|s| s.linked.is_some());
        if linked {
            workspace::validate_link(&home, project.as_deref().ok_or("Approve a project first.")?)?;
        }
        let base = if let Some(task) = task {
            let repo = if linked { task.linked(&home)? } else { task.prepare(&home, &reply, &op)? };
            if task.sync_only() {
                return Ok(JobResult { workspace: home, changed: vec![], deleted:vec![], conflicts: vec![], report: Some(repo.1) });
            }
            if permission != "edit-project-ask" { return Err("Enable workspace editing on the Agent.".into()); }
            Some(repo.0)
        } else { project };
        op.check()?;
        let fresh = !workspace.try_exists().map_err(|e| e.to_string())?;
        let mut original = if !fresh {
            let root = child(&home, "Workspace")?;
            collect(Some(&root), &[root.clone()])?
        } else if let Some(path) = &base {
            let source = folder(path)?;
            if input.dir.starts_with(&source) { return Err("Choose an inbox outside the approved project.".into()); }
            let sources = collect(Some(&source), &[source.clone()])?;
            // Publish only a complete copy. A cancelled copy must never be
            // interpreted as user-requested deletions on the next turn.
            let staging=child(&home,&format!("preparing-{}",Uuid::new_v4()))?;
            space(&staging, sources.iter().map(|s| s.file.size).sum())?;
            for src in &sources { op.check()?; src.copy(&staging)?; }
            op.check()?;
            fs::rename(&staging,&workspace).map_err(|e|e.to_string())?;
            sources
        } else { child(&home,"Workspace")?; Vec::new() };
        let mut conflicts = Vec::new();
        let received = input.dir.join("Received");
        let mut paths = Vec::new();
        for file in &input.files {
            op.check()?;
            verify(&received, file)?;
            let mut dest = file.clone();
            if let Some(old) = original.iter().find(|s| s.file.path.eq_ignore_ascii_case(&file.path)) {
                if old.file.hash == file.hash { paths.push(old.file.path.clone()); continue; }
                conflicts.push(file.path.clone());
                dest.path = format!("Incoming/{}/{}", &file.hash[..12], file.path);
            } else if task.is_some() || linked {
                dest.path = format!("Incoming/{}/{}", &file.hash[..12], file.path);
            }
            if workspace.join(&dest.path).exists() {
                verify(&workspace, &dest)?;
            } else {
                let mut source = Source { file: file.clone(), path: received.join(&file.path), root: received.clone(), chunks: vec![] };
                let mut read = source.open()?;
                let mut out = create(&workspace, &dest.path)?;
                std::io::copy(&mut read, &mut out).map_err(|e| e.to_string())?;
                drop(out);
                verify(&workspace, &dest)?;
                source.file = dest.clone();
                original.push(source);
            }
            paths.push(dest.path);
        }
        let before = manifest(&original);
        let mut request = crate::agents::PromptRequest::default();
        request.turn_id = Uuid::new_v4().to_string();
        request.session = format!("computer-{}", request.turn_id);
        request.project = workspace.to_string_lossy().into_owned();
        request.model = session.as_ref().and_then(|s| s.model.as_ref()).filter(|v| !v.trim().is_empty() && v.len()<=100 && !v.starts_with('-'))
            .cloned().or_else(||settings.models.get(&provider).cloned());
        request.agent = provider;
        request.always_ask = settings.always_ask;
        request.permission_mode = permission.into();
        request.work_mode = Some(config.map_or("simple",|c|c.work_mode.as_str()).into());
        if let Some(c)=config {
            request.model=(!c.model.is_empty()).then(||c.model.clone());
            request.fast=Some(c.fast);
            request.thinking=c.thinking.clone();
            if c.copy { paths.clear(); }
        }
        request.timeout_secs = if settings.timeout_secs == 0 {
            900
        } else {
            settings.timeout_secs.min(900)
        };
        request.rule_paths = paths;
        request.prompt = prompt;
        op.check()?;
        let id = session.as_ref().map(|s| s.id);
        let original_request = request.clone();
        let checkpoint=home.join("verification.json");
        let can_resume = task.is_some_and(|t|t.retry()) && !fresh && fs::read(&checkpoint).ok()
            .and_then(|data|serde_json::from_slice::<Value>(&data).ok())
            .is_some_and(|saved|saved["prompt"]==request.prompt && saved["complete"]==true);
        if task.is_some_and(|t|t.retry()) && !can_resume {
            return Err("No completed coding checkpoint. Inspect the retained workspace and send a follow-up to continue.".into());
        }
        let answer = if can_resume {
            let _=reply.send(json!({"stage":"Recheck existing changes"}));
            "Resumed verification on the retained workspace.".to_owned()
        } else {
            if task.is_some() {
                fs::write(&checkpoint,json!({"complete":false}).to_string()).map_err(|e|e.to_string())?;
            }
            let _ = reply.send(json!({"stage":"Working","turn":request.turn_id, "model":request.model,"edit":permission=="edit-project-ask"}));
            let answer=crate::agents::remote::computer_turn(&app, &mut request, &op.stopped, &reply, id, config.is_some())?;
            if task.is_some() {
                fs::write(&checkpoint,json!({"prompt":original_request.prompt,"complete":true}).to_string()).map_err(|e|e.to_string())?;
            }
            answer
        };
        let report = match task {
            Some(task) => Some(task.finish(&app, &home, &original_request, &op, &reply, id, answer)?),
            None => None,
        };
        op.check()?;
        let after = collect(Some(&workspace), &[workspace.clone()])?;
        let files = manifest(&after);
        if let Some(summary) = change_summary(&before, &files) {
            let _ = reply.send(json!({"stage":summary}));
        }
        let deleted=before.iter().filter(|old| !files.iter().any(|new|new.path==old.path))
            .map(|old|old.path.clone()).collect();
        let changed = files.into_iter()
            .filter(|entry| !before.contains(entry))
            .collect();
        Ok(JobResult {
            workspace,
            changed,
            deleted,
            conflicts,
            report,
        })
    })
    .await
}

#[cfg(test)]
mod tests;
