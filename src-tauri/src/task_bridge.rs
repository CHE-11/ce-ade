//! Loopback control for the tasks MCP.
//!
//! The agent receives a stdio server generated from `.ce-ade/tasks.yml`. That
//! process calls back here, and this process runs and records the tasks.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Listener};

use crate::app_settings::{self, McpPair, McpServer};

const FIRST_PORT: u16 = 47341;
const PORT_ATTEMPTS: u16 = 10;
const MAX_REQUEST_BYTES: usize = 64 * 1024;
const SCRIPT: &str = include_str!("../../mcp/tasks-mcp.mjs");

static READY: AtomicBool = AtomicBool::new(false);

pub fn start(app: AppHandle) -> Result<(), String> {
    let token = random_token();
    let mut last_error = String::from("no port was free");
    for offset in 0..PORT_ATTEMPTS {
        let port = FIRST_PORT + offset;
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            Ok(listener) => {
                write_bridge_file(port, &token)?;
                write_script()?;
                READY.store(true, Ordering::SeqCst);
                std::thread::Builder::new()
                    .name("ce-ade-tasks".into())
                    .spawn(move || accept_loop(listener, app, token))
                    .map_err(|error| error.to_string())?;
                return Ok(());
            }
            Err(error) => last_error = error.to_string(),
        }
    }
    Err(format!("Couldn't open the tasks MCP port: {last_error}"))
}

/// The stdio server to append for one project, including projects without saved tasks.
pub fn server(project: &str, session: &str) -> Option<McpServer> {
    if !READY.load(Ordering::SeqCst) || !bridge_file().is_file() || !script_path().is_file() {
        return None;
    }
    if crate::project_ade::load(project).ok()?.tasks_error.is_some() {
        return None;
    }
    let command = node_command()?;
    Some(McpServer {
        id: "tasks".into(),
        name: "tasks".into(),
        enabled: true,
        transport: "stdio".into(),
        command,
        args: vec![script_path().display().to_string()],
        env: vec![
            pair("CE_ADE_TASKS_BRIDGE", &bridge_file().display().to_string()),
            pair("CE_ADE_PROJECT", project),
            pair("CE_ADE_TASK_SESSION", session),
        ],
        url: String::new(),
        headers: Vec::new(),
    })
}

fn pair(name: &str, value: &str) -> McpPair {
    McpPair {
        name: name.to_string(),
        value: value.to_string(),
    }
}

fn node_command() -> Option<String> {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let mut command = std::process::Command::new(name);
    command
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
        .status()
        .ok()
        .filter(|status| status.success())
        .map(|_| name.to_string())
}

fn state_dir() -> PathBuf {
    app_settings::state_folder()
}

fn bridge_file() -> PathBuf {
    state_dir().join("tasks-mcp.json")
}

fn script_path() -> PathBuf {
    state_dir().join("tasks-mcp.mjs")
}

fn write_bridge_file(port: u16, token: &str) -> Result<(), String> {
    let path = bridge_file();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(&json!({
        "port": port,
        "token": token,
        "pid": std::process::id(),
    }))
    .map_err(|error| error.to_string())?;
    std::fs::write(&path, bytes).map_err(|error| error.to_string())
}

fn write_script() -> Result<(), String> {
    let path = script_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    std::fs::write(&path, SCRIPT).map_err(|error| error.to_string())
}

fn accept_loop(listener: TcpListener, app: AppHandle, token: String) {
    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        let app = app.clone();
        let token = token.clone();
        let _ = std::thread::Builder::new()
            .name("ce-ade-tasks-conn".into())
            .spawn(move || {
                let _ = serve_client(stream, &app, &token);
            });
    }
}

fn serve_client(mut stream: TcpStream, app: &AppHandle, token: &str) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let loopback = stream
        .peer_addr()
        .map(|addr| addr.ip().is_loopback())
        .unwrap_or(false);
    if !loopback {
        return write_json(&mut stream, 403, r#"{"error":"forbidden"}"#);
    }
    let raw = read_request(&mut stream)?;
    let (status, body) = route(&raw, app, token);
    write_json(&mut stream, status, &body)
}

fn read_request(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        if buf.len() > MAX_REQUEST_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
        let read = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        buf.extend_from_slice(&chunk[..read]);
        if let Some(end) = buf.windows(4).position(|window| window == b"\r\n\r\n") {
            let header = String::from_utf8_lossy(&buf[..end]);
            let length = content_length(&header);
            let total = end + 4 + length;
            while buf.len() < total {
                if buf.len() > MAX_REQUEST_BYTES {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "request too large",
                    ));
                }
                let read = stream.read(&mut chunk)?;
                if read == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..read]);
            }
            break;
        }
    }
    String::from_utf8(buf)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
}

fn content_length(header: &str) -> usize {
    header
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.eq_ignore_ascii_case("content-length") {
                value.trim().parse().ok()
            } else {
                None
            }
        })
        .unwrap_or(0)
}

fn route(raw: &str, app: &AppHandle, token: &str) -> (u16, String) {
    let Some((head, body)) = raw.split_once("\r\n\r\n") else {
        return (400, r#"{"error":"bad request"}"#.into());
    };
    let mut lines = head.split("\r\n");
    let Some(request) = lines.next() else {
        return (400, r#"{"error":"bad request"}"#.into());
    };
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut authorization = "";
    let mut session = "";
    #[cfg(windows)]
    let mut mcp_pid = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("authorization") {
            authorization = value.trim();
        } else if name.eq_ignore_ascii_case("x-ce-ade-session") {
            session = value.trim();
        } else if name.eq_ignore_ascii_case("x-ce-ade-mcp-pid") {
            #[cfg(windows)]
            { mcp_pid = value.trim().parse::<u32>().ok(); }
        }
    }
    if !bearer_matches(authorization, token) {
        return (401, r#"{"error":"unauthorized"}"#.into());
    }
    let posted = if method == "POST" {
        parse_object(body)
    } else {
        None
    };
    let project = query_value(query, "project").or_else(|| {
        posted.as_ref().and_then(|value| {
            value
                .get("project")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
    });
    let Some(project) = project else {
        return (400, r#"{"error":"project is required"}"#.into());
    };
    #[cfg(windows)]
    if let Some(pid) = mcp_pid {
        crate::usage::note_tasks_mcp(pid, &project);
    }
    let caller = crate::agents::task_caller(&project, session);
    if method == "GET" && path == "/tasks" {
        if let Some(name) = query_value(query, "name") {
            let expected = query_value(query, "runId").and_then(|value| value.parse::<u64>().ok());
            let current = crate::tasks::snapshots(&project).into_iter().find(|run| run.name == name);
            if expected.is_none() || current.as_ref().map(|run| run.run_id) == expected {
                let seconds = query_value(query, "waitSeconds").and_then(|value| value.parse::<u64>().ok()).unwrap_or(0).min(30);
                if seconds > 0 {
                    if let Some(run) = current.filter(|r| r.running && !r.stopped && r.state != "restarting") {
                        let Some(caller) = caller.as_ref() else { return inactive_session() };
                        if let Err(error) = crate::tasks::attach_agent(&project, &name, Some(run.run_id), caller) {
                            return (400, json!({"error": error}).to_string());
                        }
                    }
                    crate::tasks::wait_for_agent(&project, &name, Duration::from_secs(seconds));
                }
            }
        }
    }
    match (method, path) {
        ("GET", "/tasks") => match crate::project_ade::load(&project) {
            Ok(mut files) => {
                if let Some(error) = files.tasks_error {
                    return (400, json!({ "error": error }).to_string());
                }
                crate::tasks::append_temporary(&project, &mut files.tasks);
                let runs = crate::tasks::snapshots(&project);
                let tasks: Vec<Value> = files
                    .tasks
                    .into_iter()
                    .map(|task| {
                        let run = runs.iter().find(|run| run.name == task.name);
                        crate::tasks::with_usage(&project, &task.name, caller.as_ref(), json!({
                            "name": task.name,
                            "terminalId": run.and_then(|run| run.terminal_id),
                            "sourceTask": run.and_then(|run| run.source.as_deref()),
                            "runId": run.map(|run| run.run_id),
                            "state": run.map_or("unknown", |run| run.state),
                            "stopped": run.is_some_and(|run| run.stopped),
                            "command": task.command,
                            "detail": task.detail,
                            "group": task.group,
                            "dependsOn": task.depends_on,
                            "dependsOrder": task.depends_order,
                            "isBackground": task.is_background,
                            "readyPattern": task.ready_pattern,
                            "mcpServer": task.mcp_server,
                            "ready": run.is_some_and(|run| run.ready),
                            "running": run.is_some_and(|run| run.running),
                            "exitCode": run.and_then(|run| run.exit_code),
                            "error": run.and_then(|run| run.error.clone()),
                            "urls": run.map(|run| run.urls.clone()).unwrap_or_default(),
                        }))
                    })
                    .collect();
                (
                    200,
                    json!({ "tasks": tasks, "warnings": files.tasks_warnings }).to_string(),
                )
            }
            Err(error) => (400, json!({ "error": error }).to_string()),
        },
        ("GET", "/tasks/log") => {
            let Some(name) = query_value(query, "name") else {
                return (400, r#"{"error":"name is required"}"#.into());
            };
            let (lines, tab) = crate::tasks::agent_log(&project, &name, caller.as_ref());
            if let Some((id, terminal)) = tab {
                // Only remove the finished tab. Preserve logs and never stop dependencies.
                let _ = dismiss(app, &project, &name, id, Some(terminal));
            }
            (200, json!({ "name": name, "lines": lines }).to_string())
        }
        ("POST", "/tasks/run" | "/tasks/stop" | "/tasks/close") => {
            let Some(caller) = caller else { return inactive_session() };
            action(app, &project, &posted, path, &caller)
        }
        _ => (404, r#"{"error":"not found"}"#.into()),
    }
}

fn inactive_session() -> (u16, String) {
    (403, json!({"error": "No unique active agent turn. Reconnect the Tasks MCP in a new chat."}).to_string())
}

fn dismiss(app: &AppHandle, project: &str, name: &str, id: u64, terminal: Option<u64>) -> Result<(), String> {
    let reply = format!("task-dismiss-{}", random_token());
    let (tx, rx) = std::sync::mpsc::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(event.payload() == "true");
    });
    let target = crate::windows::target(app).map(|w| w.label().to_owned()).unwrap_or_default();
    let sent = app.emit_to(target, "task-dismiss", json!({
        "project": project, "name": name, "runId": id, "terminalId": terminal, "reply": reply
    }));
    let result = sent.map_err(|e| e.to_string()).and_then(|_| {
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(true) => Ok(()),
            Ok(false) => Err("Terminal identity changed. Check task_status.".into()),
            Err(_) => Err("Shutdown complete but terminal removal was not confirmed.".into()),
        }
    });
    app.unlisten(listener);
    result
}

fn cleanup_id(posted: &Option<Value>) -> Option<u64> {
    posted.as_ref()?.get("runId")?.as_u64().filter(|id| *id > 0 && *id <= 9_007_199_254_740_991)
}

#[test]
fn task_cleanup_requires_a_positive_exact_run_id() {
    assert_eq!(cleanup_id(&None), None);
    for bad in [json!({}), json!({"runId":0}), json!({"runId":"1"}), json!({"runId":1.2})] {
        assert_eq!(cleanup_id(&Some(bad)), None);
    }
    assert_eq!(cleanup_id(&Some(json!({"runId":42}))), Some(42));
}

fn action(app: &AppHandle, project: &str, posted: &Option<Value>, path: &str, caller: &crate::tasks::Caller) -> (u16, String) {
    let run = path == "/tasks/run";
    let close = path == "/tasks/close";
    let expected = cleanup_id(posted);
    let Some(name) = posted
        .as_ref()
        .and_then(|value| value.get("name"))
        .and_then(Value::as_str)
    else {
        return (400, r#"{"error":"name is required"}"#.into());
    };
    let result = if run {
        let command = posted.as_ref().and_then(|body| body.get("command")).and_then(Value::as_str);
        let reveal = posted.as_ref().and_then(|body| body.get("reveal")).and_then(Value::as_bool).unwrap_or(false);
        let restart = posted.as_ref().and_then(|body| body.get("restartRunId")).and_then(Value::as_u64);
        let parallel = posted.as_ref().and_then(|body| body.get("parallel")).and_then(Value::as_bool).unwrap_or(false);
        if parallel && (command.is_some() || restart.is_some()) {
            return (400, json!({"error": "Use parallel without command or restartRunId."}).to_string());
        }
        if parallel {
            crate::tasks::run_parallel(app, project, name, reveal, caller)
        } else {
            crate::tasks::run_agent(app, project, name, command, reveal, restart, caller).map(|()| name.to_owned())
        }
    } else {
        let Some(id) = expected else {
            return (400, json!({"error":"Pass the current positive runId from task_status."}).to_string());
        };
        crate::tasks::cleanup(project, name, id, caller).and_then(|terminal| {
            if close { dismiss(app, project, name, id, terminal)?; }
            Ok(name.to_owned())
        })
    };
    match result {
        Ok(name) => {
            let name = name.as_str();
            if run {
                crate::tasks::wait_for_agent(project, name, Duration::from_secs(20));
            }
            let snapshot = crate::tasks::snapshots(project)
                .into_iter()
                .find(|run| run.name == name);
            if !run && snapshot.as_ref().map(|r| r.run_id) != expected {
                return (400, json!({"error":"Run changed during cleanup. Check task_status."}).to_string());
            }
            (
                200,
                crate::tasks::with_usage(project, name, Some(caller), json!({
                    "name": name,
                    "closed": close,
                    "terminalId": snapshot.as_ref().and_then(|run| run.terminal_id),
                    "sourceTask": snapshot.as_ref().and_then(|run| run.source.as_deref()),
                    "runId": snapshot.as_ref().map(|run| run.run_id),
                    "state": snapshot.as_ref().map_or("unknown", |run| run.state),
                    "running": snapshot.as_ref().is_some_and(|run| run.running),
                    "stopped": snapshot.as_ref().is_some_and(|run| run.stopped),
                    "ready": snapshot.as_ref().is_some_and(|run| run.ready),
                    "exitCode": snapshot.as_ref().and_then(|run| run.exit_code),
                    "error": snapshot.as_ref().and_then(|run| run.error.clone()),
                    "urls": snapshot.as_ref().map(|run| run.urls.clone()).unwrap_or_default(),
                    "log": crate::tasks::log_lines(project, name).into_iter().rev().take(20).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>(),
                }))
                .to_string(),
            )
        }
        Err(error) => (400, json!({ "error": error }).to_string()),
    }
}

fn parse_object(body: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(body.trim()).ok()?;
    value.as_object().is_some().then_some(value)
}

fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then(|| decode(value))
    })
}

fn decode(value: &str) -> String {
    let mut out = Vec::new();
    let bytes = value.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(
                std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or(""),
                16,
            ) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        if bytes[index] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[index]);
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn bearer_matches(value: &str, token: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    let presented = rest.trim();
    if presented.len() != token.len() {
        return false;
    }
    presented
        .bytes()
        .zip(token.bytes())
        .fold(0u8, |diff, (left, right)| diff | (left ^ right))
        == 0
}

fn write_json(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    fill_random(&mut bytes);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn fill_random(bytes: &mut [u8]) {
    #[cfg(windows)]
    {
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
        }
        let ok = unsafe { SystemFunction036(bytes.as_mut_ptr(), bytes.len() as u32) };
        if ok != 0 {
            return;
        }
    }
    #[cfg(unix)]
    {
        if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
            use std::io::Read;
            if file.read_exact(bytes).is_ok() {
                return;
            }
        }
    }
    let mut state = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or(1);
    for byte in bytes {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        *byte = state as u8;
    }
}
