//! Exercise the actual stdio servers, bridge, PTYs and frontend task pump.
//! The two provider turns are represented by local clients in the running registry.
use super::*;
use std::io::{BufRead, BufReader};
use std::sync::mpsc;
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};

struct Client {
    turn: String,
    input: std::process::ChildStdin,
    output: BufReader<std::process::ChildStdout>,
    next: usize,
}

impl Client {
    fn new(app: &AppHandle, project: &str, turn: &str) -> Self {
        // Read the same per-session file passed to the AgentChat provider.
        let args = mcp_args(app, project, "fixture", turn, None).unwrap();
        assert_eq!(args[0], "--mcp-config");
        let config: Value = serde_json::from_slice(&fs::read(&args[1]).unwrap()).unwrap();
        let server = config["mcpServers"].as_array().unwrap().iter()
            .find(|s| s["name"] == "tasks").expect("missing Tasks MCP");
        // The server is ce-ade itself, and this is the test program.
        let program = std::env::current_exe().unwrap().parent().unwrap().with_file_name(if cfg!(windows) { "ce-ade.exe" } else { "ce-ade" });
        let mut child = Command::new(program)
            .args(server["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap()))
            .envs(server["env"].as_array().unwrap().iter().map(|p| {
                (p["name"].as_str().unwrap(), p["value"].as_str().unwrap())
            }))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn().unwrap();
        let mut client = Self {
            turn: turn.into(),
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
            next: 0,
        };
        running_lock().insert(turn.into(), Running {
            #[cfg(windows)]
            pid: Some(child.id()),
            child: RunningChild::Process(Arc::new(Mutex::new(child))),
            cancelled: false,
            project: project.into(),
            agent: "fixture".into(),
            session: turn.into(),
            task_tool_seen_at: None,
            task_usage: Arc::new(()),
        });
        client.rpc("initialize", json!({"protocolVersion":"2024-11-05","capabilities":{}}));
        let list = client.rpc("tools/list", json!({}));
        for name in ["stop_task", "close_task"] {
            assert!(list["tools"].as_array().unwrap().iter().any(|tool|
                tool["name"] == name && tool["inputSchema"]["required"] == json!(["name","runId"])));
        }
        client
    }

    fn rpc(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let message = json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params});
        writeln!(self.input, "{message}").unwrap();
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], self.next);
        reply["result"].clone()
    }

    fn call(&mut self, name: &str, args: Value) -> Value {
        let result = self.rpc("tools/call", json!({"name":name,"arguments":args}));
        assert_ne!(result["isError"], true, "{name}: {result}");
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    fn blocked(&mut self, name: &str, args: Value, reason: &str) {
        let result = self.rpc("tools/call", json!({"name":name,"arguments":args}));
        assert_eq!(result["isError"], true, "{result}");
        assert!(result["content"][0]["text"].as_str().unwrap().contains(reason), "{result}");
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let entry = running_lock().remove(&self.turn).unwrap();
        if let RunningChild::Process(child) = entry.child {
            let mut child = child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn tabs(app: &AppHandle, expected: &[u64]) {
    let (tx, rx) = mpsc::channel();
    app.once("fixture-tabs", move |event| {
        tx.send(serde_json::from_str::<Vec<u64>>(event.payload()).unwrap()).unwrap();
    });
    app.emit_to("main", "fixture-query", ()).unwrap();
    let mut actual = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    actual.sort();
    assert_eq!(actual, expected);
}

fn port(run: &Value) -> u16 {
    assert_eq!(run["ready"], true, "{run}");
    run["log"].as_array().unwrap().iter().find_map(|line|
        line.as_str()?.split_once("fixture listening ")?.1.trim().parse().ok()
    ).expect("missing listener port")
}

fn assert_closed(port: u16) {
    assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err(), "orphan on {port}");
}

fn live_chat(app: &AppHandle, project: &str) {
    use crate::tasks;
    tasks::run_ui(app, project, "Failure", None).unwrap();
    tasks::wait_for_agent(project, "Failure", Duration::from_secs(20));
    tasks::run_ui(app, project, "Service", None).unwrap();
    tasks::wait_for_agent(project, "Service", Duration::from_secs(20));
    let snapshot = |name: &str| tasks::snapshots(project).into_iter().find(|r| r.name == name).unwrap();
    let failed = snapshot("Failure");
    let service = snapshot("Service");
    assert_eq!(failed.state, "failed");
    assert!(service.ready);
    let listener = port(&json!({"ready":true,"log":tasks::log_lines(project, "Service")}));
    tabs(app, &[failed.run_id, service.run_id]);
    let (tx, rx) = mpsc::channel();
    app.once("fixture-chat-result", move |event| {
        let _ = tx.send(event.payload().to_owned());
    });
    app.emit_to("main", "fixture-chat", project).unwrap();
    let result = rx.recv_timeout(Duration::from_secs(210)).expect("AgentChat timed out");
    assert_eq!(result, r#""done""#);
    assert_eq!(snapshot("Service").run_id, service.run_id);
    assert!(snapshot("Service").stopped);
    assert_eq!(snapshot("Failure").run_id, failed.run_id);
    tabs(app, &[service.run_id]);
    assert_closed(listener);
    eprintln!("Fresh Codex chat stopped the service, kept its tab and dismissed the failed tab.");
}

fn exercise(app: &AppHandle, profile: &Path) {
    let mut projects = Vec::new();
    for name in ["first", "second"] {
        let project = profile.join(name);
        fs::create_dir_all(project.join(".ce-ade")).unwrap();
        fs::write(project.join(".ce-ade/tasks.yml"), r#"Service:
  command: "node service.cjs"
  isBackground: true
  readyPattern: "fixture listening [0-9]+"
Failure:
  command: "exit 7"
"#).unwrap();
        fs::write(project.join("service.cjs"), r#"
const server = require("node:net").createServer(c => c.end());
server.listen(0, "127.0.0.1", () => console.log("fixture listening " + server.address().port));
setTimeout(() => process.exit(1), 240000);
"#).unwrap();
        projects.push(project.display().to_string());
    }
    let project = &projects[0];
    if std::env::var("CE_ADE_TASK_LIVE").as_deref() == Ok("1") {
        return live_chat(app, project);
    }
    let mut a = Client::new(app, project, "a");
    let mut b = Client::new(app, project, "b");
    crate::tasks::run_ui(app, project, "Service", None).unwrap();
    let status = a.call("task_status", json!({"name":"Service","waitSeconds":20}));
    let id = status["runId"].as_u64().unwrap();
    let target = json!({"name":"Service","runId":id});
    let service = b.call("run_task", json!({"name":"Service"}));
    let first_port = port(&service);
    assert_eq!(service["otherAgentCount"], 1);
    for tool in ["stop_task", "close_task"] {
        a.blocked(tool, target.clone(), "Another agent");
    }
    a.blocked("run_task", json!({"name":"Service","restartRunId":id}), "Another agent");
    drop(b);
    let stopped = a.call("stop_task", target.clone());
    assert_eq!(stopped["stopped"], true);
    assert!(stopped["log"].to_string().contains("fixture listening"));
    assert_closed(first_port);
    tabs(app, &[id]);
    let (send, recv) = mpsc::channel();
    app.once("fixture-output", move |e| { send.send(e.payload().to_owned()).unwrap(); });
    app.emit_to("main", "fixture-read", id).unwrap();
    assert!(recv.recv_timeout(Duration::from_secs(5)).unwrap().contains("fixture listening"));
    assert_eq!(a.call("close_task", target.clone())["closed"], true);
    tabs(app, &[]);
    eprintln!("Shared stop/close/restart blocked, turn released, manual run stopped with log and tab retained.");

    let fresh = a.call("run_task", json!({"name":"Service"}));
    let live = fresh["runId"].as_u64().unwrap();
    let live_port = port(&fresh);
    assert_ne!(live, id);
    a.blocked("close_task", target, "changed");
    let copy = a.call("run_task", json!({"name":"Service","parallel":true}));
    let copy_port = port(&copy);
    let mut other = Client::new(app, &projects[1], "other");
    let sibling = other.call("run_task", json!({"name":"Service"}));
    let sibling_port = port(&sibling);
    let sibling_id = sibling["runId"].as_u64().unwrap();
    // Move terminal focus to project B before cleanup requests arrive for A.
    let (tx, rx) = mpsc::channel();
    app.once("fixture-selected", move |e| { tx.send(e.payload().to_owned()).unwrap(); });
    app.emit_to("main", "fixture-switch", sibling_id).unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), "true");
    a.call("close_task", json!({"name":copy["name"],"runId":copy["runId"]}));
    assert_closed(copy_port);
    tabs(app, &[live, sibling_id]);
    TcpStream::connect((Ipv4Addr::LOCALHOST, live_port)).unwrap();
    a.call("close_task", json!({"name":"Service","runId":live}));
    assert_closed(live_port);
    tabs(app, &[sibling_id]);
    let (tx, rx) = mpsc::channel();
    app.once("fixture-active", move |e| { tx.send(e.payload().to_owned()).unwrap(); });
    app.emit_to("main", "fixture-check-selection", ()).unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), sibling_id.to_string());
    TcpStream::connect((Ipv4Addr::LOCALHOST, sibling_port)).unwrap();
    other.call("close_task", json!({"name":"Service","runId":sibling_id}));
    assert_closed(sibling_port);
    let failed = a.call("run_task", json!({"name":"Failure"}));
    assert_eq!(failed["state"], "failed", "{failed}");
    tabs(app, &[failed["runId"].as_u64().unwrap()]);
    for _ in 0..2 {
        a.call("close_task", json!({"name":"Failure","runId":failed["runId"]}));
    }
    tabs(app, &[]);
    eprintln!("Fresh run, stale ID, parallel copy, isolated projects, failed and repeated closure passed. All ports closed.");
}

#[test]
#[ignore = "run with node scripts/test-task-cleanup.mjs in an isolated Windows profile"]
fn cleanup() {
    let profile = PathBuf::from(std::env::var_os("CE_ADE_TASK_TEST").unwrap());
    assert!(crate::app_settings::state_folder().starts_with(&profile));
    let bundle = fs::read(profile.join("fixture.js")).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().build.dev_url = None;
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(profile.clone()), data: Some(profile.clone()),
            local_data: Some(profile.clone()), cache: Some(profile.clone()), log: Some(profile.clone()),
        }));
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default().any_thread()
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            crate::terminal_open, crate::terminal_write, crate::agent_session_new,
            crate::agent_prompt, crate::agent_session_close
        ])
        .register_uri_scheme_protocol("fixture", move |_, request| {
            let (mime, body) = if request.uri().path() == "/fixture.js" {
                ("application/javascript", bundle.clone())
            } else {
                ("text/html", br#"<!doctype html><title>Task fixture</title><script>window.onerror=m=>document.title='Failed '+m</script><script src="/fixture.js"></script>"#.to_vec())
            };
            tauri::http::Response::builder().header("Content-Type", mime).body(body).unwrap()
        })
        .setup(move |app| {
            crate::task_bridge::start(app.handle().clone())?;
            let (ready, wait) = mpsc::channel();
            app.listen("fixture-ready", move |_| { let _ = ready.send(()); });
            // A Knowledge window runs the task pump too. It must not claim main's terminals.
            let failures = Arc::new(Mutex::new(Vec::new()));
            for label in ["workspace-knowledge-1", "main"] {
                let failures = failures.clone();
                WebviewWindowBuilder::new(app,label,WebviewUrl::CustomProtocol("fixture://localhost/".parse()?))
                    .visible(false)
                    .on_document_title_changed(move |_, title| if title.starts_with("Failed") {
                        eprintln!("{label}: {title}");
                        failures.lock().unwrap().push(format!("{label}: {title}"));
                    })
                    .build()?;
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    for _ in 0..2 {
                        wait.recv_timeout(Duration::from_secs(15)).expect("task pump failed to mount");
                    }
                    exercise(&handle, &profile);
                    let failures = failures.lock().unwrap();
                    assert!(failures.is_empty(), "{failures:?}");
                }));
                crate::terminal::close_all();
                let _ = tx.send(result);
                handle.exit(0);
            });
            Ok(())
        }).build(context).unwrap();
    app.run_return(|_, _| {});
    if let Err(error) = rx.recv().unwrap() { std::panic::resume_unwind(error); }
}
