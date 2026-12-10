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

struct Session {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    alive: Arc<AtomicBool>,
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

fn shell_command(cwd: &Path, shell: &str, run: Option<&str>) -> Result<CommandBuilder, String> {
    if let Some(script) = run {
        if script.is_empty()
            || script.len() > 16 * 1024
            || script.chars().any(|character| character == '\0')
        {
            return Err("That command cannot run in a terminal.".into());
        }
    }
    let mut command = CommandBuilder::new(shell);
    let name = Path::new(shell)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name == "powershell" || name == "pwsh" {
        command.arg("-NoLogo");
        if run.is_some() {
            command.arg("-NoProfile");
            command.arg("-ExecutionPolicy");
            command.arg("Bypass");
        } else {
            command.arg("-NoExit");
        }
        command.arg("-Command");
        let mut script = "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()".to_string();
        if let Some(run) = run {
            script.push_str("\r\n");
            script.push_str(run);
        }
        command.arg(script);
    } else if let Some(run) = run {
        command.arg("-lc");
        command.arg(run);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.cwd(cwd);
    Ok(command)
}

fn shutdown(mut session: Session) {
    session.alive.store(false, Ordering::SeqCst);
    if let Some(pid) = session.child.process_id() {
        kill_tree(pid);
    }
    let _ = session.child.kill();
    drop(session.writer);
    drop(session.master);
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .status();
    }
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
    run: Option<&str>,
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
    if shell
        .chars()
        .any(|character| matches!(character, '\n' | '\r' | '\0'))
    {
        return Err("The shell must be one program.".into());
    }
    let system = native_pty_system();
    let pair = system
        .openpty(pty_size(rows, cols))
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let child = pair
        .slave
        .spawn_command(shell_command(&cwd, &shell, run)?)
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
        let command = shell_command(Path::new("."), "powershell.exe", None).unwrap();
        let argv: Vec<String> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(argv.iter().any(|arg| arg == "-NoExit"));
        let plain = shell_command(Path::new("."), "bash", None).unwrap();
        assert_eq!(plain.get_argv().len(), 1);
    }

    #[test]
    fn a_task_command_runs_in_the_shell_and_can_exit() {
        let command = shell_command(Path::new("."), "powershell.exe", Some("pnpm dev")).unwrap();
        let argv: Vec<String> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(!argv.iter().any(|arg| arg == "-NoExit"));
        assert!(argv.iter().any(|arg| arg.contains("pnpm dev")));
        assert!(shell_command(Path::new("."), "powershell.exe", Some("")).is_err());
    }
}
