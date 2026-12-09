use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::files::{self, base64_encode};

const MAX_SESSIONS: usize = 32;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static SECURITY_ID: AtomicU64 = AtomicU64::new(0);

struct Session {
    cwd: PathBuf,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    alive: Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedTerminal {
    pub generation: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: u64,
    pub cwd: String,
    pub shell: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalChunk {
    id: u64,
    data: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    id: u64,
}

fn sessions() -> &'static Mutex<HashMap<u64, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<u64, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<u64, Session>> {
    sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn normalize_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err(format!("Folder does not exist: {}", path.display()));
    }
    Ok(files::display_path(path))
}

fn same_directory(left: &Path, right: &Path) -> bool {
    left.as_os_str().eq_ignore_ascii_case(right.as_os_str())
}

fn pty_size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        "powershell.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

fn shell_command(cwd: &Path, shell: &str) -> CommandBuilder {
    let mut command = CommandBuilder::new(shell);
    let name = Path::new(shell)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name == "powershell" || name == "pwsh" {
        command.arg("-NoLogo");
        command.arg("-NoExit");
        command.arg("-Command");
        command.arg("$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()");
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.cwd(cwd);
    command
}

fn shutdown(mut session: Session) {
    session.alive.store(false, Ordering::SeqCst);
    let _ = session.child.kill();
    drop(session.writer);
    drop(session.master);
}

fn spawn_reader(app: AppHandle, id: u64, alive: Arc<AtomicBool>, mut reader: Box<dyn Read + Send>) {
    thread::Builder::new()
        .name(format!("terminal-{id}"))
        .spawn(move || {
            let mut buffer = [0u8; 8192];
            loop {
                if !alive.load(Ordering::SeqCst) {
                    return;
                }
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(size) => {
                        if !alive.load(Ordering::SeqCst) {
                            return;
                        }
                        let _ = app.emit(
                            "terminal-data",
                            TerminalChunk {
                                id,
                                data: base64_encode(&buffer[..size]),
                            },
                        );
                    }
                }
            }
            if alive.swap(false, Ordering::SeqCst) {
                let _ = app.emit("terminal-exit", TerminalExit { id });
            }
        })
        .ok();
}

/// Opens a shell in `cwd`. `shell` is a program on PATH or a full path; empty uses the platform shell.
pub fn open_session(
    app: AppHandle,
    cwd: &Path,
    rows: u16,
    cols: u16,
    shell: Option<&str>,
) -> Result<TerminalInfo, String> {
    let cwd = normalize_directory(cwd)?;
    if lock().len() >= MAX_SESSIONS {
        return Err("Too many terminals are open. Close one first.".into());
    }
    let shell = shell
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(default_shell);
    if shell.chars().any(|character| matches!(character, '\n' | '\r' | '\0')) {
        return Err("The shell must be one program.".into());
    }
    let system = native_pty_system();
    let pair = system
        .openpty(pty_size(rows, cols))
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let child = pair
        .slave
        .spawn_command(shell_command(&cwd, &shell))
        .map_err(|error| format!("Could not start {shell}: {error}"))?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let alive = Arc::new(AtomicBool::new(true));
    spawn_reader(app, id, alive.clone(), reader);
    let info = TerminalInfo {
        id,
        cwd: cwd.display().to_string(),
        shell: shell.clone(),
    };
    lock().insert(
        id,
        Session {
            cwd,
            writer,
            master: pair.master,
            child,
            alive,
        },
    );
    Ok(info)
}

pub fn write_session(id: u64, data: &str) -> Result<(), String> {
    let mut sessions = lock();
    let session = sessions.get_mut(&id).ok_or("That terminal is closed.")?;
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|()| session.writer.flush())
        .map_err(|error| format!("Could not write to the terminal: {error}"))
}

pub fn resize_session(id: u64, rows: u16, cols: u16) -> Result<(), String> {
    let sessions = lock();
    let session = sessions.get(&id).ok_or("That terminal is closed.")?;
    session
        .master
        .resize(pty_size(rows, cols))
        .map_err(|error| format!("Could not resize the terminal: {error}"))
}

pub fn close_session(id: u64) {
    let session = lock().remove(&id);
    if let Some(session) = session {
        shutdown(session);
    }
}

pub fn close_all() {
    let drained: Vec<Session> = lock().drain().map(|(_, session)| session).collect();
    for session in drained {
        shutdown(session);
    }
}

/// The Security panel keeps one session. Opening it again replaces the previous one.
pub fn open(app: AppHandle, repo: &Path, rows: u16, cols: u16) -> Result<OpenedTerminal, String> {
    let previous = SECURITY_ID.swap(0, Ordering::SeqCst);
    if previous != 0 {
        close_session(previous);
    }
    let info = open_session(app, repo, rows, cols, None)?;
    SECURITY_ID.store(info.id, Ordering::SeqCst);
    Ok(OpenedTerminal { generation: info.id })
}

fn security_id() -> Result<u64, String> {
    match SECURITY_ID.load(Ordering::SeqCst) {
        0 => Err("The security terminal is not open.".into()),
        id => Ok(id),
    }
}

pub fn write(data: &str) -> Result<(), String> {
    write_session(security_id()?, data)
}

pub fn resize(rows: u16, cols: u16) -> Result<(), String> {
    resize_session(security_id()?, rows, cols)
}

pub fn close(generation: u64) {
    if SECURITY_ID
        .compare_exchange(generation, 0, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
    {
        close_session(generation);
    }
}

pub fn run_line(repo: &Path, line: &str) -> Result<(), String> {
    let repo = normalize_directory(repo)?;
    if line.is_empty()
        || line
            .chars()
            .any(|character| matches!(character, '\n' | '\r' | '\0'))
    {
        return Err("The security command is not a single line.".into());
    }
    let id = security_id()?;
    {
        let sessions = lock();
        let session = sessions.get(&id).ok_or("The security terminal is not open.")?;
        if !same_directory(&session.cwd, &repo) {
            return Err("The security terminal is open in a different repository.".into());
        }
    }
    write_session(id, &format!("{line}\r"))
}

#[cfg(test)]
mod tests {
    use super::{pty_size, shell_command};
    use std::path::Path;

    #[test]
    fn pty_size_rejects_zero() {
        let size = pty_size(0, 0);
        assert_eq!(size.rows, 1);
        assert_eq!(size.cols, 1);
    }

    #[test]
    fn powershell_gets_utf8_output() {
        let command = shell_command(Path::new("."), "powershell.exe");
        let argv: Vec<String> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(argv.iter().any(|arg| arg == "-NoExit"));
        let plain = shell_command(Path::new("."), "bash");
        assert_eq!(plain.get_argv().len(), 1);
    }
}
