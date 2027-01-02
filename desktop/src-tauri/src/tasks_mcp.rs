//! The tasks MCP: runs a project's `.ce-ade/tasks.yml` for an agent. The window owns the tasks, so
//! this process only forwards each call to it.
use std::io::{BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};

use crate::mcp_stdio::{self, ServerMeta};

pub const MCP_FLAG: &str = "--ce-ade-tasks-mcp";
pub(crate) const BRIDGE: &str = "CE_ADE_TASKS_BRIDGE";
pub(crate) const PROJECT: &str = "CE_ADE_PROJECT";
pub(crate) const SESSION: &str = "CE_ADE_TASK_SESSION";
/// The window can wait for the user to approve a new command.
const ANSWER: Duration = Duration::from_secs(300);
/// JavaScript clients cannot hold a larger whole number.
const MAX_ID: f64 = 9_007_199_254_740_991.0;

const INSTRUCTIONS: &str = r##"This project keeps ce-ade settings in a .ce-ade folder at the project root:
- .ce-ade/tasks.yml: named shell tasks. These tools run, stop, and read them.
- .ce-ade/mcp.json: MCP servers for this project, as { "mcpServers": { "<name>": { "command", "args", "env" } or { "url", "headers" } } }.
- .ce-ade/rules/*.mdc: rules sent ahead of every prompt.
Use list_tasks, then run_task, instead of starting the same command in a shell. run_task waits up to 20 seconds for completion or background readiness. A running or starting result is not completion: call task_status with name, runId, and waitSeconds: 20 until it completes, fails, is cancelled, or a concrete blocker prevents further waiting. Read task_log after completion before reporting the outcome. An empty log or null exitCode is not success. If runId changes, report that the original run was replaced. Keep the user informed during long waits. A task such as "Run Dev" starts the development server; leave it running after readiness.
Attach with run_task before using an existing service. Inspect task_status and task_log before cleanup. Respect shared and required services. Use exact name and runId with stop_task to keep output or close_task to stop and dismiss a tab. Verify status afterward.
To add or change a task, edit .ce-ade/tasks.yml yourself. Its keys follow VS Code tasks.json; call tasks_schema for the full reference before writing one. ce-ade reloads the file when it is saved. After editing, call list_tasks: its "warnings" list names keys or dependencies that were ignored, so fix those. Use run_task with command for a visible temporary task without editing the file."##;

const SCHEMA: &str = r##".ce-ade/tasks.yml is a YAML map. Put named commands under Tasks (up to 40 tasks, names compared without case). Flat task maps also work.
Optional Groups maps group names to settings. A group's color supplies the default task color. groupInTaskbar defaults to true for a shared status bar menu. Use false for separate buttons. Set group on each member task.
The value is a command string, or a map with these keys (all optional except that a task needs command or dependsOn):

command: shell command. Several lines allowed. Runs in PowerShell on Windows, the login shell elsewhere.
args: list of extra arguments added after command. Arguments with spaces are quoted.
color: hex dot color, #rgb, #rrggbb or #rrggbbaa. Defaults to the group color or #8fbce1.
detail: short description shown under the name.
group: kind such as build or test, or { kind: build, isDefault: true }. The panel lists tasks under one heading per kind.
showInPanel: false keeps it out of the Tasks panel. It can still run as a dependency; true or omitted shows it.
showInStatusBar: false keeps it off the status bar (aliases: show_in_taskbar, showInTaskbar, statusBar, options.statusbar.hide).
dependsOn: task name or list of names that run first.
dependsOrder: parallel (default, start all at once) or sequence (one after another; a failure stops the chain).
isBackground: true for long-running tasks such as dev servers. Dependents wait until it is ready, not until it exits.
readyPattern: regex. A task is ready once a line of its output matches. Also read from problemMatcher.background.endsPattern.
mcpServer: MCP server name this task starts. startsMcp: true marks the task as the one that starts the project's local MCP. mcp is an alias.
options.cwd: working directory. Relative paths start at the project folder.
options.env: map of environment variables.
presentation.group: tasks with the same group open side by side in one split terminal. Parallel dependencies share a group automatically.
presentation.reveal: select the task tab in a visible Terminal always (default), on failure (silent), or never.
presentation.focus: true requests tab selection in a visible Terminal even when reveal is not always.
presentation.close: true closes the terminal when the task exits with code 0.
windows / osx / linux: map of the keys above that replace them on that platform.

Variables in command, args, options.cwd and options.env: ${workspaceFolder}, ${workspaceFolderBasename}, ${pathSeparator}, ${env:NAME}.
A bad value falls back to its default and is reported in list_tasks warnings; it never rejects the file. Unknown and circular dependencies are dropped.

Example:
Groups:
  Build:
    color: "#cef413"
    groupInTaskbar: true
Tasks:
  "Dev All":
    dependsOn: ["Run Dev", "Watch Types"]
    detail: "App and type checker, side by side"
  "Run Dev":
    command: "pnpm dev"
    group: Build
    isBackground: true
    readyPattern: "ready in \\d+"
  "Watch Types":
    command: "pnpm exec tsc --noEmit --watch"
    group: Build
    options:
      cwd: "${workspaceFolder}/frontend"
    showInPanel: false"##;

fn tools() -> Value {
    json!([
        {
            "name": "list_tasks",
            "description": "Tasks declared in this project's .ce-ade/tasks.yml, including whether each one is running, its group, and the tasks it depends on (dependsOn, run in dependsOrder). Also returns warnings for keys or dependencies the file got wrong.",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "tasks_schema",
            "description": "Reference for writing .ce-ade/tasks.yml: every key, its values, variables, and an example. Read it before adding or changing a task.",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "run_task",
            "description": "Start a fresh run after any exit, or attach if still active. Runs without opening the Terminal panel. For a new temporary task, supply a unique name and command for the user to approve. Waits up to 20 seconds for exit or background readiness. If still running, keep waiting with task_status using its runId; read task_log for the final output.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Saved or temporary task name."},
                    "parallel": {
                        "type": "boolean",
                        "description": "Start a saved task in a separate terminal without stopping existing runs. Check task_status first for conflicts. Use the returned name for status, logs, restart and stop. Incompatible with command and restartRunId."
                    },
                    "restartRunId": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Check canRestart first. Only to intentionally stop and replace a stuck or active run. Pass its current runId. Omit after exit."
                    },
                    "reveal": {"type": "boolean", "description": "Request selection of the task tab if Terminal is already visible."},
                    "command": {"type": "string", "minLength": 1, "description": "New temporary task only. Runs in the project root. Prefer existing tasks."}
                },
                "required": ["name"]
            }
        },
        {
            "name": "stop_task",
            "description": "Stop this run and keep its terminal output. Check task_status and task_log first. Use the exact name and runId. Leave shared or required services running.",
            "inputSchema": {
                "type": "object",
                "properties": {"name": {"type": "string"}, "runId": {"type": "integer", "minimum": 1}},
                "required": ["name", "runId"],
                "additionalProperties": false
            }
        },
        {
            "name": "close_task",
            "description": "Stop this run if active, then dismiss its terminal. Also closes finished tabs. Check task_status and task_log first. Use the exact name and runId. Leave shared or required services running.",
            "inputSchema": {
                "type": "object",
                "properties": {"name": {"type": "string"}, "runId": {"type": "integer", "minimum": 1}},
                "required": ["name", "runId"],
                "additionalProperties": false
            }
        },
        {
            "name": "task_status",
            "description": "Inspect canStop, canClose, canRestart and otherAgentCount before cleanup. A positive wait registers use for this turn. Omit name to inspect project task terminals, including terminalId, sourceTask for parallel copies, state, runId, exit code and error. With name and waitSeconds, wait for completion or background readiness. Pass runId to detect replacement. Continue waiting while running or starting, then read task_log.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Task name. Omit to return every task."},
                    "runId": {"type": "integer", "description": "Run identifier returned by run_task."},
                    "waitSeconds": {"type": "integer", "minimum": 0, "maximum": 30, "description": "Bounded wait, up to 30 seconds."}
                }
            }
        },
        {
            "name": "task_log",
            "description": "Read recent output. After exit, reading your own unshared run dismisses its terminal tab and keeps its log available.",
            "inputSchema": {"type": "object", "properties": {"name": {"type": "string", "description": "Task name from tasks.yml."}}, "required": ["name"]}
        }
    ])
}

struct Bridge {
    /// The window writes this file again with a new port and token when it starts.
    file: String,
    project: String,
    session: String,
}

pub fn serve() {
    let read = |name: &str| std::env::var(name).unwrap_or_default();
    let bridge = Bridge { file: read(BRIDGE), project: read(PROJECT), session: read(SESSION) };
    let mut input = BufReader::new(std::io::stdin().lock());
    let _ = run(&mut input, Arc::new(Mutex::new(std::io::stdout())), Arc::new(bridge));
}

/// Every call has a thread of its own, because one can wait for 30 seconds while others are asked.
fn run(input: &mut impl std::io::BufRead, out: Arc<Mutex<impl Write + Send + 'static>>, bridge: Arc<Bridge>) -> std::io::Result<()> {
    while let Some((frame, framing)) = mcp_stdio::read_frame(input)? {
        let Ok(message) = serde_json::from_slice::<Value>(&frame) else { continue };
        let (out, bridge) = (out.clone(), bridge.clone());
        let answer = move || {
            let meta = ServerMeta { name: "tasks", version: env!("CARGO_PKG_VERSION"), instructions: INSTRUCTIONS };
            if let Some(reply) = mcp_stdio::dispatch(&message, &meta, &tools, &|name, args| bridge.tool(name, args)) {
                // A closed pipe ends the read loop too.
                let _ = mcp_stdio::write_frame(&mut *out.lock().unwrap_or_else(|error| error.into_inner()), &reply, framing);
            }
        };
        std::thread::Builder::new().name("ce-ade-task-call".into()).spawn(answer)?;
    }
    Ok(())
}

/// A whole number above zero, also when it is written as `7.0`.
fn run_id(value: &Value) -> Option<u64> {
    value.as_f64().filter(|id| id.fract() == 0.0 && (1.0..=MAX_ID).contains(id)).map(|id| id as u64)
}

fn encode(value: &str) -> String {
    value.bytes().map(|byte| match byte {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (byte as char).to_string(),
        _ => format!("%{byte:02X}"),
    }).collect()
}

fn pretty(value: Value) -> Result<Value, String> {
    serde_json::to_string_pretty(&value).map(Value::String).map_err(|error| error.to_string())
}

impl Bridge {
    fn tool(&self, name: &str, args: &Value) -> Result<Value, String> {
        let task = args["name"].as_str().unwrap_or_default();
        let project = encode(&self.project);
        match name {
            "tasks_schema" => Ok(json!(SCHEMA)),
            "task_status" if !task.is_empty() => {
                let wait = args["waitSeconds"].as_f64().unwrap_or(0.0).clamp(0.0, 30.0) as u64;
                let run = run_id(&args["runId"]).map(|id| format!("&runId={id}")).unwrap_or_default();
                let mut listed = self.call(&format!("/tasks?project={project}&name={}&waitSeconds={wait}{run}", encode(task)), None)?;
                let found = listed["tasks"].as_array_mut().and_then(|tasks| tasks.iter_mut().find(|row| row["name"] == task));
                pretty(found.ok_or_else(|| format!("No task named \"{task}\" in .ce-ade/tasks.yml."))?.take())
            }
            "list_tasks" | "task_status" => pretty(self.call(&format!("/tasks?project={project}"), None)?),
            "run_task" => {
                let restart = &args["restartRunId"];
                if !restart.is_null() && run_id(restart).is_none() {
                    return Err("Pass a positive restartRunId from task_status.".into());
                }
                let mut body = json!({"name": task, "reveal": args["reveal"] == true});
                for (key, value) in [("parallel", args["parallel"].clone()), ("command", args["command"].clone()), ("restartRunId", json!(run_id(restart)))] {
                    if !value.is_null() {
                        body[key] = value;
                    }
                }
                pretty(self.call("/tasks/run", Some(body))?)
            }
            "stop_task" | "close_task" => {
                let Some(id) = run_id(&args["runId"]).filter(|_| !task.trim().is_empty()) else {
                    return Err("Use task_status to get the current name and positive runId.".into());
                };
                pretty(self.call(if name == "stop_task" { "/tasks/stop" } else { "/tasks/close" }, Some(json!({"name": task, "runId": id})))?)
            }
            "task_log" => pretty(self.call(&format!("/tasks/log?project={project}&name={}", encode(task)), None)?),
            other => Err(format!("Unknown tool {other}.")),
        }
    }

    fn call(&self, path: &str, body: Option<Value>) -> Result<Value, String> {
        if self.file.is_empty() || self.project.is_empty() {
            return Err("ce-ade did not configure the tasks bridge.".into());
        }
        let file: Value = std::fs::read(&self.file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or("The tasks bridge file cannot be read.")?;
        let port = file["port"].as_u64().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0);
        let (Some(port), Some(token)) = (port, file["token"].as_str().filter(|token| !token.is_empty())) else {
            return Err("The tasks bridge file is missing a port or token.".into());
        };
        if [token, &self.session].iter().any(|value| value.contains(['\r', '\n'])) {
            return Err("The tasks bridge is not configured correctly.".into());
        }
        let (method, body) = match body {
            Some(mut body) => {
                body["project"] = json!(self.project);
                ("POST", body.to_string())
            }
            None => ("GET", String::new()),
        };
        // The window has the terminals. An agent can keep running while it is closed.
        let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(2))
            .map_err(|_| "Tasks need the ce-ade window. Open ce-ade, then try again.".to_owned())?;
        let failed = |error: std::io::Error| format!("The ce-ade window did not answer: {error}");
        stream.set_read_timeout(Some(ANSWER)).map_err(failed)?;
        stream.set_write_timeout(Some(Duration::from_secs(5))).map_err(failed)?;
        let request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nx-ce-ade-session: {}\r\nx-ce-ade-mcp-pid: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.session, std::process::id(), body.len());
        stream.write_all(request.as_bytes()).map_err(failed)?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).map_err(failed)?;
        let (head, body) = answer.split_once("\r\n\r\n").ok_or("The ce-ade window did not answer.")?;
        let status = head.split_whitespace().nth(1).unwrap_or("0");
        let value = if body.trim().is_empty() { json!({}) } else { serde_json::from_str(body).map_err(|_| "The ce-ade window sent an answer that cannot be read.")? };
        if !status.starts_with('2') {
            return Err(value["error"].as_str().map_or_else(|| format!("Tasks bridge returned {status}."), str::to_owned));
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::Instant;

    /// A window that answers each path with `answer` and reports what it was sent.
    fn window(answer: fn(&str) -> (u16, Value)) -> (tempfile::TempDir, Arc<Bridge>, Receiver<(String, String)>) {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("bridge.json");
        std::fs::write(&file, json!({"port": listener.local_addr().unwrap().port(), "token": "secret"}).to_string()).unwrap();
        let (sender, seen) = channel();
        std::thread::spawn(move || for stream in listener.incoming() {
            let (mut stream, sender) = (stream.unwrap(), sender.clone());
            std::thread::spawn(move || {
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap();
                let text = String::from_utf8_lossy(&buffer[..read]).into_owned();
                let path = text.split_whitespace().nth(1).unwrap().to_owned();
                assert!(text.contains("Authorization: Bearer secret\r\n") && text.contains("x-ce-ade-session: chat-a\r\n"));
                let (status, body) = answer(&path);
                sender.send((path, text.split_once("\r\n\r\n").unwrap().1.to_owned())).unwrap();
                let _ = write!(stream, "HTTP/1.1 {status} X\r\nConnection: close\r\n\r\n{body}");
            });
        });
        let bridge = Bridge { file: file.display().to_string(), project: "C:/my repo".into(), session: "chat-a".into() };
        (dir, Arc::new(bridge), seen)
    }

    fn value(result: Result<Value, String>) -> Value {
        serde_json::from_str(result.unwrap().as_str().unwrap()).unwrap()
    }

    #[test]
    fn calls_reach_the_window_with_exactly_what_was_asked() {
        let (_dir, bridge, seen) = window(|path| match path {
            "/tasks/close" => (400, json!({"error": "Another agent is using this task."})),
            _ => (200, json!({"tasks": [{"name": "Check"}, {"name": "Check #8", "runId": 9}]})),
        });
        let sent = |name: &str, args: Value| {
            let result = bridge.tool(name, &args);
            let (path, body) = seen.recv_timeout(Duration::from_secs(5)).unwrap();
            (result, path, serde_json::from_str::<Value>(&body).unwrap_or_default())
        };
        let (found, path, _) = sent("task_status", json!({"name": "Check #8", "runId": 9.0, "waitSeconds": 100}));
        assert_eq!(value(found)["runId"], 9);
        assert_eq!(path, "/tasks?project=C%3A%2Fmy%20repo&name=Check%20%238&waitSeconds=30&runId=9");
        assert!(sent("task_status", json!({"name": "Gone"})).0.unwrap_err().contains("No task named"));
        assert_eq!(sent("run_task", json!({"name": "Check", "restartRunId": 7, "reveal": true})).2, json!({"project": "C:/my repo", "name": "Check", "restartRunId": 7, "reveal": true}));
        assert_eq!(sent("run_task", json!({"name": "Check", "parallel": true})).2, json!({"project": "C:/my repo", "name": "Check", "parallel": true, "reveal": false}));
        assert_eq!(sent("close_task", json!({"name": "Check", "runId": 7})).0.unwrap_err(), "Another agent is using this task.");
        for run in [json!(null), json!(0), json!(-1), json!(1.5), json!("9")] {
            assert!(bridge.tool("stop_task", &json!({"name": "Check", "runId": run})).unwrap_err().contains("runId"));
        }
        assert!(bridge.tool("run_task", &json!({"name": "Check", "restartRunId": 0})).is_err());
    }

    #[test]
    fn a_waiting_call_does_not_hold_up_the_others() {
        let (_dir, bridge, _seen) = window(|path| {
            if path.contains("Slow") { std::thread::sleep(Duration::from_millis(600)); }
            (200, json!({"tasks": [{"name": "Slow"}], "lines": []}))
        });
        struct Out(std::sync::mpsc::Sender<Vec<u8>>);
        impl Write for Out {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> { self.0.send(bytes.to_vec()).unwrap(); Ok(bytes.len()) }
            fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
        }
        let call = |id: u32, name: &str, args: Value| format!("{}\n", json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {"name": name, "arguments": args}}));
        let input = call(1, "task_status", json!({"name": "Slow", "waitSeconds": 1})) + "not json\n" + &call(2, "task_log", json!({"name": "x"}));
        let (sender, out) = channel();
        let begun = Instant::now();
        run(&mut input.as_bytes(), Arc::new(Mutex::new(Out(sender))), bridge).unwrap();
        let replies: Vec<Value> = out.iter().filter(|bytes| bytes != b"\n").map(|bytes| serde_json::from_slice(&bytes).unwrap()).collect();
        assert_eq!(replies.iter().map(|reply| reply["id"].as_u64().unwrap()).collect::<Vec<_>>(), [2, 1]);
        assert!(begun.elapsed() < Duration::from_secs(5) && replies.iter().all(|reply| reply["result"]["isError"] == false));
    }

    #[test]
    fn a_closed_window_is_named_as_the_reason() {
        let (dir, bridge, _) = window(|_| (200, json!({})));
        let closed = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        std::fs::write(dir.path().join("bridge.json"), json!({"port": closed, "token": "secret"}).to_string()).unwrap();
        assert!(bridge.tool("list_tasks", &json!({})).unwrap_err().contains("Open ce-ade"));
        assert!(bridge.tool("tasks_schema", &json!({})).unwrap().as_str().unwrap().contains(r"${workspaceFolder}/frontend"));
    }
}
