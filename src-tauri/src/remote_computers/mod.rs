//! Local capabilities for the desktop exchange. Only the main window owns the relay.
//! The sender's identifiers are never used as filenames, source handles or daemon turn IDs.
mod files;
use base64::{Engine, engine::general_purpose::STANDARD};
use files::*;
use serde::Serialize;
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
            offset: 0,
            output: None,
            complete: false,
        })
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
    conflicts: Vec<String>,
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
    reply: tauri::ipc::Channel<String>,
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
        let permission = match settings.permission_mode.as_str() {
            "edit-project-ask" | "full-access" | "read-anywhere-edit-project"
                if edit && provider == "claude" =>
            {
                "edit-project-ask"
            }
            "edit-project-ask"
            | "full-access"
            | "read-anywhere-edit-project"
            | "read-project-ask"
            | "read-project-strict" => "read-project-strict",
            _ => return Err("Current agent permissions do not support remote execution.".into()),
        };
        let workspace = input.dir.join("Workspace");
        op.check()?;
        let mut original = if let Some(path) = project {
            let root = folder(&path)?;
            if input.dir.starts_with(&root) {
                return Err("Choose an inbox outside the approved project.".into());
            }
            collect(Some(&root), &[root.clone()])?
        } else {
            Vec::new()
        };
        op.check()?;
        fs::create_dir(&workspace).map_err(|e| e.to_string())?;
        // Only the private working copy sees incoming differences. Never write into the host project.
        let mut conflicts = Vec::new();
        let received = input.dir.join("Received");
        for file in &input.files {
            op.check()?;
            verify(&received, file)?;
            if let Some(i) = original
                .iter()
                .position(|s| s.file.path.eq_ignore_ascii_case(&file.path))
            {
                if &original[i].file == file {
                    continue;
                }
                conflicts.push(file.path.clone());
                original.swap_remove(i);
            }
            original.push(Source {
                file: file.clone(),
                path: received.join(&file.path),
                root: received.clone(),
                chunks: Vec::new(),
            });
        }
        let before = manifest(&original);
        if !before.is_empty() {
            space(&workspace, validate(&before, MAX_BYTES, MAX_FILES)?)?;
        }
        for src in &original {
            op.check()?;
            src.copy(&workspace)?;
        }
        let mut request = crate::agents::PromptRequest::default();
        request.turn_id = Uuid::new_v4().to_string();
        request.session = format!("computer-{}", request.turn_id);
        request.project = workspace.to_string_lossy().into_owned();
        request.model = settings.models.get(&provider).cloned();
        request.agent = provider;
        request.always_ask = settings.always_ask;
        request.permission_mode = permission.into();
        request.work_mode = Some("simple".into());
        request.timeout_secs = if settings.timeout_secs == 0 {
            900
        } else {
            settings.timeout_secs.min(900)
        };
        request.rule_paths = input.files.iter().map(|f| f.path.clone()).collect();
        request.prompt = prompt;
        op.check()?;
        crate::agents::remote::computer_turn(&app, &mut request, &op.stopped, reply)?;
        op.check()?;
        let after = collect(Some(&workspace), &[workspace.clone()])?;
        let changed = manifest(&after)
            .into_iter()
            .filter(|entry| !before.contains(entry))
            .collect();
        Ok(JobResult {
            workspace,
            changed,
            conflicts,
        })
    })
    .await
}

#[cfg(test)]
mod tests;
