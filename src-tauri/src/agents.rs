use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter};

use crate::app_settings::{CustomAgent, McpPair, McpServer};

const STDERR_LIMIT: usize = 64 * 1024;
const CANCEL_GRACE: Duration = Duration::from_secs(8);
const QUERY_TIMEOUT: Duration = Duration::from_secs(180);
/// acpx image blocks carry the bytes. Larger images are refused.
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
/// Pasted media is copied into a temp file before the prompt is built.
const MAX_PASTED_BYTES: usize = 32 * 1024 * 1024;
static MEDIA_SEQ: AtomicU64 = AtomicU64::new(1);
pub const BUILTIN_AGENTS: &[&str] = &[
    "codex", "claude", "gemini", "copilot", "cursor", "opencode", "pi", "openclaw",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRuntimeStatus {
    pub ready: bool,
    /// The acpx executable, or npx when acpx runs through `npx acpx@latest`.
    pub acpx_path: Option<String>,
    pub acpx_version: Option<String>,
    pub via_npx: bool,
    pub node_path: Option<String>,
    pub node_version: Option<String>,
    pub builtin_agents: Vec<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub record_id: String,
    pub name: String,
    pub cwd: String,
    pub closed: bool,
    pub last_used_at: Option<String>,
    pub title: Option<String>,
}

/// Local queue-owner health from `acpx status`. `running` includes acpx's JSON `alive`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AgentProcessState {
    Running,
    Idle,
    Dead,
    NoSession,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentProcessStatus {
    pub state: AgentProcessState,
    pub summary: Option<String>,
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
    pub uptime: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptRequest {
    pub turn_id: String,
    pub project: String,
    pub agent: String,
    pub session: String,
    #[serde(default)]
    pub record_id: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub permission_mode: String,
    #[serde(default)]
    pub policy_json: String,
    /// A one-turn policy, for "Allow and retry". Replaces the permission mode for this turn.
    #[serde(default)]
    pub policy_override: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    /// Reasoning effort passed as `--config-option reasoning_effort=`.
    #[serde(default)]
    pub thinking: Option<String>,
    #[serde(default)]
    pub timeout_secs: u32,
    /// Images and videos attached to this turn. Empty keeps the prompt as plain text.
    #[serde(default)]
    pub attachments: Vec<AgentAttachment>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAttachment {
    pub name: String,
    pub mime: String,
    pub kind: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    Done,
    Error,
    Usage,
    Timeout,
    NoSession,
    PermissionDenied,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnResult {
    pub turn_id: String,
    pub status: TurnStatus,
    pub code: Option<i32>,
    pub stop_reason: Option<String>,
    /// The record the turn ran against. Changes when a missing session was created and retried.
    pub record_id: Option<String>,
    pub message: Option<String>,
    pub stderr: String,
    /// The command line, kept for usage errors.
    pub argv: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentEvent<'a> {
    turn_id: &'a str,
    message: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentLog<'a> {
    turn_id: &'a str,
    stream: &'a str,
    line: String,
}

struct Running {
    child: Arc<Mutex<Child>>,
    cancelled: bool,
}

fn running() -> &'static Mutex<HashMap<String, Running>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn running_lock() -> std::sync::MutexGuard<'static, HashMap<String, Running>> {
    running()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone)]
struct Acpx {
    program: PathBuf,
    prefix: Vec<String>,
    via_npx: bool,
}

fn acpx() -> Result<Acpx, String> {
    if let Ok(program) = crate::editor::resolve_program("acpx") {
        return Ok(Acpx {
            program,
            prefix: Vec::new(),
            via_npx: false,
        });
    }
    if let Ok(program) = crate::editor::resolve_program("npx") {
        return Ok(Acpx {
            program,
            prefix: vec!["-y".into(), "acpx@latest".into()],
            via_npx: true,
        });
    }
    Err("acpx was not found. Install it with `npm i -g acpx@latest`, or install Node.js so ce-ade can run it with npx.".into())
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Stops the whole tree, because acpx runs through cmd/npx and spawns the agent adapter.
fn stop_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_window(&mut command);
        let _ = command.status();
    }
    let _ = child.kill();
}

fn validate_token(value: &str, what: &str) -> Result<(), String> {
    let ok = !value.is_empty()
        && value.len() <= 80
        && !value.starts_with('-')
        && value.chars().all(|ch| {
            ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '/' | ':' | '@')
        });
    if ok {
        Ok(())
    } else {
        Err(format!("Invalid {what}: {value}"))
    }
}

fn base_args(project: &str, json: bool) -> Vec<String> {
    let mut args = vec!["--cwd".to_string(), project.to_string()];
    if json {
        args.push("--format".into());
        args.push("json".into());
        args.push("--json-strict".into());
    }
    args
}

struct Output {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

fn run(project: &str, args: &[String]) -> Result<Output, String> {
    let runner = acpx()?;
    if !Path::new(project).is_dir() {
        return Err(format!("Project folder does not exist: {project}"));
    }
    let mut command = Command::new(&runner.program);
    command
        .args(&runner.prefix)
        .args(args)
        .current_dir(project)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run acpx: {error}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_thread = std::thread::spawn(move || read_all(stdout));
    let err_thread = std::thread::spawn(move || read_all(stderr));
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > QUERY_TIMEOUT => {
                stop_tree(&mut child);
                let _ = child.wait();
                return Err("acpx did not answer in time.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(error) => return Err(format!("acpx failed: {error}")),
        }
    };
    Ok(Output {
        code: status.code(),
        stdout: out_thread.join().unwrap_or_default(),
        stderr: err_thread.join().unwrap_or_default(),
    })
}

fn read_all<R: Read>(reader: Option<R>) -> String {
    let mut text = String::new();
    if let Some(mut reader) = reader {
        let mut bytes = Vec::new();
        let _ = reader.read_to_end(&mut bytes);
        text = String::from_utf8_lossy(&bytes).into_owned();
    }
    text
}

fn failure(output: &Output) -> String {
    let detail = last_error_line(&output.stderr).or_else(|| last_error_line(&output.stdout));
    match (detail, output.code) {
        (Some(detail), _) => detail,
        (None, Some(code)) => format!("acpx exited with code {code}."),
        (None, None) => "acpx was stopped.".into(),
    }
}

fn last_error_line(text: &str) -> Option<String> {
    for line in text.lines().rev() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(line) {
            if let Some(message) = error_message(&value) {
                return Some(message);
            }
            continue;
        }
        return Some(line.chars().take(600).collect());
    }
    None
}

/// Prefers the adapter's `data.details` or `data.message`, as acpx's text output does.
pub(crate) fn error_message(value: &Value) -> Option<String> {
    let error = value.get("error")?;
    let data = error.get("data");
    let pick = |key: &str| {
        data.and_then(|data| data.get(key))
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .map(str::to_string)
    };
    pick("details")
        .or_else(|| pick("message"))
        .or_else(|| {
            error
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| error.as_str().map(str::to_string))
}

fn version_of(program: &Path, prefix: &[String]) -> Option<String> {
    let mut command = Command::new(program);
    command
        .args(prefix)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.trim_start_matches("acpx").trim().to_string())
}

pub fn runtime_status() -> AgentRuntimeStatus {
    let node = crate::editor::resolve_program("node").ok();
    let node_version = node.as_deref().and_then(|path| version_of(path, &[]));
    let mut status = AgentRuntimeStatus {
        ready: false,
        acpx_path: None,
        acpx_version: None,
        via_npx: false,
        node_path: node.map(|path| path.display().to_string()),
        node_version,
        builtin_agents: BUILTIN_AGENTS.iter().map(|name| name.to_string()).collect(),
        message: None,
    };
    match acpx() {
        Ok(runner) => {
            status.acpx_path = Some(runner.program.display().to_string());
            status.via_npx = runner.via_npx;
            status.acpx_version = if runner.via_npx {
                None
            } else {
                version_of(&runner.program, &[])
            };
            status.ready = runner.via_npx || status.acpx_version.is_some();
            if !status.ready {
                status.message = Some("acpx is on PATH but did not report a version.".into());
            }
        }
        Err(error) => status.message = Some(error),
    }
    status
}

fn string_field(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        value.get(*key).and_then(|field| match field {
            Value::String(text) if !text.is_empty() => Some(text.clone()),
            Value::Number(number) => Some(number.to_string()),
            _ => None,
        })
    })
}

/// Finds `acpxRecordId` at any depth, since `sessions ensure` nests it differently by version.
pub(crate) fn find_record_id(value: &Value) -> Option<String> {
    match value {
        Value::Object(map) => {
            for key in ["acpxRecordId", "recordId"] {
                if let Some(Value::String(id)) = map.get(key) {
                    if !id.is_empty() {
                        return Some(id.clone());
                    }
                }
            }
            map.values().find_map(find_record_id)
        }
        Value::Array(items) => items.iter().find_map(find_record_id),
        _ => None,
    }
}

fn same_dir(left: &str, right: &str) -> bool {
    let clean = |value: &str| {
        let text = value.replace('\\', "/");
        let text = text.trim_end_matches('/').to_string();
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    clean(left) == clean(right)
}

pub(crate) fn session_from(value: &Value) -> Option<AgentSession> {
    let record_id = find_record_id(value).or_else(|| string_field(value, &["id"]))?;
    Some(AgentSession {
        record_id,
        name: string_field(value, &["name", "sessionName"]).unwrap_or_default(),
        cwd: string_field(value, &["cwd", "absoluteCwd"]).unwrap_or_default(),
        closed: value
            .get("closed")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        last_used_at: string_field(
            value,
            &["lastUsedAt", "updatedAt", "lastPromptAt", "createdAt"],
        ),
        title: string_field(value, &["title", "summary"]),
    })
}

fn parse_json_document(text: &str) -> Option<Value> {
    let trimmed = text.trim();
    if let Ok(value) = serde_json::from_str(trimmed) {
        return Some(value);
    }
    trimmed
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
}

pub fn sessions(project: &str, agent: &str) -> Result<Vec<AgentSession>, String> {
    validate_token(agent, "agent")?;
    let mut args = base_args(project, true);
    args.extend([
        agent.to_string(),
        "sessions".into(),
        "list".into(),
        "--local".into(),
    ]);
    let output = run(project, &args)?;
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    let value = parse_json_document(&output.stdout).unwrap_or(Value::Array(Vec::new()));
    let items = match &value {
        Value::Array(items) => items.clone(),
        Value::Object(map) => map
            .get("sessions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut sessions: Vec<AgentSession> = items
        .iter()
        .filter_map(session_from)
        .filter(|session| {
            !session.closed
                && session.name != "ce-ade-git"
                && (session.cwd.is_empty() || same_dir(&session.cwd, project))
        })
        .collect();
    sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    Ok(sessions)
}

/// Writes enabled MCP servers to `~/.ce-ade/state/mcp/<project>.json` and returns `--mcp-config` args.
/// Servers in the project's `.ce-ade/mcp.json` replace global servers with the same name.
/// A project with tasks also gets the generated `tasks` server, and the browser server is always added
/// so the agent can open editor tabs. Passing the file replaces acpx's own mcpServers for that launch.
fn mcp_args(app: &AppHandle, project: &str) -> Result<Vec<String>, String> {
    let settings = crate::app_settings::app_settings(app)?;
    let mut servers = crate::project_ade::merge_servers(
        settings.agents.mcp_servers,
        crate::project_ade::mcp_servers(project)?,
    );
    if let Some(tasks) = crate::task_bridge::server(project) {
        servers.retain(|server| !server.name.eq_ignore_ascii_case("tasks"));
        servers.push(tasks);
    }
    if let Ok(browser) = crate::browser::agent_server() {
        servers.retain(|server| {
            !server
                .name
                .eq_ignore_ascii_case(crate::browser::SERVER_NAME)
        });
        servers.push(browser);
    }
    let path = crate::project_ade::mcp_state_path(project);
    if servers.is_empty() {
        if path.is_file() {
            let _ = std::fs::remove_file(&path);
        }
        return Ok(Vec::new());
    }
    let text =
        serde_json::to_string_pretty(&mcp_document(&servers)).map_err(|error| error.to_string())?;
    let next = format!("{text}\n");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(next.as_str()) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
        }
        crate::fs_edit::atomic_write(&path, next.as_bytes())?;
    }
    Ok(vec!["--mcp-config".to_string(), path.display().to_string()])
}

pub(crate) fn mcp_document(servers: &[McpServer]) -> Value {
    let items: Vec<Value> = servers
        .iter()
        .map(|server| {
            let mut map = Map::new();
            map.insert("name".into(), Value::String(server.name.clone()));
            if server.transport == "http" || server.transport == "sse" {
                map.insert("type".into(), Value::String(server.transport.clone()));
                map.insert("url".into(), Value::String(server.url.clone()));
                if !server.headers.is_empty() {
                    map.insert("headers".into(), pair_values(&server.headers));
                }
            } else {
                map.insert("type".into(), Value::String("stdio".into()));
                map.insert("command".into(), Value::String(server.command.clone()));
                if !server.args.is_empty() {
                    map.insert(
                        "args".into(),
                        Value::Array(server.args.iter().cloned().map(Value::String).collect()),
                    );
                }
                if !server.env.is_empty() {
                    map.insert("env".into(), pair_values(&server.env));
                }
            }
            Value::Object(map)
        })
        .collect();
    json_mcp(items)
}

fn pair_values(pairs: &[McpPair]) -> Value {
    Value::Array(
        pairs
            .iter()
            .map(|pair| json_pair(&pair.name, &pair.value))
            .collect(),
    )
}

fn json_pair(name: &str, value: &str) -> Value {
    let mut map = Map::new();
    map.insert("name".into(), Value::String(name.to_string()));
    map.insert("value".into(), Value::String(value.to_string()));
    Value::Object(map)
}

fn json_mcp(items: Vec<Value>) -> Value {
    let mut map = Map::new();
    map.insert("mcpServers".into(), Value::Array(items));
    Value::Object(map)
}

fn session_command(
    project: &str,
    agent: &str,
    verb: &str,
    name: &str,
    mcp: &[String],
) -> Result<AgentSession, String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let mut args = base_args(project, true);
    args.extend(mcp.iter().cloned());
    args.extend([
        agent.to_string(),
        "sessions".into(),
        verb.into(),
        "--name".into(),
        name.to_string(),
    ]);
    let output = run(project, &args)?;
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    let value = parse_json_document(&output.stdout)
        .ok_or_else(|| "acpx did not return the session.".to_string())?;
    let mut session =
        session_from(&value).ok_or_else(|| "acpx did not return a session id.".to_string())?;
    if session.name.is_empty() {
        session.name = name.to_string();
    }
    if session.cwd.is_empty() {
        session.cwd = project.to_string();
    }
    Ok(session)
}

pub fn ensure_session(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
) -> Result<AgentSession, String> {
    let mcp = mcp_args(app, project)?;
    session_command(project, agent, "ensure", name, &mcp)
}

pub fn new_session(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
) -> Result<AgentSession, String> {
    let mcp = mcp_args(app, project)?;
    session_command(project, agent, "new", name, &mcp)
}

pub fn close_session(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
) -> Result<(), String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let mcp = mcp_args(app, project)?;
    let mut args = base_args(project, true);
    args.extend(mcp);
    args.extend([
        agent.to_string(),
        "sessions".into(),
        "close".into(),
        name.to_string(),
    ]);
    let output = run(project, &args)?;
    if output.code == Some(0) {
        Ok(())
    } else {
        Err(failure(&output))
    }
}

fn acpx_home() -> Result<PathBuf, String> {
    crate::app_settings::default_settings_folder()
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Could not find the home folder.".to_string())
}

fn sessions_dir() -> Result<PathBuf, String> {
    Ok(acpx_home()?.join(".acpx").join("sessions"))
}

fn valid_record_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn session_file(record_id: &str) -> Result<PathBuf, String> {
    if !valid_record_id(record_id) {
        return Err("Invalid chat record.".into());
    }
    Ok(sessions_dir()?.join(format!("{record_id}.json")))
}

fn read_session_file(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("Could not read the chat: {error}"))?;
    serde_json::from_str(&text).map_err(|error| format!("Chat record is not valid JSON: {error}"))
}

fn clean_title(title: &str) -> Result<Option<String>, String> {
    let title = title.trim();
    if title.is_empty() {
        return Ok(None);
    }
    if title.chars().count() > 120 {
        return Err("Chat name is too long.".into());
    }
    if title.chars().any(char::is_control) {
        return Err("Chat name cannot include line breaks.".into());
    }
    Ok(Some(title.to_string()))
}

fn record_name(value: &Value) -> String {
    string_field(value, &["name", "sessionName"]).unwrap_or_default()
}

fn record_cwd(value: &Value) -> String {
    string_field(value, &["cwd", "absoluteCwd"]).unwrap_or_default()
}

fn record_matches(value: &Value, project: &str, name: &str) -> bool {
    let cwd = record_cwd(value);
    record_name(value) == name && (cwd.is_empty() || same_dir(&cwd, project))
}

pub(crate) fn write_session_title(path: &Path, title: Option<&str>) -> Result<(), String> {
    let mut value = read_session_file(path)?;
    let Some(record) = value.as_object_mut() else {
        return Err("Chat record is not an object.".into());
    };
    record.insert(
        "title".into(),
        match title {
            Some(text) => Value::String(text.to_string()),
            None => Value::Null,
        },
    );
    let mut bytes = serde_json::to_vec_pretty(&value)
        .map_err(|error| format!("Could not rename the chat: {error}"))?;
    bytes.push(b'\n');
    std::fs::write(path, bytes).map_err(|error| format!("Could not rename the chat: {error}"))
}

/// Sets the title stored on the acpx session record. An empty title clears it.
pub fn rename_session(
    project: &str,
    agent: &str,
    name: &str,
    record_id: &str,
    title: &str,
) -> Result<(), String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let title = clean_title(title)?;
    let path = session_file(record_id)?;
    let value = read_session_file(&path)?;
    if !record_matches(&value, project, name) {
        return Err("That chat record does not match this project.".into());
    }
    write_session_title(&path, title.as_deref())
}

pub fn session_history(
    project: &str,
    agent: &str,
    name: &str,
    limit: u32,
) -> Result<Value, String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let mut args = base_args(project, true);
    args.extend([
        agent.to_string(),
        "sessions".into(),
        "history".into(),
        name.to_string(),
        "--limit".into(),
        limit.clamp(1, 500).to_string(),
    ]);
    let output = run(project, &args)?;
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    Ok(parse_json_document(&output.stdout).unwrap_or(Value::Null))
}

fn control(
    app: &AppHandle,
    project: &str,
    agent: &str,
    session: &str,
    tail: &[&str],
) -> Result<Value, String> {
    validate_token(agent, "agent")?;
    validate_token(session, "session name")?;
    let mut args = base_args(project, true);
    args.extend(mcp_args(app, project)?);
    args.push(agent.to_string());
    args.extend(tail.iter().map(|part| part.to_string()));
    args.push("-s".into());
    args.push(session.to_string());
    let output = run(project, &args)?;
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    Ok(parse_json_document(&output.stdout)
        .unwrap_or_else(|| Value::String(output.stdout.trim().to_string())))
}

pub fn set_model(
    app: &AppHandle,
    project: &str,
    agent: &str,
    session: &str,
    model: &str,
) -> Result<Value, String> {
    validate_token(model, "model")?;
    control(app, project, agent, session, &["set", "model", model])
}

pub fn set_mode(
    app: &AppHandle,
    project: &str,
    agent: &str,
    session: &str,
    mode: &str,
) -> Result<Value, String> {
    validate_token(mode, "mode")?;
    control(app, project, agent, session, &["set-mode", mode])
}

/// Local queue-owner probe. It does not start the agent and does not need MCP servers.
pub fn status(
    _app: &AppHandle,
    project: &str,
    agent: &str,
    session: &str,
) -> Result<AgentProcessStatus, String> {
    validate_token(agent, "agent")?;
    validate_token(session, "session name")?;
    let mut args = base_args(project, true);
    args.push(agent.to_string());
    args.push("status".into());
    args.push("-s".into());
    args.push(session.to_string());
    let output = run(project, &args)?;
    let value =
        parse_json_document(&output.stdout).unwrap_or_else(|| Value::String(output.stdout.clone()));
    if let Some(status) = process_status_from(&value) {
        return Ok(status);
    }
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    Err("acpx did not report a session status.".into())
}

pub(crate) fn process_status_from(value: &Value) -> Option<AgentProcessStatus> {
    match value {
        Value::Object(_) => status_from_object(value),
        Value::String(text) => {
            let trimmed = text.trim();
            if let Some(parsed) = parse_json_document(trimmed) {
                if !parsed.is_string() {
                    return process_status_from(&parsed);
                }
            }
            status_from_text(trimmed)
        }
        _ => None,
    }
}

fn status_from_object(value: &Value) -> Option<AgentProcessStatus> {
    let state = normalize_state(&string_field(value, &["status", "state"])?)?;
    Some(AgentProcessStatus {
        state,
        summary: string_field(value, &["summary"]),
        exit_code: int_field(value, &["exitCode", "exit_code"]),
        signal: string_field(value, &["signal"]),
        uptime: string_field(value, &["uptime"]),
    })
}

fn status_from_text(text: &str) -> Option<AgentProcessStatus> {
    let mut state = None;
    let mut summary = None;
    let mut exit_code = None;
    let mut signal = None;
    let mut uptime = None;
    let mut saw_field = false;
    for line in text.lines() {
        let Some((key, raw)) = line.split_once(':') else {
            continue;
        };
        let value = raw.trim();
        if value.is_empty() {
            continue;
        }
        saw_field = true;
        match key.trim().to_ascii_lowercase().as_str() {
            "status" | "state" => state = normalize_state(value),
            "summary" => summary = Some(value.to_string()),
            "exit" | "exitcode" | "exit_code" => exit_code = value.parse().ok(),
            "signal" => signal = Some(value.to_string()),
            "uptime" => uptime = Some(value.to_string()),
            _ => {}
        }
    }
    if !saw_field {
        state = normalize_state(text.trim());
    }
    state.map(|state| AgentProcessStatus {
        state,
        summary,
        exit_code,
        signal,
        uptime,
    })
}

fn normalize_state(raw: &str) -> Option<AgentProcessState> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "alive" | "running" => Some(AgentProcessState::Running),
        "idle" => Some(AgentProcessState::Idle),
        "dead" => Some(AgentProcessState::Dead),
        "no-session" | "no_session" | "nosession" => Some(AgentProcessState::NoSession),
        _ => None,
    }
}

fn int_field(value: &Value, keys: &[&str]) -> Option<i32> {
    keys.iter().find_map(|key| {
        value.get(*key).and_then(|field| match field {
            Value::Number(number) => number.as_i64().and_then(|item| i32::try_from(item).ok()),
            Value::String(text) => text.trim().parse().ok(),
            _ => None,
        })
    })
}

/// Sends a cooperative cancel, then stops the local process if it is still running after a grace period.
pub fn cancel(
    app: &AppHandle,
    project: &str,
    agent: &str,
    session: &str,
    turn_id: Option<&str>,
) -> Result<(), String> {
    if let Some(turn_id) = turn_id {
        if let Some(entry) = running_lock().get_mut(turn_id) {
            entry.cancelled = true;
        }
    }
    let result = control(app, project, agent, session, &["cancel"]).map(|_| ());
    if let Some(turn_id) = turn_id.map(str::to_string) {
        let child = running_lock()
            .get(&turn_id)
            .map(|entry| entry.child.clone());
        if let Some(child) = child {
            std::thread::spawn(move || {
                std::thread::sleep(CANCEL_GRACE);
                if running_lock().contains_key(&turn_id) {
                    let mut child = child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if matches!(child.try_wait(), Ok(None)) {
                        stop_tree(&mut child);
                    }
                }
            });
        }
    }
    result
}

pub fn status_for(code: Option<i32>, cancelled: bool) -> TurnStatus {
    match code {
        Some(0) if cancelled => TurnStatus::Cancelled,
        Some(0) => TurnStatus::Done,
        Some(2) => TurnStatus::Usage,
        Some(3) => TurnStatus::Timeout,
        Some(4) => TurnStatus::NoSession,
        Some(5) => TurnStatus::PermissionDenied,
        Some(130) => TurnStatus::Cancelled,
        None if cancelled => TurnStatus::Cancelled,
        _ if cancelled => TurnStatus::Cancelled,
        _ => TurnStatus::Error,
    }
}

fn permission_args(request: &PromptRequest) -> Result<(Vec<String>, Option<PathBuf>), String> {
    let policy = request
        .policy_override
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            (request.permission_mode == "policy").then(|| request.policy_json.trim().to_string())
        })
        .filter(|value| !value.is_empty());
    if let Some(policy) = policy {
        serde_json::from_str::<Map<String, Value>>(&policy)
            .map_err(|error| format!("The permission policy is not a JSON object: {error}"))?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let path =
            std::env::temp_dir().join(format!("ce-ade-policy-{}-{nanos}.json", std::process::id()));
        std::fs::write(&path, policy)
            .map_err(|error| format!("Could not write the permission policy: {error}"))?;
        let mut args = vec![
            "--permission-policy".to_string(),
            path.display().to_string(),
        ];
        if request.policy_override.is_some() && request.permission_mode != "policy" {
            args.push(mode_flag(&request.permission_mode).to_string());
        }
        return Ok((args, Some(path)));
    }
    Ok((vec![mode_flag(&request.permission_mode).to_string()], None))
}

fn mode_flag(mode: &str) -> &'static str {
    match mode {
        "approve-all" => "--approve-all",
        "deny-all" => "--deny-all",
        _ => "--approve-reads",
    }
}

pub(crate) fn prompt_args(
    request: &PromptRequest,
    record_id: Option<&str>,
    permission: &[String],
    mcp: &[String],
) -> Vec<String> {
    let mut args = base_args(&request.project, true);
    args.extend(mcp.iter().cloned());
    args.extend(permission.iter().cloned());
    if let Some(model) = request
        .model
        .as_deref()
        .filter(|model| !model.trim().is_empty())
    {
        args.push("--model".into());
        args.push(model.trim().to_string());
    }
    if let Some(thinking) = request
        .thinking
        .as_deref()
        .filter(|thinking| !thinking.trim().is_empty())
    {
        args.push("--config-option".into());
        args.push(format!("reasoning_effort={}", thinking.trim()));
    }
    if request.timeout_secs > 0 {
        args.push("--timeout".into());
        args.push(request.timeout_secs.to_string());
    }
    args.push(request.agent.clone());
    args.push("prompt".into());
    args.push("-s".into());
    args.push(request.session.clone());
    if let Some(record_id) = record_id.filter(|id| !id.is_empty()) {
        args.push("--expect-record".into());
        args.push(record_id.to_string());
    }
    args.push("--file".into());
    args.push("-".into());
    args
}

struct Attempt {
    code: Option<i32>,
    stop_reason: Option<String>,
    error: Option<String>,
    stderr: String,
    argv: Vec<String>,
    cancelled: bool,
}

enum ReplyPiece {
    Chunk(String),
    Full(String),
}

/// Text from an ACP `agent_message_chunk` or a complete `agent_message`.
fn reply_piece(message: &Value) -> Option<ReplyPiece> {
    let update = message.pointer("/params/update")?;
    let kind = update.get("sessionUpdate")?.as_str()?;
    let text = content_text(update.get("content")?)?;
    match kind {
        "agent_message_chunk" => Some(ReplyPiece::Chunk(text)),
        "agent_message" => Some(ReplyPiece::Full(text)),
        _ => None,
    }
}

fn content_text(content: &Value) -> Option<String> {
    if let Some(text) = content.get("text").and_then(Value::as_str) {
        return Some(text.to_string());
    }
    let mut combined = String::new();
    for part in content.as_array()? {
        if let Some(text) = part.get("text").and_then(Value::as_str) {
            combined.push_str(text);
        }
    }
    if combined.is_empty() {
        None
    } else {
        Some(combined)
    }
}

fn run_turn(
    app: &AppHandle,
    request: &PromptRequest,
    record_id: Option<&str>,
    quiet: bool,
) -> Result<(Attempt, String), String> {
    let runner = acpx()?;
    let (permission, policy_file) = permission_args(request)?;
    let mcp = mcp_args(app, &request.project)?;
    let args = prompt_args(request, record_id, &permission, &mcp);
    let mut argv = vec![runner.program.display().to_string()];
    argv.extend(runner.prefix.iter().cloned());
    argv.extend(args.iter().cloned());

    let mut command = Command::new(&runner.program);
    command
        .args(&runner.prefix)
        .args(&args)
        .current_dir(&request.project)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run acpx: {error}"))?;
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let child = Arc::new(Mutex::new(child));
    running_lock().insert(
        request.turn_id.clone(),
        Running {
            child: child.clone(),
            cancelled: false,
        },
    );

    if let Some(mut input) = stdin.take() {
        let prompt = request.prompt.clone();
        std::thread::spawn(move || {
            let _ = input.write_all(prompt.as_bytes());
            let _ = input.flush();
        });
    }

    let err_app = app.clone();
    let err_turn = request.turn_id.clone();
    let err_quiet = quiet;
    let err_thread = std::thread::spawn(move || {
        let mut collected = String::new();
        if let Some(stderr) = stderr {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if !err_quiet {
                    let _ = err_app.emit(
                        "agent-log",
                        AgentLog {
                            turn_id: &err_turn,
                            stream: "stderr",
                            line: line.clone(),
                        },
                    );
                }
                if collected.len() < STDERR_LIMIT {
                    collected.push_str(&line);
                    collected.push('\n');
                }
            }
        }
        collected
    });

    let mut stop_reason = None;
    let mut error = None;
    let mut reply = String::new();
    let mut saw_chunk = false;
    if let Some(stdout) = stdout {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(trimmed) {
                Ok(message) => {
                    if let Some(reason) = message
                        .get("result")
                        .and_then(|result| result.get("stopReason"))
                        .and_then(Value::as_str)
                    {
                        stop_reason = Some(reason.to_string());
                    }
                    if message.get("id").is_some() && message.get("method").is_none() {
                        if let Some(text) = error_message(&message) {
                            error = Some(text);
                        }
                    }
                    match reply_piece(&message) {
                        Some(ReplyPiece::Chunk(text)) => {
                            saw_chunk = true;
                            reply.push_str(&text);
                        }
                        Some(ReplyPiece::Full(text)) if !saw_chunk => reply = text,
                        _ => {}
                    }
                    if !quiet {
                        let _ = app.emit(
                            "agent-event",
                            AgentEvent {
                                turn_id: &request.turn_id,
                                message,
                            },
                        );
                    }
                }
                Err(_) => {
                    if !quiet {
                        let _ = app.emit(
                            "agent-log",
                            AgentLog {
                                turn_id: &request.turn_id,
                                stream: "stdout",
                                line: line.clone(),
                            },
                        );
                    }
                }
            }
        }
    }

    let status = {
        let mut guard = child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.wait()
    };
    let stderr = err_thread.join().unwrap_or_default();
    let cancelled = running_lock()
        .remove(&request.turn_id)
        .map(|entry| entry.cancelled)
        .unwrap_or(false);
    if let Some(path) = policy_file {
        let _ = std::fs::remove_file(path);
    }
    let status = status.map_err(|error| format!("acpx failed: {error}"))?;
    Ok((
        Attempt {
            code: status.code(),
            stop_reason,
            error,
            stderr,
            argv,
            cancelled,
        },
        reply,
    ))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MediaKind {
    Image,
    Video,
}

/// Writes pasted image or video bytes to a temp file the prompt can attach.
pub fn save_media(name: &str, mime: &str, data_base64: &str) -> Result<AgentAttachment, String> {
    let bytes = base64_decode(data_base64)?;
    if bytes.is_empty() {
        return Err("That file is empty.".into());
    }
    if bytes.len() > MAX_PASTED_BYTES {
        return Err("Pasted media must be 32 MB or smaller. Choose the file instead.".into());
    }
    let file_name = safe_media_name(name, mime);
    let path = std::env::temp_dir().join("ce-ade-media").join(&file_name);
    let parent = path
        .parent()
        .ok_or_else(|| "Could not choose a folder for the attachment.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Could not save the attachment: {error}"))?;
    fs::write(&path, &bytes).map_err(|error| format!("Could not save the attachment: {error}"))?;
    let kind = media_kind(&path).ok_or_else(|| format!("{file_name} is not an image or video."))?;
    Ok(AgentAttachment {
        name: file_name,
        mime: mime_for(&path, mime, kind),
        kind: kind_name(kind).into(),
        path: path.display().to_string(),
    })
}

/// Plain text when nothing is attached. Otherwise an ACP content-block array acpx reads from stdin.
fn prompt_payload(text: &str, attachments: &[AgentAttachment]) -> Result<String, String> {
    if attachments.is_empty() {
        return Ok(text.to_string());
    }
    let mut media = Vec::with_capacity(attachments.len());
    let mut notes = Vec::new();
    for attachment in attachments {
        let block = content_block(attachment)?;
        if block.get("type").and_then(Value::as_str) == Some("resource_link") {
            let mime = block
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("video");
            notes.push(format!("Attached video: {} ({mime})", attachment.path));
        }
        media.push(block);
    }
    let mut body = text.to_string();
    if !notes.is_empty() {
        if !body.is_empty() {
            body.push_str("\n\n");
        }
        body.push_str(&notes.join("\n"));
    }
    let mut blocks = Vec::with_capacity(media.len() + 1);
    if !body.is_empty() {
        blocks.push(serde_json::json!({ "type": "text", "text": body }));
    }
    blocks.extend(media);
    if blocks.is_empty() {
        return Err("Type a prompt first.".into());
    }
    serde_json::to_string(&blocks).map_err(|error| error.to_string())
}

fn content_block(attachment: &AgentAttachment) -> Result<Value, String> {
    let path = Path::new(&attachment.path);
    let meta =
        fs::metadata(path).map_err(|_| format!("Could not open {}.", display_name(attachment)))?;
    if !meta.is_file() {
        return Err(format!("{} is not a file.", display_name(attachment)));
    }
    let kind = media_kind(path)
        .ok_or_else(|| format!("{} is not an image or video.", display_name(attachment)))?;
    let mime = mime_for(path, &attachment.mime, kind);
    match kind {
        MediaKind::Image => {
            if meta.len() > MAX_IMAGE_BYTES {
                return Err(format!(
                    "{} is larger than 20 MB. Attach a smaller image.",
                    display_name(attachment)
                ));
            }
            let bytes = fs::read(path)
                .map_err(|error| format!("Could not read {}: {error}", display_name(attachment)))?;
            Ok(serde_json::json!({
                "type": "image",
                "mimeType": mime,
                "data": crate::files::base64_encode(&bytes),
                "uri": file_uri(path),
            }))
        }
        MediaKind::Video => Ok(serde_json::json!({
            "type": "resource_link",
            "uri": file_uri(path),
            "name": display_name(attachment),
            "mimeType": mime,
        })),
    }
}

fn display_name(attachment: &AgentAttachment) -> &str {
    if attachment.name.trim().is_empty() {
        "That file"
    } else {
        attachment.name.trim()
    }
}

fn kind_name(kind: MediaKind) -> &'static str {
    match kind {
        MediaKind::Image => "image",
        MediaKind::Video => "video",
    }
}

fn media_kind(path: &Path) -> Option<MediaKind> {
    match extension_of(path).as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif" | "ico" | "svg" | "heic"
        | "heif" => Some(MediaKind::Image),
        "mp4" | "m4v" | "webm" | "mov" | "mkv" | "avi" | "mpeg" | "mpg" | "ogv" | "wmv" => {
            Some(MediaKind::Video)
        }
        _ => None,
    }
}

fn extension_of(path: &Path) -> String {
    path.extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn mime_for(path: &Path, declared: &str, kind: MediaKind) -> String {
    let declared = declared.trim();
    let matches = match kind {
        MediaKind::Image => declared.to_ascii_lowercase().starts_with("image/"),
        MediaKind::Video => declared.to_ascii_lowercase().starts_with("video/"),
    };
    if matches {
        return declared.to_string();
    }
    match extension_of(path).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mpeg" | "mpg" => "video/mpeg",
        "ogv" => "video/ogg",
        "wmv" => "video/x-ms-wmv",
        _ => match kind {
            MediaKind::Image => "image/png",
            MediaKind::Video => "video/mp4",
        },
    }
    .to_string()
}

fn safe_media_name(name: &str, mime: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("media");
    let mut cleaned = String::new();
    for ch in base.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' {
            cleaned.push(ch);
        } else {
            cleaned.push('_');
        }
    }
    let cleaned = cleaned.trim_matches('.').trim();
    let cleaned = if cleaned.is_empty() { "media" } else { cleaned };
    let named = if media_kind(Path::new(cleaned)).is_some() {
        cleaned.to_string()
    } else if let Some(ext) = extension_for_mime(mime) {
        format!("{cleaned}.{ext}")
    } else {
        cleaned.to_string()
    };
    let seq = MEDIA_SEQ.fetch_add(1, Ordering::Relaxed);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    format!("{stamp}-{seq}-{named}")
}

fn extension_for_mime(mime: &str) -> Option<&'static str> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/png" => Some("png"),
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "image/bmp" => Some("bmp"),
        "image/avif" => Some("avif"),
        "image/x-icon" => Some("ico"),
        "image/svg+xml" => Some("svg"),
        "image/heic" => Some("heic"),
        "image/heif" => Some("heif"),
        "video/mp4" => Some("mp4"),
        "video/webm" => Some("webm"),
        "video/quicktime" => Some("mov"),
        "video/x-matroska" => Some("mkv"),
        "video/x-msvideo" => Some("avi"),
        "video/mpeg" => Some("mpeg"),
        "video/ogg" => Some("ogv"),
        "video/x-ms-wmv" => Some("wmv"),
        _ => None,
    }
}

fn file_uri(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = text.strip_prefix("//") {
        return format!("file://{}", encode_path(rest));
    }
    let mut encoded = String::from("file://");
    if !text.starts_with('/') {
        encoded.push('/');
    }
    encoded.push_str(&encode_path(&text));
    encoded
}

fn encode_path(text: &str) -> String {
    let mut out = String::new();
    for (index, part) in text.split('/').enumerate() {
        if index > 0 {
            out.push('/');
        }
        for byte in part.bytes() {
            match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' => {
                    out.push(byte as char)
                }
                _ => out.push_str(&format!("%{byte:02X}")),
            }
        }
    }
    out
}

fn base64_decode(data: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = data.chars().filter(|ch| !ch.is_whitespace()).collect();
    if cleaned.is_empty() || cleaned.len() % 4 != 0 {
        return Err("The pasted file was not valid.".into());
    }
    let bytes = cleaned.as_bytes();
    let mut out = Vec::with_capacity(cleaned.len() / 4 * 3);
    let mut index = 0;
    while index < bytes.len() {
        let pad = usize::from(bytes[index + 2] == b'=') + usize::from(bytes[index + 3] == b'=');
        if bytes[index] == b'='
            || bytes[index + 1] == b'='
            || (pad == 2 && bytes[index + 2] != b'=')
        {
            return Err("The pasted file was not valid.".into());
        }
        let a = base64_value(bytes[index])?;
        let b = base64_value(bytes[index + 1])?;
        let c = if pad == 2 {
            0
        } else {
            base64_value(bytes[index + 2])?
        };
        let d = if pad >= 1 {
            0
        } else {
            base64_value(bytes[index + 3])?
        };
        let value =
            (u32::from(a) << 18) | (u32::from(b) << 12) | (u32::from(c) << 6) | u32::from(d);
        out.push((value >> 16) as u8);
        if pad < 2 {
            out.push((value >> 8) as u8);
        }
        if pad < 1 {
            out.push(value as u8);
        }
        index += 4;
    }
    Ok(out)
}

fn base64_value(byte: u8) -> Result<u8, String> {
    match byte {
        b'A'..=b'Z' => Ok(byte - b'A'),
        b'a'..=b'z' => Ok(byte - b'a' + 26),
        b'0'..=b'9' => Ok(byte - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err("The pasted file was not valid.".into()),
    }
}

pub fn prompt(app: &AppHandle, mut request: PromptRequest) -> Result<TurnResult, String> {
    validate_token(&request.agent, "agent")?;
    validate_token(&request.session, "session name")?;
    if !Path::new(&request.project).is_dir() {
        return Err(format!(
            "Project folder does not exist: {}",
            request.project
        ));
    }
    if request.prompt.trim().is_empty() && request.attachments.is_empty() {
        return Err("Type a prompt first.".into());
    }
    let root = Path::new(&request.project);
    let text =
        crate::agent_ignore::wrap_prompt(root, &crate::agent_rules::prepend(root, &request.prompt));
    request.prompt = prompt_payload(&text, &request.attachments)?;
    let mut record_id = request.record_id.clone();
    let (mut attempt, _) = run_turn(app, &request, record_id.as_deref(), false)?;
    if attempt.code == Some(4) && !attempt.cancelled {
        let _ = app.emit(
            "agent-log",
            AgentLog {
                turn_id: &request.turn_id,
                stream: "ce-ade",
                line: format!(
                    "No session {} was found. Creating it and retrying.",
                    request.session
                ),
            },
        );
        let session = ensure_session(app, &request.project, &request.agent, &request.session)?;
        record_id = Some(session.record_id);
        let (retry, _) = run_turn(app, &request, record_id.as_deref(), false)?;
        attempt = retry;
    }
    let status = status_for(attempt.code, attempt.cancelled);
    let message = match status {
        TurnStatus::Done | TurnStatus::Cancelled => None,
        TurnStatus::Usage => Some("acpx rejected the command line. This is a ce-ade bug.".into()),
        TurnStatus::Timeout => Some("The agent did not finish before the timeout.".into()),
        TurnStatus::NoSession => Some("acpx could not find or create the session.".into()),
        TurnStatus::PermissionDenied => {
            Some("Every permission request in this turn was denied.".into())
        }
        TurnStatus::Error => attempt
            .error
            .clone()
            .or_else(|| last_error_line(&attempt.stderr))
            .or_else(|| Some("The agent stopped with an error.".into())),
    };
    Ok(TurnResult {
        turn_id: request.turn_id,
        status,
        code: attempt.code,
        stop_reason: attempt.stop_reason,
        record_id,
        message,
        stderr: attempt.stderr,
        argv: attempt.argv,
    })
}

/// One reply from an agent, kept out of the chat transcript. Reads are allowed. Edits are not.
pub fn ask(
    app: &AppHandle,
    project: &str,
    agent: &str,
    model: Option<String>,
    thinking: Option<String>,
    timeout_secs: u32,
    prompt: &str,
) -> Result<String, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let request = PromptRequest {
        turn_id: format!("git-{nanos}"),
        project: project.to_string(),
        agent: agent.to_string(),
        session: "ce-ade-git".into(),
        record_id: None,
        prompt: prompt.to_string(),
        permission_mode: "approve-reads".into(),
        policy_json: String::new(),
        policy_override: None,
        model,
        thinking,
        timeout_secs,
        attachments: Vec::new(),
    };
    validate_token(&request.agent, "agent")?;
    if !Path::new(project).is_dir() {
        return Err(format!("Project folder does not exist: {project}"));
    }
    if request.prompt.trim().is_empty() {
        return Err("Nothing to send to the agent.".into());
    }
    let (mut attempt, mut reply) = run_turn(app, &request, None, true)?;
    if attempt.code == Some(4) && !attempt.cancelled {
        let session = ensure_session(app, project, &request.agent, &request.session)?;
        let (retry, retry_reply) = run_turn(app, &request, Some(&session.record_id), true)?;
        attempt = retry;
        reply = retry_reply;
    }
    let status = status_for(attempt.code, attempt.cancelled);
    if status != TurnStatus::Done {
        return Err(match status {
            TurnStatus::Usage => "acpx rejected the command line. This is a ce-ade bug.".into(),
            TurnStatus::Timeout => "The agent did not finish before the timeout.".into(),
            TurnStatus::NoSession => "acpx could not find or create the session.".into(),
            TurnStatus::PermissionDenied => "The agent was not allowed to continue.".into(),
            TurnStatus::Cancelled => "The agent was stopped.".into(),
            TurnStatus::Done => "The agent returned an empty reply.".into(),
            TurnStatus::Error => attempt
                .error
                .clone()
                .or_else(|| last_error_line(&attempt.stderr))
                .unwrap_or_else(|| "The agent stopped with an error.".into()),
        });
    }
    let reply = reply.trim().to_string();
    if reply.is_empty() {
        return Err("The agent returned an empty reply.".into());
    }
    Ok(reply)
}

pub fn stop_all() {
    let children: Vec<Arc<Mutex<Child>>> = running_lock()
        .values()
        .map(|entry| entry.child.clone())
        .collect();
    for child in children {
        let mut child = child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        stop_tree(&mut child);
        let _ = child.try_wait();
    }
}

/// Writes custom agents into `~/.acpx/config.json` under `agents`, keeping every other key.
/// acpx needs structured `argv` entries on Windows, so custom agents cannot be passed on the command line.
pub fn sync_custom_agents(custom: &[CustomAgent]) -> Result<(), String> {
    let home = crate::app_settings::default_settings_folder()
        .parent()
        .map(Path::to_path_buf)
        .ok_or("Could not find the home folder.")?;
    let path = home.join(".acpx").join("config.json");
    sync_config_file(&path, custom)
}

pub(crate) fn sync_config_file(path: &Path, custom: &[CustomAgent]) -> Result<(), String> {
    let mut root: Map<String, Value> = match std::fs::read_to_string(path) {
        Ok(text) if !text.trim().is_empty() => serde_json::from_str(&text)
            .map_err(|error| format!("{} is not valid JSON: {error}", path.display()))?,
        _ => Map::new(),
    };
    let managed_key = "_ceAdeManagedAgents";
    let previously: Vec<String> = root
        .get(managed_key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut agents = root
        .remove("agents")
        .and_then(|value| match value {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default();
    for name in &previously {
        agents.remove(name);
    }
    let mut managed = Vec::new();
    for agent in custom {
        if agent.name.is_empty() || agent.argv.is_empty() {
            continue;
        }
        agents.insert(
            agent.name.clone(),
            serde_json::json!({ "argv": agent.argv }),
        );
        managed.push(Value::String(agent.name.clone()));
    }
    if previously.is_empty() && managed.is_empty() {
        return Ok(());
    }
    root.insert("agents".into(), Value::Object(agents));
    if managed.is_empty() {
        root.remove(managed_key);
    } else {
        root.insert(managed_key.into(), Value::Array(managed));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let text =
        serde_json::to_string_pretty(&Value::Object(root)).map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(path, format!("{text}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::{
        AgentProcessState, PromptRequest, TurnStatus, error_message, find_record_id,
        permission_args, prompt_args, session_from, status_for, sync_config_file,
        write_session_title,
    };
    use crate::app_settings::{CustomAgent, McpPair, McpServer};
    use serde_json::{Value, json};

    fn request() -> PromptRequest {
        PromptRequest {
            turn_id: "t1".into(),
            project: "/repo".into(),
            agent: "codex".into(),
            session: "main".into(),
            record_id: Some("rec-1".into()),
            prompt: "hi".into(),
            permission_mode: "approve-reads".into(),
            policy_json: String::new(),
            policy_override: None,
            model: Some("gpt-5".into()),
            thinking: None,
            timeout_secs: 90,
            attachments: Vec::new(),
        }
    }

    #[test]
    fn assistant_text_comes_from_message_chunks() {
        let chunk = json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"feat: "}}}});
        let full = json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message","content":{"type":"text","text":"feat: add zoom"}}}});
        assert!(
            matches!(super::reply_piece(&chunk), Some(super::ReplyPiece::Chunk(text)) if text == "feat: ")
        );
        assert!(
            matches!(super::reply_piece(&full), Some(super::ReplyPiece::Full(text)) if text == "feat: add zoom")
        );
        assert!(super::reply_piece(&json!({"method":"session/update","params":{"update":{"sessionUpdate":"tool_call"}}})).is_none());
    }

    #[test]
    fn exit_codes_map_to_turn_states() {
        assert_eq!(status_for(Some(0), false), TurnStatus::Done);
        assert_eq!(status_for(Some(1), false), TurnStatus::Error);
        assert_eq!(status_for(Some(2), false), TurnStatus::Usage);
        assert_eq!(status_for(Some(3), false), TurnStatus::Timeout);
        assert_eq!(status_for(Some(4), false), TurnStatus::NoSession);
        assert_eq!(status_for(Some(5), false), TurnStatus::PermissionDenied);
        assert_eq!(status_for(Some(130), false), TurnStatus::Cancelled);
        assert_eq!(status_for(None, true), TurnStatus::Cancelled);
        assert_eq!(status_for(Some(1), true), TurnStatus::Cancelled);
        assert_eq!(status_for(None, false), TurnStatus::Error);
    }

    #[test]
    fn status_snapshots_map_onto_process_states() {
        let running = super::process_status_from(
            &json!({"action":"status_snapshot","status":"alive","uptime":"00:00:03"}),
        )
        .unwrap();
        assert_eq!(running.state, AgentProcessState::Running);
        assert_eq!(running.uptime.as_deref(), Some("00:00:03"));

        let dead = super::process_status_from(
            &json!({"status":"dead","exitCode":1,"summary":"queue owner unavailable"}),
        )
        .unwrap();
        assert_eq!(dead.state, AgentProcessState::Dead);
        assert_eq!(dead.exit_code, Some(1));
        assert_eq!(dead.summary.as_deref(), Some("queue owner unavailable"));

        let text =
            super::process_status_from(&Value::String("status: idle\nuptime: 00:01:00\n".into()))
                .unwrap();
        assert_eq!(text.state, AgentProcessState::Idle);
        assert_eq!(
            super::process_status_from(&Value::String("no-session".into()))
                .unwrap()
                .state,
            AgentProcessState::NoSession
        );
        assert!(super::process_status_from(&json!({"action":"status_snapshot"})).is_none());
    }

    #[test]
    fn the_prompt_command_reads_stdin_and_pins_the_record() {
        let request = request();
        let (permission, file) = permission_args(&request).unwrap();
        assert!(file.is_none());
        let args = prompt_args(&request, request.record_id.as_deref(), &permission, &[]);
        assert_eq!(
            args,
            [
                "--cwd",
                "/repo",
                "--format",
                "json",
                "--json-strict",
                "--approve-reads",
                "--model",
                "gpt-5",
                "--timeout",
                "90",
                "codex",
                "prompt",
                "-s",
                "main",
                "--expect-record",
                "rec-1",
                "--file",
                "-",
            ]
        );
    }

    #[test]
    fn mcp_config_is_placed_before_the_agent_and_keeps_stdio_and_http_shapes() {
        let request = request();
        let (permission, file) = permission_args(&request).unwrap();
        let mcp = ["--mcp-config".to_string(), "C:/mcp.json".to_string()];
        let args = prompt_args(&request, request.record_id.as_deref(), &permission, &mcp);
        let strict = args.iter().position(|arg| arg == "--json-strict").unwrap();
        let flag = args.iter().position(|arg| arg == "--mcp-config").unwrap();
        let agent = args.iter().position(|arg| arg == "codex").unwrap();
        assert!(strict < flag && flag < agent);
        assert_eq!(args[flag + 1], "C:/mcp.json");
        assert!(file.is_none());

        let servers = vec![
            McpServer {
                name: "local".into(),
                command: "node".into(),
                args: vec!["srv.js".into()],
                env: vec![McpPair {
                    name: "TOKEN".into(),
                    value: "secret".into(),
                }],
                ..McpServer::default()
            },
            McpServer {
                name: "remote".into(),
                transport: "http".into(),
                url: "https://example.com/mcp".into(),
                headers: vec![McpPair {
                    name: "Authorization".into(),
                    value: "Bearer x".into(),
                }],
                ..McpServer::default()
            },
        ];
        let document = super::mcp_document(&servers);
        assert_eq!(document["mcpServers"][0]["type"], "stdio");
        assert_eq!(document["mcpServers"][0]["command"], "node");
        assert_eq!(document["mcpServers"][0]["args"][0], "srv.js");
        assert_eq!(document["mcpServers"][0]["env"][0]["name"], "TOKEN");
        assert_eq!(document["mcpServers"][0]["env"][0]["value"], "secret");
        assert_eq!(document["mcpServers"][1]["type"], "http");
        assert_eq!(document["mcpServers"][1]["url"], "https://example.com/mcp");
        assert_eq!(
            document["mcpServers"][1]["headers"][0]["name"],
            "Authorization"
        );
        assert!(document["mcpServers"][0].get("url").is_none());
    }

    #[test]
    fn a_policy_override_is_written_to_a_file() {
        let mut request = request();
        request.policy_override = Some(r#"{"autoApprove":["edit"]}"#.into());
        let (permission, file) = permission_args(&request).unwrap();
        let file = file.unwrap();
        assert_eq!(permission[0], "--permission-policy");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            r#"{"autoApprove":["edit"]}"#
        );
        let _ = std::fs::remove_file(file);
        request.policy_override = Some("[1]".into());
        assert!(permission_args(&request).is_err());
    }

    #[test]
    fn ndjson_lines_parse_into_updates_and_results() {
        let lines = [
            r#"{"jsonrpc":"2.0","id":"req-1","method":"session/prompt","params":{"sessionId":"019c","prompt":[{"type":"text","text":"hi"}]}}"#,
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"019c","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hello"}}}}"#,
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"019c","update":{"sessionUpdate":"tool_call","toolCallId":"c1","title":"Read file","kind":"read","status":"pending"}}}"#,
            r#"{"jsonrpc":"2.0","id":"req-1","result":{"stopReason":"end_turn"}}"#,
        ];
        let parsed: Vec<Value> = lines
            .iter()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let update = &parsed[1]["params"]["update"];
        assert_eq!(update["sessionUpdate"], "agent_message_chunk");
        assert_eq!(update["content"]["text"], "Hello");
        assert_eq!(parsed[2]["params"]["update"]["kind"], "read");
        assert_eq!(parsed[3]["result"]["stopReason"], "end_turn");
        let failed = json!({"jsonrpc":"2.0","id":"req-1","error":{"code":-32603,"message":"Internal error","data":{"details":"quota exceeded"}}});
        assert_eq!(error_message(&failed).as_deref(), Some("quota exceeded"));
    }

    #[test]
    fn session_records_are_read_leniently() {
        let nested =
            json!({"action":"ensured","session":{"acpxRecordId":"abc","name":"main","cwd":"C:/p"}});
        assert_eq!(find_record_id(&nested).as_deref(), Some("abc"));
        let session = session_from(&json!({"acpxRecordId":"r1","name":"docs","cwd":"/p","closed":true,"lastUsedAt":"2026-01-01"})).unwrap();
        assert_eq!(session.record_id, "r1");
        assert!(session.closed);
        assert!(session_from(&json!({"name":"x"})).is_none());
    }

    #[test]
    fn custom_agents_merge_into_the_acpx_config() {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-acpx-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        std::fs::write(
            &path,
            r#"{"defaultAgent":"claude","agents":{"mine":{"argv":["x"]}}}"#,
        )
        .unwrap();
        let custom = vec![CustomAgent {
            name: "dev".into(),
            label: "Dev".into(),
            argv: vec!["node".into(), "srv.js".into()],
        }];
        sync_config_file(&path, &custom).unwrap();
        let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value["defaultAgent"], "claude");
        assert_eq!(value["agents"]["mine"]["argv"][0], "x");
        assert_eq!(value["agents"]["dev"]["argv"][1], "srv.js");
        sync_config_file(&path, &[]).unwrap();
        let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(value["agents"].get("dev").is_none());
        assert_eq!(value["agents"]["mine"]["argv"][0], "x");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_title_keeps_the_rest_of_the_record() {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-session-title-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("abc.json");
        std::fs::write(
            &path,
            r#"{"name":"main","cwd":"C:/p","title":null,"kept":1}"#,
        )
        .unwrap();
        write_session_title(&path, Some("Notes")).unwrap();
        let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value["title"], "Notes");
        assert_eq!(value["name"], "main");
        assert_eq!(value["kept"], 1);
        write_session_title(&path, None).unwrap();
        let value: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(value["title"].is_null());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_prompt_without_media_stays_plain_text() {
        assert_eq!(
            super::prompt_payload("look here", &[]).unwrap(),
            "look here"
        );
    }

    #[test]
    fn an_older_prompt_request_without_attachments_still_loads() {
        let parsed: PromptRequest = serde_json::from_value(json!({
            "turnId": "t",
            "project": "/repo",
            "agent": "codex",
            "session": "main",
            "prompt": "hi"
        }))
        .unwrap();
        assert!(parsed.attachments.is_empty());
    }

    #[test]
    fn images_are_embedded_and_videos_are_linked() {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-media-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let image = dir.join("shot.png");
        let video = dir.join("clip.mp4");
        std::fs::write(&image, [1, 2, 3]).unwrap();
        std::fs::write(&video, b"not-really-video").unwrap();
        let payload = super::prompt_payload(
            "what is this?",
            &[
                super::AgentAttachment {
                    name: "shot.png".into(),
                    mime: "image/png".into(),
                    kind: "image".into(),
                    path: image.display().to_string(),
                },
                super::AgentAttachment {
                    name: "clip.mp4".into(),
                    mime: "video/mp4".into(),
                    kind: "video".into(),
                    path: video.display().to_string(),
                },
            ],
        )
        .unwrap();
        let blocks: Vec<Value> = serde_json::from_str(&payload).unwrap();
        assert_eq!(blocks[0]["type"], "text");
        assert!(
            blocks[0]["text"]
                .as_str()
                .unwrap()
                .contains("what is this?")
        );
        assert!(
            blocks[0]["text"]
                .as_str()
                .unwrap()
                .contains("Attached video:")
        );
        assert_eq!(blocks[1]["type"], "image");
        assert_eq!(blocks[1]["mimeType"], "image/png");
        assert_eq!(blocks[1]["data"], "AQID");
        assert_eq!(blocks[2]["type"], "resource_link");
        assert_eq!(blocks[2]["name"], "clip.mp4");
        assert_eq!(blocks[2]["mimeType"], "video/mp4");
        assert!(blocks[2]["uri"].as_str().unwrap().starts_with("file:"));
        assert!(!payload.contains(&crate::files::base64_encode(b"not-really-video")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_attachment_is_refused() {
        let error = super::prompt_payload(
            "hi",
            &[super::AgentAttachment {
                name: "gone.png".into(),
                mime: "image/png".into(),
                kind: "image".into(),
                path: std::env::temp_dir()
                    .join("ce-ade-missing-shot.png")
                    .display()
                    .to_string(),
            }],
        )
        .unwrap_err();
        assert!(error.contains("gone.png"));
    }

    #[test]
    fn file_uris_escape_spaces_and_keep_the_drive() {
        assert_eq!(
            super::file_uri(std::path::Path::new(r"C:\Users\a b\clip.mp4")),
            "file:///C:/Users/a%20b/clip.mp4"
        );
    }

    #[test]
    fn pasted_media_is_saved_and_read_back() {
        let saved = super::save_media("Pasted image.png", "image/png", "AQID").unwrap();
        assert_eq!(std::fs::read(&saved.path).unwrap(), vec![1, 2, 3]);
        assert_eq!(saved.kind, "image");
        assert_eq!(saved.mime, "image/png");
        let _ = std::fs::remove_file(&saved.path);
    }
}
