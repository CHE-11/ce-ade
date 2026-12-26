//! Desktop adapter. Only verified read-only searches are eligible for review.
use super::*;
use crate::agent_runtime::{
    Client,
    lifecycle::Pool,
    turn::{self, Review, Scope, Thread},
};
use std::time::{Duration, Instant};

// Enable only after sandbox, tool and history parity checks. This switch
// is independent of model discovery and the rebuildable page cache.
pub(super) const CHAT_ENABLED: bool = false;

pub(crate) fn select(req: &PromptRequest, enabled: bool) -> bool {
    enabled
        && !req.turn_id.trim().is_empty()
        && !req.session.trim().is_empty()
        && !req.project.trim().is_empty()
        && req.agent == "codex"
        && req.work_mode.as_deref() == Some("simple")
        && req.permission_mode == "read-project-ask"
        && req.additional_projects.is_empty()
        && req.rule_paths.is_empty()
        && req.attachments.is_empty()
        && req.policy_override.is_none()
        && req.policy_json.is_empty()
        && req.always_ask.is_empty()
        && req.fast != Some(true)
        && [&req.record_id, &req.model, &req.thinking]
            .iter()
            .all(|v| v.as_deref().is_some_and(|s| !s.trim().is_empty()))
}

pub(super) fn eligible_record(req: &PromptRequest) -> Result<bool, String> {
    let id = req.record_id.as_deref().ok_or("Missing conversation.")?;
    let path = selected_record_path(&req.project, &req.agent, &req.session, id)?;
    let record = read_session_file(&path)?;
    // Never migrate an existing leftover transcript into a blank native thread.
    if record["closed"] == true || !record["messages"].as_array().is_some_and(Vec::is_empty) {
        return Ok(false);
    }
    Ok(true)
}

pub(crate) fn history(
    app: &AppHandle,
    project: &str,
    name: &str,
    id: &str,
    cursor: Option<&Value>,
    limit: Option<u32>,
) -> Result<Option<Value>, String> {
    let path = binding_path(app)?;
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    selected_record_path(project, "codex", name, id)?;
    crate::agent_runtime::bindings::history(&path, id, project, name, cursor, limit)
}

struct Input {
    stdin: std::process::ChildStdin,
    // Fields drop in declaration order. EOF precedes graceful child cleanup.
    _owner: crate::agent_cli::OwnedCatalogChild,
}
impl Write for Input {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.stdin.write(b)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.stdin.flush()
    }
}

type ChatPool = Pool<Scope, Thread<Input>>;
static CHATS: OnceLock<Result<Arc<ChatPool>, String>> = OnceLock::new();
static CHILDREN: Mutex<Option<Vec<std::sync::Weak<Mutex<Child>>>>> = Mutex::new(Some(Vec::new()));

pub(super) fn configure() {
    if let Some(Ok(pool)) = CHATS.get() {
        pool.configure(Duration::from_secs(
            CODEX_IDLE_SECS.load(Ordering::Relaxed).into(),
        ));
    }
}

pub(crate) fn shutdown() {
    let children = CHILDREN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .unwrap_or_default();
    if let Some(Ok(pool)) = CHATS.get() {
        pool.shutdown();
    }
    for child in children.into_iter().filter_map(|c| c.upgrade()) {
        crate::agent_cli::stop_catalog_child(&child);
    }
}

fn connect(project: &str, deadline: Instant) -> Result<Client<Input>, String> {
    let program = crate::agent_cli::codex_program().ok_or("Codex is unavailable.")?;
    let mut command = crate::agent_cli::cli_command(&program, &["app-server"]);
    command
        .current_dir(project)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut command);
    let (owner, stdin, stdout) = {
        let mut children = CHILDREN.lock().unwrap_or_else(|e| e.into_inner());
        let active = children.as_mut().ok_or("Codex is shutting down.")?;
        active.retain(|child| child.strong_count() > 0);
        prompt_stop::check()?;
        let owner = crate::agent_cli::OwnedCatalogChild(Arc::new(Mutex::new(
            command.spawn().map_err(|e| e.to_string())?,
        )));
        active.push(Arc::downgrade(&owner.0));
        let mut child = owner.0.lock().unwrap_or_else(|e| e.into_inner());
        let stdin = child.stdin.take().ok_or("Missing Codex input.")?;
        let stdout = child.stdout.take().ok_or("Missing Codex output.")?;
        drop(child);
        (owner, stdin, stdout)
    };
    Client::connect(
        Input {
            stdin,
            _owner: owner,
        },
        stdout,
        deadline,
    )
}

pub(super) fn run(app: &AppHandle, req: &PromptRequest, input: &str) -> Result<TurnResult, String> {
    let pool = CHATS
        .get_or_init(|| ChatPool::start(2))
        .as_ref()
        .map_err(Clone::clone)?;
    configure();
    let timeout = if req.timeout_secs == 0 {
        3600
    } else {
        req.timeout_secs
    };
    let deadline = Instant::now() + Duration::from_secs(timeout.into());
    let outcome = dispatch(
        app,
        req,
        pool,
        deadline,
        || connect(&req.project, deadline),
        input,
    )?;
    let cancelled = outcome == "cancelled";
    Ok(TurnResult {
        turn_id: req.turn_id.clone(),
        status: if cancelled {
            TurnStatus::Cancelled
        } else {
            TurnStatus::Done
        },
        code: Some(if cancelled { 130 } else { 0 }),
        stop_reason: Some(outcome),
        record_id: req.record_id.clone(),
        message: None,
        stderr: String::new(),
        argv: Vec::new(),
    })
}

fn review(app: &AppHandle, req: &PromptRequest, operation: Review<'_>, deadline: Instant) -> bool {
    let Review::Command { cwd, command, item } = operation else {
        // File requests carry no independently verifiable patch here.
        return false;
    };
    let call = json!({"kind":"execute","toolCallId":item,"title":command,
        "rawInput":{"cwd":cwd,"command":command}});
    if req.permission_mode != "read-project-ask"
        || cwd != req.project
        || protection::block(req, Some(&call)).is_some()
        || crate::agent_permissions::auto_decision(Some(app), &req.project, Some(&call), command)
            == crate::agent_permissions::AutoDecision::Deny
    {
        return false;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    {
        let mut pending = pending_permissions()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if pending.contains_key(&req.turn_id) {
            return false;
        }
        pending.insert(
            req.turn_id.clone(),
            PendingPermission {
                request_id: id.clone(),
                reply: PermissionReply::Native(tx),
                project: req.project.clone(),
                rule: crate::agent_permissions::rule_for(Some(&call), command),
            },
        );
    }
    let sent = crate::windows::emit_turn(
        app,
        &req.turn_id,
        "agent-permission-request",
        json!({"turnId":req.turn_id,"requestId":id,"toolCall":call,"prompt":command,"reason": super::policy::ask_flag(req, Some(&call))}),
    )
    .is_ok();
    while sent && !prompt_stop::stopped() && Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(answer) => return answer && !prompt_stop::stopped() && Instant::now() < deadline,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        }
    }
    let mut pending = pending_permissions()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if pending
        .get(&req.turn_id)
        .is_some_and(|p| p.request_id == id)
    {
        pending.remove(&req.turn_id);
    }
    false
}

pub(super) fn binding_path(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(if cfg!(debug_assertions) {
        "native-threads-dev.sqlite"
    } else {
        "native-threads.sqlite"
    }))
}

// A native dispatch error is always terminal.
pub(super) fn dispatch<W: Write + Send + 'static>(
    app: &AppHandle,
    req: &PromptRequest,
    pool: &Pool<Scope, Thread<W>>,
    deadline: Instant,
    connect: impl FnOnce() -> Result<Client<W>, String>,
    input: &str,
) -> Result<String, String> {
    prompt_stop::check()?;
    let record = req
        .record_id
        .as_deref()
        .ok_or("Missing selected conversation.")?;
    selected_record_path(&req.project, &req.agent, &req.session, record)?;
    let path = binding_path(app)?;
    fs::create_dir_all(path.parent().ok_or("Missing profile directory.")?)
        .map_err(|e| e.to_string())?;
    turn::dispatch(
        pool,
        &path,
        req,
        input,
        deadline,
        connect,
        prompt_stop::stopped,
        |message| {
            note_tool_events(&req.turn_id, &message);
            let _ = crate::windows::emit_turn(
                app,
                &req.turn_id,
                "agent-event",
                AgentEvent {
                    turn_id: &req.turn_id,
                    message,
                },
            );
        },
        |operation| review(app, req, operation, deadline),
    )
}

#[test]
fn native_selection_requires_explicit_compatible_scope() {
    let mut req:PromptRequest=serde_json::from_value(json!({"turnId":"t","project":"fixture","session":"s",
        "agent":"codex","workMode":"simple","permissionMode":"read-project-ask","model":"m","thinking":"low",
        "recordId":"r","prompt":"question"})).unwrap();
    assert!(!select(&req, false));
    assert!(select(&req, true));
    for mode in [
        "full-access",
        "deny-all",
        "edit-project-ask",
        "policy",
        "read-project-strict",
    ] {
        req.permission_mode = mode.into();
        assert!(!select(&req, true));
    }
    req.permission_mode = "read-project-ask".into();
    req.record_id = None;
    assert!(!select(&req, true));
}

#[test]
fn native_replies_require_both_ids_and_are_single_use() {
    let (tx, rx) = std::sync::mpsc::channel();
    let key = uuid::Uuid::new_v4().to_string();
    pending_permissions().lock().unwrap().insert(
        key.clone(),
        PendingPermission {
            request_id: "request".into(),
            reply: PermissionReply::Native(tx),
            project: "fixture".into(),
            rule: crate::agent_permissions::rule_for(None, "example"),
        },
    );
    assert!(respond_permission(Some(&key), "different", true, None).is_err());
    assert!(respond_permission(Some("wrong"), "request", true, None).is_err());
    assert!(rx.try_recv().is_err());
    respond_permission(Some(&key), "request", true, Some("once".into())).unwrap();
    assert!(rx.try_recv().unwrap());
    assert!(respond_permission(Some(&key), "request", true, None).is_err());
}
