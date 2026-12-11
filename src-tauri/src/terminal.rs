use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::app_settings::McpPair;
use crate::files::{self, base64_encode};

const MAX_SESSIONS: usize = 32;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

struct Session {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    alive: Arc<AtomicBool>,
}

fn session_lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: u64,
    pub cwd: String,
    pub shell: String,
    /// Windows build behind ConPTY. xterm.js needs it to keep ConPTY's screen in step on resize.
    pub windows_build: Option<u32>,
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
    /// Exit code of the shell, when it could be read.
    code: Option<i32>,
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

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    static BUILD: OnceLock<Option<u32>> = OnceLock::new();
    *BUILD.get_or_init(|| {
        use winreg::RegKey;
        use winreg::enums::HKEY_LOCAL_MACHINE;

        let key = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .ok()?;
        let build: String = key.get_value("CurrentBuildNumber").ok()?;
        build.trim().parse().ok()
    })
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

/// Lines of a task command, so the terminal shows what it is running. The shell does not echo `-Command`.
fn command_lines(run: &str) -> impl Iterator<Item = &str> {
    run.lines().map(str::trim_end).filter(|line| !line.trim().is_empty())
}

/// PowerShell treats the typographic single quotes as quotes too, so each one is doubled.
fn powershell_quote(text: &str) -> String {
    let mut quoted = String::with_capacity(text.len() + 2);
    quoted.push('\'');
    for character in text.chars() {
        if matches!(character, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            quoted.push(character);
        }
        quoted.push(character);
    }
    quoted.push('\'');
    quoted
}

fn posix_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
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
            for line in command_lines(run) {
                script.push_str("\r\nWrite-Host ");
                script.push_str(&powershell_quote(&format!("> {line}")));
                script.push_str(" -ForegroundColor DarkGray");
            }
            script.push_str("\r\n");
            script.push_str(run);
        }
        command.arg(script);
    } else if let Some(run) = run {
        let mut script = r"printf '\033[90m> %s\033[0m\n'".to_string();
        for line in command_lines(run) {
            script.push(' ');
            script.push_str(&posix_quote(line));
        }
        script.push('\n');
        script.push_str(run);
        command.arg("-lc");
        command.arg(script);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.cwd(cwd);
    Ok(command)
}

fn shutdown(session: Session) {
    session.alive.store(false, Ordering::SeqCst);
    let mut child = session_lock(&session.child);
    if let Some(pid) = child.process_id() {
        kill_tree(pid);
    }
    let _ = child.kill();
    drop(child);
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
                let code = exit_code(id);
                let _ = app.emit("terminal-exit", TerminalExit { id, code });
            }
        })
        .ok();
}

/// The output can end a moment before the process does, so this polls briefly without holding the lock.
fn exit_code(id: u64) -> Option<i32> {
    let child = {
        let sessions = lock();
        Arc::clone(&sessions.get(&id)?.child)
    };
    for _ in 0..40 {
        match session_lock(&child).try_wait() {
            Ok(Some(status)) => return Some(status.exit_code() as i32),
            Ok(None) => {}
            Err(_) => return None,
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    None
}

/// Opens a shell in `cwd`. `shell` is a program on PATH or a full path; empty uses the platform shell.
pub fn open_session(
    app: AppHandle,
    cwd: &Path,
    rows: u16,
    cols: u16,
    shell: Option<&str>,
    run: Option<&str>,
    env: &[McpPair],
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
    let mut command = shell_command(&cwd, &shell, run)?;
    for pair in env {
        let name = pair.name.trim();
        if name.is_empty() || name.contains(['=', '\0']) || pair.value.contains('\0') {
            return Err(format!("The environment variable \"{name}\" is not valid."));
        }
        command.env(name, &pair.value);
    }
    let system = native_pty_system();
    let pair = system
        .openpty(pty_size(rows, cols))
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let child = pair
        .slave
        .spawn_command(command)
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
        windows_build: windows_build(),
    };
    lock().insert(
        id,
        Session {
            writer: Arc::new(Mutex::new(writer)),
            master: Arc::new(Mutex::new(pair.master)),
            child: Arc::new(Mutex::new(child)),
            alive,
        },
    );
    Ok(info)
}

pub fn write_session(id: u64, data: &str) -> Result<(), String> {
    let writer = {
        let sessions = lock();
        let session = sessions.get(&id).ok_or("That terminal is closed.")?;
        Arc::clone(&session.writer)
    };
    let mut sink = session_lock(&writer);
    sink
        .write_all(data.as_bytes())
        .and_then(|()| sink.flush())
        .map_err(|error| format!("Could not write to the terminal: {error}"))
}

pub fn resize_session(id: u64, rows: u16, cols: u16) -> Result<(), String> {
    let master = {
        let sessions = lock();
        let session = sessions.get(&id).ok_or("That terminal is closed.")?;
        Arc::clone(&session.master)
    };
    let pty = session_lock(&master);
    pty.resize(pty_size(rows, cols))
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

    #[test]
    fn a_task_command_is_echoed_before_it_runs() {
        let command =
            shell_command(Path::new("."), "powershell.exe", Some("cd src-tauri\ncargo audit --file 'Cargo.lock'\n")).unwrap();
        let script = command.get_argv().last().unwrap().to_string_lossy().into_owned();
        let echo_cd = script.find("Write-Host '> cd src-tauri'").unwrap();
        let echo_audit = script.find("Write-Host '> cargo audit --file ''Cargo.lock'''").unwrap();
        let run = script.rfind("cd src-tauri\ncargo audit").unwrap();
        assert!(echo_cd < echo_audit && echo_audit < run);

        let posix = shell_command(Path::new("."), "bash", Some("echo 'hi'")).unwrap();
        let script = posix.get_argv().last().unwrap().to_string_lossy().into_owned();
        assert!(script.starts_with(r"printf '\033[90m> %s\033[0m\n' 'echo '\''hi'\'''"));
        assert!(script.ends_with("\necho 'hi'"));
    }
}
