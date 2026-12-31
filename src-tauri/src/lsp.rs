use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;

use crate::lsp_client::Protocol;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::app_settings::LanguageServerConfig;

/// A message body larger than this is a broken stream, not a real reply.
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const MAX_SESSIONS: usize = 24;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

struct Session {
    project: String,
    server_id: String,
    command: String,
    stdin: Arc<Mutex<ChildStdin>>,
    child: Child,
    alive: Arc<AtomicBool>,
    protocol: Arc<Protocol>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspSession {
    pub id: u64,
    pub server_id: String,
    pub command: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDetection {
    pub program: String,
    pub found: bool,
    pub path: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspLog {
    id: u64,
    line: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspExit {
    id: u64,
    code: Option<i32>,
}

fn sessions() -> std::sync::MutexGuard<'static, HashMap<u64, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<u64, Session>>> = OnceLock::new();
    SESSIONS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Directories searched after PATH. A GUI app on macOS starts with a short PATH,
/// and these are where the usual installers put language servers.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    if let Some(home) = &home {
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join("go").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join(".volta").join("bin"));
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(&local).join("pnpm"));
        }
    }
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        if let Some(home) = &home {
            dirs.push(home.join("Library").join("pnpm"));
            dirs.push(home.join(".local").join("share").join("pnpm"));
        }
    }
    dirs
}

fn candidates(dir: &Path, program: &str) -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        if Path::new(program).extension().is_some() {
            return vec![dir.join(program)];
        }
        ["exe", "cmd", "bat", "com"]
            .iter()
            .map(|extension| dir.join(format!("{program}.{extension}")))
            .collect()
    }
    #[cfg(not(windows))]
    {
        vec![dir.join(program)]
    }
}

/// Finds a program by name on PATH and in the common install folders. A path is checked as given.
pub fn find_program(program: &str) -> Option<PathBuf> {
    let program = program.trim();
    if program.is_empty() {
        return None;
    }
    let path = Path::new(program);
    if path.is_absolute() || path.components().count() > 1 {
        return path.is_file().then(|| path.to_path_buf());
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    dirs.extend(extra_dirs());
    dirs.iter()
        .flat_map(|dir| candidates(dir, program))
        .find(|candidate| candidate.is_file())
}

pub fn detect(programs: &[String]) -> Vec<LspDetection> {
    programs
        .iter()
        .map(|program| {
            let path = find_program(program);
            LspDetection {
                program: program.clone(),
                found: path.is_some(),
                path: path.map(|path| path.display().to_string()),
            }
        })
        .collect()
}

pub(crate) fn write_frame(stdin: &Mutex<ChildStdin>, message: &str) -> Result<(), String> {
    let mut stdin = stdin
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let header = format!("Content-Length: {}\r\n\r\n", message.len());
    stdin
        .write_all(header.as_bytes())
        .and_then(|()| stdin.write_all(message.as_bytes()))
        .and_then(|()| stdin.flush())
        .map_err(|error| format!("The language server stopped: {error}"))
}

/// Reads one `Content-Length` framed message. `None` is the end of the stream.
fn read_frame(reader: &mut impl BufRead) -> Option<Vec<u8>> {
    let mut length: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            if length.is_some() {
                break;
            }
            continue;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().ok();
            }
        }
    }
    let length = length?;
    if length > MAX_MESSAGE {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some(body)
}

fn spawn_readers(app: Option<AppHandle>, id: u64, alive: Arc<AtomicBool>, protocol: Arc<Protocol>, child: &mut Child) {
    if let Some(stdout) = child.stdout.take() {
        let app = app.clone();
        let alive = alive.clone();
        thread::Builder::new()
            .name(format!("lsp-{id}-out"))
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                while let Some(body) = read_frame(&mut reader) {
                    if !alive.load(Ordering::SeqCst) {
                        return;
                    }
                    protocol.handle(&body);
                }
                protocol.fail_all("The language server stopped.");
                if alive.swap(false, Ordering::SeqCst) {
                    let removed = sessions().remove(&id);
                    let code = removed
                        .and_then(|mut session| session.child.wait().ok())
                        .and_then(|status| status.code());
                    if let Some(app) = app { let _ = app.emit("lsp-exit", LspExit { id, code }); }
                }
            })
            .ok();
    }
    if let Some(stderr) = child.stderr.take() {
        thread::Builder::new()
            .name(format!("lsp-{id}-err"))
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines() {
                    let Ok(line) = line else { break };
                    if !alive.load(Ordering::SeqCst) {
                        return;
                    }
                    if let Some(app) = &app { let _ = app.emit("lsp-log", LspLog { id, line }); }
                }
            })
            .ok();
    }
}

// A pnpm workspace may install TypeScript only in a member package. Keep
// normal server resolution for root installs and ambiguous member versions.
fn member_tsserver(root: &Path) -> Option<PathBuf> {
    const SERVER: &str = "node_modules/typescript/lib/tsserver.js";
    if root.join(SERVER).is_file() {
        return None;
    }
    let mut members = std::fs::read_dir(root).ok()?.flatten().filter_map(|entry| {
        if !entry.file_type().ok()?.is_dir() {
            return None;
        }
        let dir = entry.path();
        let server = dir.join(SERVER);
        (dir.join("package.json").is_file() && server.is_file()).then_some(server)
    });
    let first = members.next()?;
    members.next().is_none().then_some(first)
}

/// Starts the server for `project`, or returns the one already running.
pub fn start(
    app: AppHandle,
    project: &str,
    server: &LanguageServerConfig,
) -> Result<LspSession, String> {
    start_session(Some(app), project, server)
}

pub(crate) fn start_session(
    app: Option<AppHandle>,
    project: &str,
    server: &LanguageServerConfig,
) -> Result<LspSession, String> {
    let root = Path::new(project);
    if !root.is_dir() {
        return Err(format!("Folder does not exist: {project}"));
    }
    {
        let sessions = sessions();
        if let Some((id, session)) = sessions.iter().find(|(_, session)| {
            session.project == project
                && session.server_id == server.id
                && session.alive.load(Ordering::SeqCst)
        }) {
            return Ok(LspSession {
                id: *id,
                server_id: session.server_id.clone(),
                command: session.command.clone(),
            });
        }
        if sessions.len() >= MAX_SESSIONS {
            return Err("Too many language servers are running.".into());
        }
    }
    let Some(program) = server.command.first() else {
        return Err(format!("{} has no command.", server.label));
    };
    let executable = find_program(program).ok_or_else(|| {
        format!("{program} was not found. Install it or change its command in Settings.")
    })?;
    let mut command = Command::new(&executable);
    command
        .args(&server.command[1..])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if app.is_some() { Stdio::piped() } else { Stdio::null() });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start {program}: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| format!("Could not talk to {program}."))?;
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let alive = Arc::new(AtomicBool::new(true));
    let stdin = Arc::new(Mutex::new(stdin));
    let display = server.command.join(" ");
    let options = if executable
        .file_stem()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("typescript-language-server"))
    {
        member_tsserver(root).map(|path| serde_json::json!({ "tsserver": { "path": path } }))
    } else {
        None
    };
    let protocol = Protocol::new(
        id, project.to_string(), app.clone(), stdin.clone(), server.label.clone(), options,
    );
    spawn_readers(app, id, alive.clone(), protocol.clone(), &mut child);
    sessions().insert(
        id,
        Session {
            project: project.to_string(),
            server_id: server.id.clone(),
            command: display.clone(),
            stdin,
            child,
            alive,
            protocol,
        },
    );
    Ok(LspSession {
        id,
        server_id: server.id.clone(),
        command: display,
    })
}

pub fn send(id: u64, message: &str) -> Result<(), String> {
    let stdin = sessions()
        .get(&id)
        .map(|session| session.stdin.clone())
        .ok_or("That language server is not running.")?;
    write_frame(&stdin, message)
}

fn shutdown(mut session: Session) {
    session.alive.store(false, Ordering::SeqCst);
    session.protocol.fail_all("The language server was stopped.");
    kill_tree(session.child.id());
    let _ = session.child.kill();
    let _ = session.child.wait();
}

pub fn protocol(id: u64) -> Result<Arc<Protocol>, String> {
    sessions()
        .get(&id)
        .map(|session| session.protocol.clone())
        .ok_or_else(|| "That language server is not running.".into())
}

pub fn emit_coalesced_diagnostics(id: u64, uri: &str, _app: AppHandle) {
    let protocol = sessions().get(&id).map(|session| session.protocol.clone());
    let Some(protocol) = protocol else {
        return;
    };
    if let Some(diagnostics) = protocol.take_diagnostics(uri) {
        protocol.emit_diagnostics(uri, diagnostics);
    }
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

pub fn stop(id: u64) {
    let session = sessions().remove(&id);
    if let Some(session) = session {
        shutdown(session);
    }
}

pub fn stop_project(project: &str) {
    let drained: Vec<Session> = {
        let mut sessions = sessions();
        let ids: Vec<u64> = sessions
            .iter()
            .filter(|(_, session)| session.project == project)
            .map(|(id, _)| *id)
            .collect();
        ids.iter().filter_map(|id| sessions.remove(id)).collect()
    };
    for session in drained {
        shutdown(session);
    }
}

#[cfg(windows)]
pub(crate) fn usage_owners(owners: &mut crate::usage::Owners) {
    for server in sessions().values() {
        owners.insert(server.child.id(), format!("Language server {} · {}", server.server_id, server.project));
    }
}

pub fn stop_all() {
    let drained: Vec<Session> = sessions().drain().map(|(_, session)| session).collect();
    for session in drained {
        shutdown(session);
    }
}

#[cfg(test)]
mod tests {
    use super::{find_program, read_frame};
    use std::io::BufReader;

    #[test]
    fn frames_are_split_by_content_length() {
        let data = b"Content-Length: 2\r\n\r\n{}Content-Type: x\r\nContent-Length: 4\r\n\r\n[1,2]";
        let mut reader = BufReader::new(&data[..]);
        assert_eq!(read_frame(&mut reader).unwrap(), b"{}");
        assert_eq!(read_frame(&mut reader).unwrap(), b"[1,2");
    }

    #[test]
    fn a_truncated_frame_ends_the_stream() {
        let data = b"Content-Length: 10\r\n\r\n{}";
        let mut reader = BufReader::new(&data[..]);
        assert!(read_frame(&mut reader).is_none());
    }

    #[test]
    fn missing_programs_are_not_found() {
        assert!(find_program("").is_none());
        assert!(find_program("ce-ade-no-such-language-server").is_none());
    }
}
