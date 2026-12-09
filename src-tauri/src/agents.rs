use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter};

use crate::app_settings::CustomAgent;

const STDERR_LIMIT: usize = 64 * 1024;
const CANCEL_GRACE: Duration = Duration::from_secs(8);
const QUERY_TIMEOUT: Duration = Duration::from_secs(180);
pub const BUILTIN_AGENTS: &[&str] = &["codex", "claude", "gemini", "copilot", "cursor", "opencode", "pi", "openclaw"];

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
    #[serde(default)]
    pub timeout_secs: u32,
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
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '/' | ':' | '@'));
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
        .or_else(|| error.get("message").and_then(Value::as_str).map(str::to_string))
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
        if cfg!(windows) { text.to_lowercase() } else { text }
    };
    clean(left) == clean(right)
}

pub(crate) fn session_from(value: &Value) -> Option<AgentSession> {
    let record_id = find_record_id(value).or_else(|| string_field(value, &["id"]))?;
    Some(AgentSession {
        record_id,
        name: string_field(value, &["name", "sessionName"]).unwrap_or_default(),
        cwd: string_field(value, &["cwd", "absoluteCwd"]).unwrap_or_default(),
        closed: value.get("closed").and_then(Value::as_bool).unwrap_or(false),
        last_used_at: string_field(value, &["lastUsedAt", "updatedAt", "lastPromptAt", "createdAt"]),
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
    args.extend([agent.to_string(), "sessions".into(), "list".into(), "--local".into()]);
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
        .filter(|session| !session.closed && (session.cwd.is_empty() || same_dir(&session.cwd, project)))
        .collect();
    sessions.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    Ok(sessions)
}

fn session_command(project: &str, agent: &str, verb: &str, name: &str) -> Result<AgentSession, String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let mut args = base_args(project, true);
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
    let mut session = session_from(&value).ok_or_else(|| "acpx did not return a session id.".to_string())?;
    if session.name.is_empty() {
        session.name = name.to_string();
    }
    if session.cwd.is_empty() {
        session.cwd = project.to_string();
    }
    Ok(session)
}

pub fn ensure_session(project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    session_command(project, agent, "ensure", name)
}

pub fn new_session(project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    session_command(project, agent, "new", name)
}

pub fn close_session(project: &str, agent: &str, name: &str) -> Result<(), String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let mut args = base_args(project, true);
    args.extend([agent.to_string(), "sessions".into(), "close".into(), name.to_string()]);
    let output = run(project, &args)?;
    if output.code == Some(0) {
        Ok(())
    } else {
        Err(failure(&output))
    }
}

pub fn session_history(project: &str, agent: &str, name: &str, limit: u32) -> Result<Value, String> {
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

fn control(project: &str, agent: &str, session: &str, tail: &[&str]) -> Result<Value, String> {
    validate_token(agent, "agent")?;
    validate_token(session, "session name")?;
    let mut args = base_args(project, true);
    args.push(agent.to_string());
    args.extend(tail.iter().map(|part| part.to_string()));
    args.push("-s".into());
    args.push(session.to_string());
    let output = run(project, &args)?;
    if output.code != Some(0) {
        return Err(failure(&output));
    }
    Ok(parse_json_document(&output.stdout).unwrap_or_else(|| Value::String(output.stdout.trim().to_string())))
}

pub fn set_model(project: &str, agent: &str, session: &str, model: &str) -> Result<Value, String> {
    validate_token(model, "model")?;
    control(project, agent, session, &["set", "model", model])
}

pub fn set_mode(project: &str, agent: &str, session: &str, mode: &str) -> Result<Value, String> {
    validate_token(mode, "mode")?;
    control(project, agent, session, &["set-mode", mode])
}

pub fn status(project: &str, agent: &str, session: &str) -> Result<Value, String> {
    control(project, agent, session, &["status"])
}

/// Sends a cooperative cancel, then stops the local process if it is still running after a grace period.
pub fn cancel(project: &str, agent: &str, session: &str, turn_id: Option<&str>) -> Result<(), String> {
    if let Some(turn_id) = turn_id {
        if let Some(entry) = running_lock().get_mut(turn_id) {
            entry.cancelled = true;
        }
    }
    let result = control(project, agent, session, &["cancel"]).map(|_| ());
    if let Some(turn_id) = turn_id.map(str::to_string) {
        let child = running_lock().get(&turn_id).map(|entry| entry.child.clone());
        if let Some(child) = child {
            std::thread::spawn(move || {
                std::thread::sleep(CANCEL_GRACE);
                if running_lock().contains_key(&turn_id) {
                    let mut child = child.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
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
        .or_else(|| (request.permission_mode == "policy").then(|| request.policy_json.trim().to_string()))
        .filter(|value| !value.is_empty());
    if let Some(policy) = policy {
        serde_json::from_str::<Map<String, Value>>(&policy)
            .map_err(|error| format!("The permission policy is not a JSON object: {error}"))?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!("ce-ade-policy-{}-{nanos}.json", std::process::id()));
        std::fs::write(&path, policy).map_err(|error| format!("Could not write the permission policy: {error}"))?;
        let mut args = vec!["--permission-policy".to_string(), path.display().to_string()];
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

pub(crate) fn prompt_args(request: &PromptRequest, record_id: Option<&str>, permission: &[String]) -> Vec<String> {
    let mut args = base_args(&request.project, true);
    args.extend(permission.iter().cloned());
    if let Some(model) = request.model.as_deref().filter(|model| !model.trim().is_empty()) {
        args.push("--model".into());
        args.push(model.trim().to_string());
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

fn run_turn(app: &AppHandle, request: &PromptRequest, record_id: Option<&str>) -> Result<Attempt, String> {
    let runner = acpx()?;
    let (permission, policy_file) = permission_args(request)?;
    let args = prompt_args(request, record_id, &permission);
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
    let err_thread = std::thread::spawn(move || {
        let mut collected = String::new();
        if let Some(stderr) = stderr {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = err_app.emit(
                    "agent-log",
                    AgentLog {
                        turn_id: &err_turn,
                        stream: "stderr",
                        line: line.clone(),
                    },
                );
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
                    let _ = app.emit(
                        "agent-event",
                        AgentEvent {
                            turn_id: &request.turn_id,
                            message,
                        },
                    );
                }
                Err(_) => {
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

    let status = {
        let mut guard = child.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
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
    Ok(Attempt {
        code: status.code(),
        stop_reason,
        error,
        stderr,
        argv,
        cancelled,
    })
}

pub fn prompt(app: &AppHandle, request: PromptRequest) -> Result<TurnResult, String> {
    validate_token(&request.agent, "agent")?;
    validate_token(&request.session, "session name")?;
    if !Path::new(&request.project).is_dir() {
        return Err(format!("Project folder does not exist: {}", request.project));
    }
    if request.prompt.trim().is_empty() {
        return Err("Type a prompt first.".into());
    }
    let mut record_id = request.record_id.clone();
    let mut attempt = run_turn(app, &request, record_id.as_deref())?;
    if attempt.code == Some(4) && !attempt.cancelled {
        let _ = app.emit(
            "agent-log",
            AgentLog {
                turn_id: &request.turn_id,
                stream: "ce-ade",
                line: format!("No session {} was found. Creating it and retrying.", request.session),
            },
        );
        let session = ensure_session(&request.project, &request.agent, &request.session)?;
        record_id = Some(session.record_id);
        attempt = run_turn(app, &request, record_id.as_deref())?;
    }
    let status = status_for(attempt.code, attempt.cancelled);
    let message = match status {
        TurnStatus::Done | TurnStatus::Cancelled => None,
        TurnStatus::Usage => Some("acpx rejected the command line. This is a ce-ade bug.".into()),
        TurnStatus::Timeout => Some("The agent did not finish before the timeout.".into()),
        TurnStatus::NoSession => Some("acpx could not find or create the session.".into()),
        TurnStatus::PermissionDenied => Some("Every permission request in this turn was denied.".into()),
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

pub fn stop_all() {
    let children: Vec<Arc<Mutex<Child>>> = running_lock().values().map(|entry| entry.child.clone()).collect();
    for child in children {
        let mut child = child.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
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
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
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
        agents.insert(agent.name.clone(), serde_json::json!({ "argv": agent.argv }));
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
        std::fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(&Value::Object(root)).map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(path, format!("{text}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::{
        PromptRequest, TurnStatus, error_message, find_record_id, permission_args, prompt_args,
        session_from, status_for, sync_config_file,
    };
    use crate::app_settings::CustomAgent;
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
            timeout_secs: 90,
        }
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
    fn the_prompt_command_reads_stdin_and_pins_the_record() {
        let request = request();
        let (permission, file) = permission_args(&request).unwrap();
        assert!(file.is_none());
        let args = prompt_args(&request, request.record_id.as_deref(), &permission);
        assert_eq!(
            args,
            [
                "--cwd", "/repo", "--format", "json", "--json-strict", "--approve-reads", "--model", "gpt-5",
                "--timeout", "90", "codex", "prompt", "-s", "main", "--expect-record", "rec-1", "--file", "-",
            ]
        );
    }

    #[test]
    fn a_policy_override_is_written_to_a_file() {
        let mut request = request();
        request.policy_override = Some(r#"{"autoApprove":["edit"]}"#.into());
        let (permission, file) = permission_args(&request).unwrap();
        let file = file.unwrap();
        assert_eq!(permission[0], "--permission-policy");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"autoApprove":["edit"]}"#);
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
        let parsed: Vec<Value> = lines.iter().map(|line| serde_json::from_str(line).unwrap()).collect();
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
        let nested = json!({"action":"ensured","session":{"acpxRecordId":"abc","name":"main","cwd":"C:/p"}});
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
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        std::fs::write(&path, r#"{"defaultAgent":"claude","agents":{"mine":{"argv":["x"]}}}"#).unwrap();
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
}
