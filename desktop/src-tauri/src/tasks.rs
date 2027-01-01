//! Runs and stops the tasks declared in `<project>/.ce-ade/tasks.yml`.
//!
//! A task with `dependsOn` runs its dependencies first, in parallel or in
//! sequence. A dependency counts as done when it exits cleanly, or when a
//! background task prints a line that matches its ready pattern.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::app_settings::PermissionRule;
use crate::project_ade::{self, ProjectTask, project_key};

/// Processes, not counting compound tasks that only wait on their dependencies.
const MAX_RUNNING: usize = 16;
const MAX_LOG_LINES: usize = 400;
const MAX_LINE: usize = 4000;
const POLL: Duration = Duration::from_millis(150);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(60 * 60);

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

struct PendingTaskApproval {
    app: Option<AppHandle>,
    turn_id: Option<String>,
    project: String,
    agent: Option<String>,
    session: Option<String>,
    rule: PermissionRule,
    sender: Sender<Result<bool, String>>,
}

fn pending_approvals() -> &'static Mutex<HashMap<String, PendingTaskApproval>> {
    static APPROVALS: OnceLock<Mutex<HashMap<String, PendingTaskApproval>>> = OnceLock::new();
    APPROVALS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn has_pending_approval(request_id: &str) -> bool {
    pending_approvals()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(request_id)
}

pub fn respond_approval(
    request_id: &str,
    allow: bool,
    decision: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<(), String> {
    let choice = decision.unwrap_or(if allow { "once" } else { "deny" });
    let allow_final = matches!(choice, "once" | "alwaysProject" | "alwaysAny" | "allowTurn" | "allowChat")
        || (choice != "deny" && choice != "never" && allow);
    let mut approvals = pending_approvals()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let pending = approvals
        .get(request_id)
        .ok_or_else(|| "That permission request is no longer active.".to_string())?;
    if matches!(choice, "alwaysProject" | "alwaysAny" | "never") {
        let host = app.or(pending.app.as_ref());
        crate::agent_permissions::remember(host, &pending.project, &pending.rule, choice)?;
    }
    if choice == "allowTurn" {
        if let Some(turn_id) = pending.turn_id.as_deref() {
            crate::agents::note_allow_all_turn(turn_id);
        }
    } else if choice == "allowChat" {
        if let Some(turn_id) = pending.turn_id.as_deref() {
            crate::agents::note_allow_all_turn(turn_id);
        }
        if let (Some(agent), Some(session)) = (pending.agent.as_deref(), pending.session.as_deref()) {
            crate::agents::note_allow_all_chat(&pending.project, agent, session);
        }
    }
    let pending = approvals
        .remove(request_id)
        .expect("checked pending approval");
    drop(approvals);
    if let Some(host) = app.or(pending.app.as_ref()) {
        let _ = host.emit("agent-permission-cleared", json!({ "requestId": request_id }));
    }
    let _ = pending.sender.send(Ok(allow_final));
    Ok(())
}

pub fn cancel_approvals_for_turn(turn_id: &str) {
    cancel_approvals(|item| item.turn_id.as_deref() == Some(turn_id));
}

fn cancel_approvals(matches: impl Fn(&PendingTaskApproval) -> bool) {
    let removed: Vec<(String, PendingTaskApproval)> = {
        let mut approvals = pending_approvals()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let ids: Vec<String> = approvals
            .iter()
            .filter(|(_, item)| matches(item))
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| approvals.remove(&id).map(|item| (id, item)))
            .collect()
    };
    for (id, pending) in removed {
        if let Some(host) = &pending.app {
            let _ = host.emit("agent-permission-cleared", json!({ "requestId": id }));
        }
        let _ = pending
            .sender
            .send(Err("Terminal command approval was cancelled.".into()));
    }
}

pub fn cancel_all_approvals() {
    let removed: Vec<(String, PendingTaskApproval)> = {
        let mut approvals = pending_approvals()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        approvals.drain().collect()
    };
    for (id, pending) in removed {
        if let Some(host) = &pending.app {
            let _ = host.emit("agent-permission-cleared", json!({ "requestId": id }));
        }
        let _ = pending
            .sender
            .send(Err("Terminal command approval was cancelled.".into()));
    }
}

fn request_task_approval(app: &AppHandle, project: &str, task: &ProjectTask) -> Result<(), String> {
    let tool_call = json!({
        "kind": "execute",
        "title": format!("Run terminal task: {}", task.name),
        "rawInput": {
            "command": task.command,
            "cwd": task.cwd,
            "taskName": task.name,
        },
    });
    match crate::agent_permissions::auto_decision(Some(app), project, Some(&tool_call), &task.command) {
        crate::agent_permissions::AutoDecision::Allow => return Ok(()),
        crate::agent_permissions::AutoDecision::Deny => return Err("Terminal command declined.".into()),
        crate::agent_permissions::AutoDecision::Ask => {}
    }

    let routed = crate::agents::resolve_task_turn(project);
    let turn_id = routed.as_ref().map(|(turn_id, _, _)| turn_id.clone());
    let agent = routed.as_ref().map(|(_, agent, _)| agent.clone());
    let session = routed.as_ref().map(|(_, _, session)| session.clone());
    if crate::agents::allow_all_active(turn_id.as_deref(), project, agent.as_deref(), session.as_deref()) {
        return Ok(());
    }
    let rule = crate::agent_permissions::rule_for(Some(&tool_call), &task.command);
    let request_id = format!("task-perm-{}", NEXT_GENERATION.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::channel();
    pending_approvals()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(
            request_id.clone(),
            PendingTaskApproval {
                app: Some(app.clone()),
                turn_id: turn_id.clone(),
                project: project.to_string(),
                agent: agent.clone(),
                session: session.clone(),
                rule,
                sender: tx,
            },
        );

    if let Err(error) = app.emit(
        "agent-permission-request",
        json!({
            "turnId": turn_id,
            "requestId": request_id,
            "project": project,
            "agent": agent,
            "session": session,
            "source": "task",
            "toolCall": tool_call,
            "prompt": "Run this agent command in the built-in terminal?",
            "reason": "Terminal task",
        }),
    ) {
        pending_approvals()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&request_id);
        return Err(error.to_string());
    }

    match rx.recv_timeout(APPROVAL_TIMEOUT) {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err("Terminal command declined.".into()),
        Ok(Err(reason)) => Err(reason),
        Err(_) => {
            pending_approvals()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&request_id);
            let _ = app.emit("agent-permission-cleared", json!({ "requestId": request_id }));
            Err("Timed out waiting for terminal command approval.".into())
        }
    }
}

#[derive(Default)]
struct Log {
    project_id: Option<String>,
    starter: Option<Caller>,
    users: Vec<Caller>,
    tab_id: Option<u64>,
    /// Window asked to open this run's terminal.
    window: Option<String>,
    app: Option<AppHandle>,
    project: String,
    restarting: bool,
    draining: bool,
    command_done: bool,
    graph: u64,
    group: String,
    focus: bool,
    temporary: Option<ProjectTask>,
    source: Option<String>,
    name: String,
    generation: u64,
    lines: VecDeque<String>,
    running: bool,
    stopped: bool,
    exit_code: Option<i32>,
    error: Option<String>,
    terminal_id: Option<u64>,
    process_started: bool,
    background: bool,
    ready_pattern: Option<Regex>,
    /// A background task matched its ready pattern, or a compound task finished its dependencies.
    ready: bool,
    compound: bool,
    /// Dependencies of this run, and whether this run started them (stop leaves the others alone).
    children: Vec<Dependency>,
    /// Localhost URLs discovered in task output.
    urls: Vec<String>,
    /// Epoch milliseconds when this run started.
    started_at_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSnapshot {
    pub terminal_id: Option<u64>,
    pub source: Option<String>,
    pub state: &'static str,
    pub ready: bool,
    pub name: String,
    pub run_id: u64,
    pub stopped: bool,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub urls: Vec<String>,
    pub started_at_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskStatus {
    project_id: Option<String>,
    terminal_id: Option<u64>,
    state: &'static str,
    stopped: bool,
    ready: bool,
    run_id: u64,
    project: String,
    name: String,
    running: bool,
    exit_code: Option<i32>,
    error: Option<String>,
    urls: Vec<String>,
    started_at_ms: Option<u64>,
}

fn logs() -> &'static Mutex<std::collections::HashMap<String, Log>> {
    static LOGS: OnceLock<Mutex<std::collections::HashMap<String, Log>>> = OnceLock::new();
    LOGS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn find_log<'a>(
    logs: &'a std::collections::HashMap<String, Log>,
    project: &str,
    name: &str,
) -> Option<&'a Log> {
    if let Some(log) = logs.get(&run_key(project, name)) {
        return Some(log);
    }
    let prefix = format!("{}\n", project_key(project));
    logs.iter().find_map(|(key, log)| {
        (key.starts_with(&prefix) && log.name.eq_ignore_ascii_case(name)).then_some(log)
    })
}

/// Running, ready, and the last error for a task, if this session has a record of it.
pub fn run_state(project: &str, name: &str) -> Option<(bool, bool, Option<String>)> {
    let logs = lock();
    find_log(&logs, project, name).map(|log| (log.running || log.restarting || log.draining, log.ready, log.error.clone()))
}

pub fn is_active(project: &str, name: &str) -> bool {
    run_state(project, name).is_some_and(|(running, _, _)| running)
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum TaskOrigin {
    User,
    Agent,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskTerminalRequest {
    origin: TaskOrigin,
    project: String,
    task: ProjectTask,
    run_id: u64,
}

pub fn attach_terminal(project: &str, name: &str, id: u64, run_id: u64) -> Result<(), String> {
    let mut logs = lock();
    let key = run_key(project, name);
    let log = logs.get_mut(&key).ok_or_else(|| format!("{name} is no longer running"))?;
    if log.generation != run_id || !log.running || log.stopped || log.command_done || log.terminal_id.is_some() {
        return Err(format!("{name} is no longer waiting for a terminal"));
    }
    log.terminal_id = Some(id);
    log.tab_id = Some(id);
    publish(log);
    Ok(())
}

pub fn terminal_line(project: &str, name: &str, generation: u64, line: &str) {
    let cleaned: String = strip_ansi(line).chars().take(MAX_LINE).collect();
    push_line(&run_key(project, name), generation, cleaned);
}

// Reserving a terminal ID precedes PTY creation and can still fail.
pub fn terminal_started(project: &str, name: &str, generation: u64, id: u64) -> bool {
    let mut logs = lock();
    let Some(log) = logs.get_mut(&run_key(project, name)) else { return false };
    if log.generation != generation || log.terminal_id != Some(id) || !log.running || log.stopped {
        return false;
    }
    log.process_started = true;
    if log.app.is_some() {
        if log.lines.len() == MAX_LOG_LINES { log.lines.pop_front(); }
        log.lines.push_back(format!("Started terminal {id} for run {generation}"));
    }
    if log.background && log.ready_pattern.is_none() {
        log.ready = true;
    }
    publish(log);
    true
}

pub fn terminal_finished(app: &AppHandle, project: &str, name: &str, generation: u64, code: Option<i32>) {
    let key = run_key(project, name);
    {
        let logs = lock();
        if !logs.get(&key).is_some_and(|log| log.generation == generation && log.running) { return; }
    }
    let error = match code {
        Some(0) => None,
        Some(code) => Some(format!("Exited with code {code}")),
        None => Some("Terminal closed without reporting an exit code".into()),
    };
    finish(app, project, name, &key, generation, code, error);
}

pub fn terminal_closed(id: u64) {
    let mut logs = lock();
    for log in logs.values_mut() {
        if log.terminal_id == Some(id) && log.running {
            log.stopped = true;
            log.running = false;
            log.ready = false;
            log.terminal_id = None;
            publish(log);
        }
    }
}

pub fn terminal_failed(app: &AppHandle, project: &str, name: &str, generation: u64, error: String) {
    finish(app, project, name, &run_key(project, name), generation, None, Some(error));
}

fn phase(log: &Log) -> &'static str {
    match log {
        log if log.restarting => "restarting",
        log if log.draining || (log.running && log.stopped) => "stopping",
        log if log.running && log.error.is_some() => "partial",
        log if log.running && !log.compound && !log.process_started => "starting",
        log if log.running && log.ready && (log.background || log.compound) => "ready",
        log if log.running => "running",
        log if log.stopped => "stopped",
        log if log.error.is_some() => "failed",
        log if log.exit_code == Some(0) || log.compound => "completed",
        _ => "unknown",
    }
}

pub fn wait_for_agent(project: &str, name: &str, timeout: Duration) {
    let Ok(mut tasks) = project_ade::all_tasks(project) else {
        return;
    };
    append_temporary(project, &mut tasks);
    let Some(task) = tasks
        .iter()
        .find(|task| task.name.eq_ignore_ascii_case(name))
    else {
        return;
    };
    let command = task.command.to_ascii_lowercase();
    let tauri = command.contains("tauri dev") || task.name.to_ascii_lowercase().contains("tauri");
    let started = Instant::now();
    let generation = { find_log(&lock(), project, name).map(|log| log.generation) };
    loop {
        if generation.is_some() && find_log(&lock(), project, name).map(|log| log.generation) != generation {
            return;
        }
        if let Some((running, ready, _)) = run_state(project, &task.name) {
            if !running {
                return;
            }
            if tauri {
                if dev_output_ready(project, &task.name)
                    || (ready && !task.ready_pattern.is_empty())
                {
                    return;
                }
            } else if task.is_background && ready {
                return;
            }
        } else {
            return;
        }
        if started.elapsed() >= timeout {
            return;
        }
        thread::sleep(Duration::from_millis(200));
    }
}

fn dev_output_ready(project: &str, name: &str) -> bool {
    log_lines(project, name).iter().any(|line| {
        let text = strip_ansi(line).to_ascii_lowercase();
        text.contains("listening")
            || text.contains("finished") && text.contains("dev")
            || text.contains("passage:")
    })
}

fn lock() -> std::sync::MutexGuard<'static, std::collections::HashMap<String, Log>> {
    logs()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn run_key(project: &str, name: &str) -> String {
    format!("{}\n{name}", project_key(project))
}

// Running owns the only strong reference. Old turns cannot pin a service.
pub(crate) type Caller = std::sync::Weak<()>;

fn record_use(log: &mut Log, caller: &Caller) -> Result<(), String> {
    if caller.strong_count() == 0 { return Err("Agent turn ended.".into()); }
    if log.draining || log.restarting || log.stopped || !log.running {
        return Err("Run unavailable. Check task_status.".into());
    }
    log.users.retain(|user| user.strong_count() > 0);
    if !log.users.iter().any(|user| user.ptr_eq(caller)) {
        log.users.push(caller.clone());
    }
    Ok(())
}

pub(crate) fn attach_agent(project: &str, name: &str, id: Option<u64>, caller: &Caller) -> Result<(), String> {
    let mut logs = lock();
    let log = logs.get_mut(&run_key(project, name)).ok_or("Task no longer exists.")?;
    if id.is_some_and(|id| id != log.generation) { return Err("Run changed. Check task_status.".into()); }
    record_use(log, caller)
}

// A parent using a dependency also protects it against a direct stop.
fn other_users(logs: &HashMap<String, Log>, key: &str, caller: Option<&Caller>) -> usize {
    let mut seen = std::collections::HashSet::new();
    let mut users = std::collections::HashSet::new();
    let mut pending = vec![key.to_owned()];
    while let Some(target) = pending.pop() {
        if !seen.insert(target.clone()) { continue; }
        let Some(log) = logs.get(&target).filter(|l| l.running) else { continue };
        for user in &log.users {
            if user.strong_count() > 0 && !caller.is_some_and(|c| c.ptr_eq(user)) {
                users.insert(user.as_ptr());
            }
        }
        for (parent, run) in logs {
            if run.running && !run.stopped && run.children.iter().any(|child|
                child.key == target && child.generation == log.generation) {
                pending.push(parent.clone());
            }
        }
    }
    users.len()
}

const SHARED: &str = "Another agent is using this task. Leave it running and recheck task_status later.";

pub(crate) fn with_usage(project: &str, name: &str, caller: Option<&Caller>, mut data: serde_json::Value) -> serde_json::Value {
    let logs = lock();
    let key = run_key(project, name);
    let current = logs.get(&key).filter(|l| Some(l.generation) == data["runId"].as_u64());
    let count = other_users(&logs, &key, caller);
    let reason = if current.is_none() { Some("No matching run. Check task_status.") }
        else if caller.is_none_or(|c| c.strong_count() == 0) { Some("Reconnect the Tasks MCP in an active chat.") }
        else if count > 0 { Some(SHARED) }
        else if current.is_some_and(|l| l.draining || l.restarting || (l.running && l.stopped)) { Some("Task is stopping or restarting.") }
        else { None };
    let active = reason.is_none() && current.is_some_and(|l| l.running);
    data["otherAgentCount"] = json!(count);
    data["usedByOtherAgents"] = json!(count > 0);
    data["blockedReason"] = json!(reason);
    data["canStop"] = json!(active);
    data["canRestart"] = json!(active);
    data["canClose"] = json!(reason.is_none());
    data
}

pub fn snapshots(project: &str) -> Vec<TaskSnapshot> {
    let prefix = format!("{}\n", project_key(project));
    let mut runs: Vec<TaskSnapshot> = lock()
        .iter()
        .filter(|(key, _)| key.starts_with(&prefix))
        .map(|(_, log)| TaskSnapshot {
            terminal_id: log.terminal_id,
            source: log.source.clone(),
            state: phase(log),
            ready: log.ready,
            name: log.name.clone(),
            run_id: log.generation,
            stopped: log.stopped,
            running: log.running || log.restarting || log.draining,
            exit_code: log.exit_code,
            error: log.error.clone(),
            urls: log.urls.clone(),
            started_at_ms: log.started_at_ms,
        })
        .collect();
    runs.sort_by(|left, right| left.name.cmp(&right.name));
    runs
}

pub fn log_lines(project: &str, name: &str) -> Vec<String> {
    lock()
        .get(&run_key(project, name))
        .map(|log| log.lines.iter().cloned().collect())
        .unwrap_or_default()
}

// Snapshot output and tab identity under the same lock. A later run with the
// same name must never be dismissed by a read of this generation's output.
pub(crate) fn agent_log(project: &str, name: &str, caller: Option<&Caller>) -> (Vec<String>, Option<(u64, u64)>) {
    let logs = lock();
    let Some(log) = logs.get(&run_key(project, name)) else { return Default::default() };
    let tab = caller.and_then(|owner| {
        if owner.strong_count() == 0 || !log.starter.as_ref()?.ptr_eq(owner)
            || !matches!(phase(log), "completed" | "failed")
            || log.stopped || log.exit_code.is_none()
            || log.users.iter().any(|user| user.strong_count() > 0 && !user.ptr_eq(owner))
        {
            return None;
        }
        Some((log.generation, log.tab_id?))
    });
    (log.lines.iter().cloned().collect(), tab)
}

pub(crate) fn swarm_check(app: &AppHandle, project: &str, task: ProjectTask) -> Result<u64, String> {
    let name = task.name.clone();
    if !start(app, project, &name, &[task], TaskOrigin::Agent, true, None, None, None, None)? {
        return Err("Worktree check already running".into());
    }
    snapshots(project).into_iter().find(|s| s.name == name)
        .map(|s| s.run_id).ok_or_else(|| "Missing check run".into())
}

pub(crate) fn stop_swarm_check(project: &str, name: &str, id: u64) -> Result<(), String> {
    shutdown_run(project, name, Some(id), false, None)
}

pub fn run(app: AppHandle, project: &str, name: &str) -> Result<(), String> {
    if !Path::new(project).is_dir() {
        return Err(format!("Folder does not exist: {project}"));
    }
    let tasks = project_ade::all_tasks(project)?;
    start(&app, project, name, &tasks, TaskOrigin::Agent, false, None, None, None, None).map(|_| ())
}

pub fn append_temporary(project: &str, tasks: &mut Vec<ProjectTask>) {
    let prefix = format!("{}\n", project_key(project));
    for (key, log) in lock().iter() {
        if let Some(task) = &log.temporary {
            if key.starts_with(&prefix) && !tasks.iter().any(|t| t.name.eq_ignore_ascii_case(&task.name)) {
                tasks.push(task.clone());
            }
        }
    }
}

/// Give the copy its own task key so logs, terminal events and stops stay independent.
pub fn run_parallel(app: &AppHandle, project: &str, source: &str, reveal: bool, caller: &Caller) -> Result<String, String> {
    let mut tasks = project_ade::all_tasks(project)?;
    let mut copy = tasks.iter().find(|task| task.name == source).cloned()
        .ok_or_else(|| "Parallel runs require a saved task.".to_string())?;
    let name = loop {
        let id = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        let candidate = format!("{source} #{id}");
        if !tasks.iter().any(|task| task.name.eq_ignore_ascii_case(&candidate))
            && find_log(&lock(), project, &candidate).is_none() {
            break candidate;
        }
    };
    copy.name = name.clone();
    copy.presentation.focus = reveal;
    tasks.push(copy);
    if !start(app, project, &name, &tasks, TaskOrigin::Agent, true, Some(source), None, None, Some(caller))? {
        return Err("Another task took the terminal name. Try again.".into());
    }
    Ok(name)
}

/// Runs a discovered task from `ade.json`, `.vscode/tasks.json`, `package.json`, or `Cargo.toml`.
/// Reuses an active run of the same name (singleton deduplication) without blocking dialogs.
pub fn run_discovered(
    app: &AppHandle,
    project: &str,
    name: &str,
    command: &str,
    cwd: &str,
    background: bool,
) -> Result<(), String> {
    if !Path::new(project).is_dir() {
        return Err(format!("Folder does not exist: {project}"));
    }
    if name.trim().is_empty() || command.trim().is_empty() {
        return Err("Task name and command are required.".into());
    }
    if is_active(project, name) {
        let _ = app.emit("task-reveal", (project, name, TaskOrigin::User));
        return Ok(());
    }
    let mut tasks = project_ade::all_tasks(project).unwrap_or_default();
    if let Some(saved) = tasks.iter().find(|t| t.name.eq_ignore_ascii_case(name)) {
        let saved_name = saved.name.clone();
        return run_ui(app, project, &saved_name, None);
    }
    let resolved_cwd = if Path::new(cwd).is_dir() {
        cwd.to_string()
    } else {
        project.to_string()
    };
    tasks.push(ProjectTask {
        name: name.to_string(),
        command: command.to_string(),
        cwd: resolved_cwd,
        is_background: background,
        detail: "Discovered workspace task".into(),
        ..Default::default()
    });
    start(app, project, name, &tasks, TaskOrigin::User, true, None, None, None, None)?;
    Ok(())
}

/// The UI replaces a running task. MCP callers retain their attach-by-default contract.
pub fn run_ui(app: &AppHandle, project: &str, name: &str, expected: Option<u64>) -> Result<(), String> {
    let current = snapshots(project).into_iter().find(|r| r.name == name && r.running);
    if current.as_ref().is_some_and(|r| matches!(r.state, "stopping" | "restarting")) {
        return Ok(());
    }
    let restart = expected.or_else(|| current.map(|r| r.run_id));
    let reveal = project_ade::all_tasks(project)?.iter().find(|t| t.name == name)
        .is_none_or(|t| t.presentation.focus || t.presentation.reveal == "always");
    run_agent_with_approval(app, project, name, None, reveal, restart, TaskOrigin::User, None)
}

pub fn run_agent(app: &AppHandle, project: &str, name: &str, command: Option<&str>, reveal: bool, restart: Option<u64>, caller: &Caller) -> Result<(), String> {
    run_agent_with_approval(app, project, name, command, reveal, restart, TaskOrigin::Agent, Some(caller))
}

fn run_agent_with_approval(app: &AppHandle, project: &str, name: &str, command: Option<&str>, reveal: bool, restart: Option<u64>, origin: TaskOrigin, caller: Option<&Caller>) -> Result<(), String> {
    let mut tasks = project_ade::all_tasks(project)?;
    let temporary = !tasks.iter().any(|task| task.name.eq_ignore_ascii_case(name));
    let source = if temporary && command.is_none() {
        lock().get(&run_key(project, name)).and_then(|log| log.source.clone())
    } else {
        None
    };
    if let Some(command) = command {
        if !temporary || name.trim().is_empty() || name.len() > 100 || name.chars().any(char::is_control)
            || command.trim().is_empty() || command.contains('\0') {
            return Err("Provide a new task name and a non-empty command.".into());
        }
        if is_active(project, name) {
            return Err(format!("{name} is active. Use task_status or choose another name."));
        }
        tasks.push(ProjectTask {
            name: name.into(), command: command.into(), cwd: project.into(),
            detail: "Temporary agent task".into(), ..Default::default()
        });
    } else if let Some(source) = &source {
        // Resolve the saved definition again in case the project changed since the copy ran.
        let mut copy = tasks.iter().find(|task| &task.name == source).cloned()
            .ok_or_else(|| format!("No saved task named {source}"))?;
        copy.name = name.into();
        tasks.push(copy);
    } else if temporary {
        append_temporary(project, &mut tasks);
    }
    let task = tasks.iter_mut().find(|task| task.name == name)
        .ok_or_else(|| format!("No task named {name}"))?;
    if restart.is_none() && is_active(project, name) {
        if let Some(caller) = caller { attach_agent(project, name, None, caller)?; }
        if reveal {
            let _ = app.emit("task-reveal", (project, name, origin));
        }
        return Ok(());
    }
    let custom = temporary && source.is_none();
    if custom && origin == TaskOrigin::Agent {
        request_task_approval(app, project, task)?;
    }
    task.presentation.focus |= custom || reveal;
    if let Some(expected) = restart {
        shutdown_run(project, name, Some(expected), true, caller)?;
        if !temporary {
            match project_ade::all_tasks(project) {
                Ok(latest) => {
                    tasks = latest;
                    if let Some(task) = tasks.iter_mut().find(|t| t.name == name) {
                        task.presentation.focus |= reveal;
                    }
                }
                Err(reason) => {
                    if let Some(old) = lock().get_mut(&run_key(project, name)).filter(|l| l.generation == expected) {
                        old.restarting = false;
                        publish(old);
                    }
                    return Err(reason);
                }
            }
        }
    }
    let started = start(app, project, name, &tasks, origin, temporary, source.as_deref(), None, restart, caller)
        .inspect_err(|_| {
            if let Some(old) = lock().get_mut(&run_key(project, name))
                .filter(|l| Some(l.generation) == restart && l.restarting) {
                old.restarting = false;
                publish(old);
            }
        })?;
    if !started && reveal {
        let _ = app.emit("task-reveal", (project, name, origin));
    }
    Ok(())
}

/// Starts a task unless it is already running. Returns whether this call started it.
fn start(
    app: &AppHandle,
    project: &str,
    name: &str,
    tasks: &[ProjectTask],
    origin: TaskOrigin,
    temporary: bool,
    source: Option<&str>,
    parent: Option<(&str, u64)>,
    replacement: Option<u64>,
    caller: Option<&Caller>,
) -> Result<bool, String> {
    let mut task = tasks
        .iter()
        .find(|task| task.name == name)
        .cloned()
        .ok_or_else(|| format!("No task named \"{name}\" in .ce-ade/tasks.yml."))?;
    let key = run_key(project, &task.name);
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    let compound = !task.depends_on.is_empty();
    {
        let mut logs = lock();
        if caller.is_some_and(|c| c.strong_count() == 0) { return Err("Agent turn ended.".into()); }
        let mut graph = generation;
        if let Some((owner, id)) = parent {
            let Some(root) = logs.get(owner).filter(|p| p.generation == id && p.running && !p.stopped) else {
                return Err("Stopped.".into());
            };
            graph = root.graph;
            if task.presentation.group.is_empty() {
                task.presentation.group = root.group.clone();
            }
            task.presentation.focus |= root.focus && task.presentation.reveal == "always";
        }
        if let Some(old) = logs.get(&key) {
            if let Some(id) = replacement {
                if old.generation != id || !old.restarting || old.running {
                    return Err("Restart cancelled.".into());
                }
            } else if old.running || old.draining || old.restarting || old.graph == graph {
                let existing = old.generation;
                if let Some(caller) = caller {
                    record_use(logs.get_mut(&key).unwrap(), caller)?;
                }
                if let Some((owner, _)) = parent {
                    logs.get_mut(owner).unwrap().children.push(Dependency {
                        key: key.clone(), generation: existing, owned: false,
                    });
                }
                return Ok(false);
            }
        }
        if !compound {
            let running = logs
                .values()
                .filter(|log| log.running && !log.compound)
                .count();
            if running >= MAX_RUNNING {
                return Err("Too many tasks are running. Stop one first.".into());
            }
        }
        if let Some((owner, _)) = parent {
            logs.get_mut(owner).unwrap().children.push(Dependency {
                key: key.clone(), generation, owned: true,
            });
        } else {
            // A child restarted from its own row stays in its active group.
            for consumer in logs.values_mut().filter(|p| p.running && !p.stopped) {
                for child in consumer.children.iter_mut().filter(|c| c.key == key) {
                    child.generation = generation;
                    if task.presentation.group.is_empty() {
                        task.presentation.group = consumer.group.clone();
                    }
                }
            }
        }
        let group = if task.presentation.group.is_empty() && compound && task.depends_order != "sequence" {
            format!("compound:{}", task.name)
        } else {
            task.presentation.group.clone()
        };
        logs.insert(
            key.clone(),
            Log {
                starter: caller.cloned(), users: caller.cloned().into_iter().collect(), tab_id: None, window: None,
                app: Some(app.clone()), project: project.into(), restarting: false, draining: false, command_done: false,
                project_id: crate::project_identity::registered_id(project),
                graph, group, focus: task.presentation.focus,
                temporary: temporary.then(|| task.clone()),
                source: source.map(str::to_owned),
                name: task.name.clone(),
                generation,
                lines: VecDeque::new(),
                running: true,
                stopped: false,
                exit_code: None,
                error: None,
                terminal_id: None,
                process_started: false,
                background: task.is_background,
                ready_pattern: (!task.ready_pattern.is_empty())
                    .then(|| Regex::new(&task.ready_pattern).ok())
                    .flatten(),
                ready: false,
                compound,
                children: Vec::new(),
                urls: Vec::new(),
                started_at_ms: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()
                    .and_then(|d| u64::try_from(d.as_millis()).ok()),
            },
        );
    }
    if let Some(log) = lock().get(&key) { publish(log); }

    if !compound {
        spawn_process(app, project, &task, &key, generation, origin)?;
        return Ok(true);
    }
    let app_thread = app.clone();
    let project_thread = project.to_string();
    let tasks_thread = tasks.to_vec();
    let task_thread = task.clone();
    let key_thread = key.clone();
    let spawned = thread::Builder::new()
        .name(format!("task-deps-{generation}"))
        .spawn(move || {
            coordinate(
                &app_thread,
                &project_thread,
                &task_thread,
                &tasks_thread,
                &key_thread,
                generation,
                origin,
            )
        });
    if let Err(error) = spawned {
        let message = format!("Could not start {}: {error}", task.name);
        finish(
            app,
            project,
            &task.name,
            &key,
            generation,
            None,
            Some(message.clone()),
        );
        return Err(message);
    }
    Ok(true)
}

/// Runs a compound task's dependencies, then its own command if it has one.
/// All children are registered under the same lock as their generation.
/// A failed sibling must not end the supervisor while another is still alive.
fn coordinate(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    tasks: &[ProjectTask],
    key: &str,
    generation: u64,
    origin: TaskOrigin,
) {
    let sequence = task.depends_order == "sequence";
    let mut next = 0;
    let mut launch_error = None;
    let mut own_started = false;
    loop {
        if is_stopped(key, generation) { return; }
        let (busy, satisfied, failure) = {
            let logs = lock();
            let Some(parent) = logs.get(key).filter(|p| p.generation == generation && !p.stopped) else { return };
            dependency_state(&logs, &parent.children)
        };
        let error = launch_error.clone().or(failure);
        if next < task.depends_on.len() && can_launch(sequence, satisfied, error.is_some()) {
            let name = &task.depends_on[next];
            next += 1;
            push_line(key, generation, format!("> {name}"));
            if let Err(reason) = start(app, project, name, tasks, origin, false, None, Some((key, generation)), None, None) {
                // A registered run reports its own failure and can be restarted independently.
                if !lock().get(key).is_some_and(|p| p.children.iter().any(|c| c.key == run_key(project, name))) {
                    launch_error = Some(format!("Could not start {name}: {reason}"));
                }
            }
            continue;
        }

        let ready = satisfied && error.is_none() && next == task.depends_on.len();
        if ready && !task.command.is_empty() && !own_started {
            own_started = true;
            let _ = spawn_process(app, project, task, key, generation, origin);
        }
        {
            let mut logs = lock();
            let Some(parent) = logs.get_mut(key).filter(|p| p.generation == generation && p.running && !p.stopped) else { return };
            if parent.command_done {
                if !busy {
                    parent.running = false;
                    parent.ready = false;
                    parent.error = parent.error.take().or(error);
                    publish(parent);
                    return;
                }
                if parent.error.is_none() && error.is_some() {
                    parent.error = error;
                    parent.ready = false;
                    publish(parent);
                }
                drop(logs);
                thread::sleep(POLL);
                continue;
            }
            let new_ready = if own_started { parent.ready && error.is_none() } else { ready };
            if parent.ready != new_ready || parent.error != error {
                parent.ready = new_ready;
                parent.error = error.clone();
                publish(parent);
            }
        }
        if !busy && !own_started && (ready || error.is_some()) {
            finish(app, project, &task.name, key, generation, None, error);
            return;
        }
        thread::sleep(POLL);
    }
}

fn can_launch(sequence: bool, satisfied: bool, failed: bool) -> bool {
    !sequence || (satisfied && !failed)
}

#[derive(Clone)]
struct Dependency {
    key: String,
    generation: u64,
    owned: bool,
}

fn dependency_state(logs: &std::collections::HashMap<String, Log>, children: &[Dependency]) -> (bool, bool, Option<String>) {
    let mut busy = false;
    let mut satisfied = true;
    let mut failure = None;
    for child in children {
        let Some(log) = logs.get(&child.key).filter(|l| l.generation == child.generation) else {
            failure.get_or_insert_with(|| format!("{} was replaced", child.key));
            continue;
        };
        busy |= log.running || log.restarting || log.draining;
        satisfied &= !log.restarting && (!log.running || log.ready);
        if !log.restarting {
            if let Some(reason) = &log.error {
                failure.get_or_insert_with(|| format!("{} failed: {reason}", log.name));
            } else if log.stopped {
                failure.get_or_insert_with(|| format!("{} was stopped", log.name));
            }
        }
    }
    (busy, satisfied, failure)
}

fn is_stopped(key: &str, generation: u64) -> bool {
    lock()
        .get(key)
        .is_none_or(|log| log.generation != generation || log.stopped)
}

pub fn terminal_window(project: &str, name: &str, generation: u64) -> Option<String> {
    lock().get(&run_key(project, name)).filter(|log| log.generation == generation)?.window.clone()
}

/// Asks one window to open the run's terminal. A second window would lose the claim in
/// `attach_terminal` and report an error for a task that is running. Retries ask the same
/// window while it is open. With no window to ask, the caller's fallback opens the terminal.
fn request_terminal(app: &AppHandle, key: &str, request: TaskTerminalRequest) -> tauri::Result<()> {
    let asked = lock().get(key).filter(|log| log.generation == request.run_id).and_then(|log| log.window.clone());
    let window = asked.filter(|label| app.get_window(label).is_some())
        .or_else(|| crate::windows::task_window(app, &request.project));
    let Some(window) = window else { return Ok(()) };
    if let Some(log) = lock().get_mut(key).filter(|log| log.generation == request.run_id) {
        log.window = Some(window.clone());
    }
    app.emit_to(window, "task-terminal-request", request)
}

fn spawn_process(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    key: &str,
    generation: u64,
    origin: TaskOrigin,
) -> Result<(), String> {
    if is_stopped(key, generation) { return Err("Stopped.".into()); }
    let cwd = Path::new(&task.cwd);
    push_line(key, generation, format!("{} [{generation}] cwd: {}", task.name, task.cwd));
    if !cwd.is_dir() {
        let message = format!("Folder does not exist: {}", task.cwd);
        finish(
            app,
            project,
            &task.name,
            key,
            generation,
            None,
            Some(message.clone()),
        );
        return Err(message);
    }
    if let Err(error) = request_terminal(app, key, TaskTerminalRequest {
        origin,
        project: project.to_string(),
        task: task.clone(),
        run_id: generation,
    }) {
        let message = format!("Could not open a terminal for {}: {error}", task.name);
        finish(app, project, &task.name, key, generation, None, Some(message.clone()));
        return Err(message);
    }
    let app_wait = app.clone();
    let project_wait = project.to_string();
    let task_wait = task.clone();
    let key_wait = key.to_string();
    thread::spawn(move || {
        for attempt in 0..100 {
            thread::sleep(POLL);
            let state = lock();
            match state.get(&key_wait) {
                Some(log) if log.generation == generation && (log.command_done || log.stopped || log.terminal_id.is_some()) => return,
                Some(log) if log.generation == generation && log.running => {}
                _ => return,
            }
            drop(state);
            if attempt % 10 == 9 {
                let _ = request_terminal(&app_wait, &key_wait, TaskTerminalRequest {
                    origin,
                    project: project_wait.clone(),
                    task: task_wait.clone(),
                    run_id: generation,
                });
            }
        }
        if !lock().get(&key_wait).is_some_and(|log| {
            log.generation == generation && log.running && !log.command_done && !log.stopped && log.terminal_id.is_none()
        }) {
            return;
        }
        let owner = crate::terminal::TaskOwner {
            project: project_wait.clone(),
            name: task_wait.name.clone(),
            run_id: generation,
        };
        // open_session records failures once it claims the run. A rejected
        // claim means another session won or this request became stale.
        let _ = crate::terminal::open_session(
            app_wait.clone(),
            Path::new(&task_wait.cwd),
            24,
            100,
            None,
            Some(&task_wait.command),
            &task_wait.env,
            Some(owner),
        );
    });
    Ok(())
}

pub fn stop_command(project: &str, name: &str, id: u64) -> Result<(), String> {
    shutdown_run(project, name, Some(id), false, None)
}

pub fn stop(project: &str, name: &str) -> Result<(), String> {
    stop_run(project, name, None)
}

fn stop_run(project: &str, name: &str, expected: Option<u64>) -> Result<(), String> {
    shutdown_run(project, name, expected, expected.is_some(), None)
}

pub(crate) fn cleanup(project: &str, name: &str, id: u64, caller: &Caller) -> Result<Option<u64>, String> {
    shutdown_run(project, name, Some(id), false, Some(caller))?;
    let logs = lock();
    Ok(logs.get(&run_key(project, name)).filter(|l| l.generation == id && !l.running)
        .ok_or("Run changed during cleanup. Check task_status.")?.tab_id)
}

fn shutdown_run(project: &str, name: &str, expected: Option<u64>, restart: bool, caller: Option<&Caller>) -> Result<(), String> {
    let key = run_key(project, name);
    let mut sessions = Vec::new();
    let mut targets = Vec::new();
    {
        let mut logs = lock();
        let Some(root) = logs.get(&key) else {
            return if expected.is_some() { Err("Task no longer exists".into()) } else { Ok(()) };
        };
        if expected.is_some_and(|id| id != root.generation) {
            return Err("Task run changed. Check task_status before cleanup or restart.".into());
        }
        if expected.is_some() && (root.draining || root.restarting || (root.running && root.stopped)) {
            return Err("Task is already stopping or restarting.".into());
        }
        if let Some(caller) = caller {
            if caller.strong_count() == 0 { return Err("Agent turn ended.".into()); }
            if other_users(&logs, &key, Some(caller)) > 0 { return Err(SHARED.into()); }
            if !root.running {
                return if restart { Err("Task exited. Omit restartRunId.".into()) } else { Ok(()) };
            }
        }
        if expected.is_some() && !restart && caller.is_none() {
            if !root.running { return Err("Task already finished.".into()); }
            if !root.children.is_empty() { return Err("Use Tasks to stop a task with dependencies.".into()); }
            if other_users(&logs, &key, root.starter.as_ref()) > 0 { return Err(SHARED.into()); }
        }
        let root = logs.get_mut(&key).unwrap();
        root.restarting = restart;
        root.draining = true;
        let mut stack = vec![(key.clone(), root.generation)];
        while let Some((target, id)) = stack.pop() {
            let Some(log) = logs.get_mut(&target).filter(|l| l.generation == id) else { continue };
            if target != key { log.restarting = false; }
            log.stopped = true;
            log.ready = false;
            log.error = None;
            if let Some(session) = log.terminal_id {
                sessions.push(session);
            } else {
                log.running = false;
            }
            publish(log);
            let children = log.children.clone();
            targets.push((target, id));
            for child in children.into_iter().filter(|c| c.owned) {
                // Transfer ownership to a surviving consumer of this exact execution.
                if let Some(shared) = logs.values_mut().filter(|l| l.running && !l.stopped)
                    .flat_map(|l| &mut l.children)
                    .find(|other| other.key == child.key && other.generation == child.generation) {
                    shared.owned = true;
                } else {
                    if caller.is_some() && other_users(&logs, &child.key, caller) > 0 {
                        continue;
                    }
                    stack.push((child.key, child.generation));
                }
            }
        }
    }
    for session in sessions {
        thread::spawn(move || crate::terminal::close_session(session));
    }
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        {
            let mut logs = lock();
            if targets.iter().all(|(key, id)| !logs.get(key).is_some_and(|l| l.generation == *id && l.running)) {
                if let Some(root) = logs.get_mut(&key).filter(|l| l.generation == targets[0].1) {
                    root.draining = false;
                    publish(root);
                }
                return Ok(());
            }
            if Instant::now() >= deadline {
                let error = format!("Timed out waiting for {name} to shut down. Check task_status before retrying.");
                if let Some(root) = logs.get_mut(&key).filter(|l| l.generation == targets[0].1) {
                    root.restarting = false;
                    root.draining = false;
                    root.stopped = false;
                    root.error = Some(error.clone());
                    publish(root);
                }
                return Err(error);
            }
        }
        thread::sleep(Duration::from_millis(25));
    }
}

pub fn stop_all() {
    stop_matching(None);
}

pub fn stop_matching(project: Option<&str>) {
    let key = project.map(project_key);
    let owns = |path: &str| key.as_ref().is_none_or(|k| *k == project_key(path));
    cancel_approvals(|item| owns(&item.project));
    // Invalidate pending launches before releasing the lock to close the PTYs.
    let ids: Vec<u64> = lock().values_mut().filter(|log| owns(&log.project) && (log.running || log.restarting || log.terminal_id.is_some())).filter_map(|log| {
        log.restarting = false;
        log.stopped = true;
        log.ready = false;
        if log.terminal_id.is_none() {
            log.running = false;
        }
        publish(log);
        log.terminal_id
    }).collect();
    for id in ids {
        crate::terminal::close_session(id);
    }
}

/// Records the end of a run, unless a newer run of the same task has replaced it.
fn finish(
    _app: &AppHandle,
    _project: &str,
    _name: &str,
    key: &str,
    generation: u64,
    code: Option<i32>,
    error: Option<String>,
) {
    {
        let mut logs = lock();
        let supervising = logs.get(key).is_some_and(|l| {
            l.compound && !l.stopped && dependency_state(&logs, &l.children).0
        });
        let Some(log) = logs.get_mut(key) else {
            return;
        };
        if log.generation != generation || !log.running {
            return;
        }
        if log.lines.len() == MAX_LOG_LINES { log.lines.pop_front(); }
        log.lines.push_back(match (&error, code) {
            (Some(reason), _) => reason.clone(),
            (_, Some(exit)) => format!("Process exited with code {exit}"),
            _ if log.stopped => "Stopped".to_string(),
            _ => "Dependencies finished".to_string(),
        });
        let missing_ready = log.background && log.ready_pattern.is_some() && !log.ready;
        log.running = supervising;
        log.command_done = supervising;
        log.ready = false;
        log.terminal_id = None;
        log.exit_code = if log.stopped { None } else { code };
        log.error = if log.stopped { None } else {
            error.or_else(|| missing_ready.then(|| "Exited before the readiness pattern matched".to_string()))
        };
        log.ready = supervising && log.error.is_none();
        publish(log);
    }
}

fn publish(log: &Log) {
    let Some(app) = &log.app else { return };
    let _ = app.emit("task-status", TaskStatus {
        project_id: log.project_id.clone(),
        run_id: log.generation,
        project: log.project.clone(),
        name: log.name.clone(),
        state: phase(log),
        stopped: log.stopped,
        terminal_id: log.terminal_id,
        ready: log.ready,
        running: log.running || log.restarting || log.draining,
        exit_code: log.exit_code,
        error: log.error.clone(),
        urls: log.urls.clone(),
        started_at_ms: log.started_at_ms,
    });
}

fn url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"https?://(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}(?:/[^\s"'<>)\]]*)?"#)
            .expect("valid localhost url regex")
    })
}

fn extract_local_urls(line: &str) -> Vec<String> {
    url_regex()
        .find_iter(line)
        .map(|m| m.as_str().trim_end_matches(['.', ',', ';', ')']).to_string())
        .collect()
}

fn push_line(key: &str, generation: u64, line: String) {
    let mut logs = lock();
    let Some(log) = logs.get_mut(key) else {
        return;
    };
    if log.generation != generation || !log.running || log.stopped {
        return;
    }
    let mut urls_changed = false;
    for url in extract_local_urls(&line) {
        if log.urls.len() < 4 && !log.urls.iter().any(|existing| existing == &url) {
            log.urls.push(url);
            urls_changed = true;
        }
    }
    if log.process_started && !log.ready
        && log
            .ready_pattern
            .as_ref()
            .is_some_and(|pattern| pattern.is_match(&line))
    {
        log.ready = true;
        publish(log);
    } else if urls_changed {
        publish(log);
    }
    if log.lines.len() == MAX_LOG_LINES {
        log.lines.pop_front();
    }
    log.lines.push_back(line);
}

/// Drops terminal color and cursor sequences so a ready pattern matches the visible text.
fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\u{1b}' {
            out.push(ch);
            continue;
        }
        if chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_close_rejects_late_terminals_and_leaves_nested_projects_running() {
        let project = "test-project-close";
        let nested = "test-project-close/child";
        for path in [project, nested] {
            lock().insert(run_key(path, "Dev"), Log {
                project: path.into(), name: "Dev".into(), generation: 17, running: true,
                ..Default::default()
            });
        }
        stop_matching(Some("test-project-close/"));
        assert_eq!(phase(&lock()[&run_key(project, "Dev")]), "stopped");
        assert!(attach_terminal(project, "Dev", 123, 17).is_err());
        assert!(attach_terminal(nested, "Dev", 124, 17).is_ok());
        for path in [project, nested] {
            lock().remove(&run_key(path, "Dev"));
        }
    }

    #[test]
    fn final_log_only_dismisses_the_starting_turns_unshared_tab() {
        let project = "test-final-log";
        let key = run_key(project, "Check");
        let owner = std::sync::Arc::new(());
        let caller = std::sync::Arc::downgrade(&owner);
        let other = std::sync::Arc::new(());
        let reader = std::sync::Arc::downgrade(&other);
        let read = || agent_log(project, "Check", Some(&caller));
        lock().insert(key.clone(), Log {
            generation: 7, tab_id: Some(42), exit_code: Some(0),
            lines: VecDeque::from(["done".into()]), ..Default::default()
        });
        assert_eq!(read().1, None);
        lock().get_mut(&key).unwrap().starter = Some(caller.clone());
        assert_eq!(agent_log(project, "Check", Some(&reader)).1, None);
        assert_eq!(read().1, Some((7, 42)));
        assert_eq!(log_lines(project, "Check"), vec!["done"]);
        lock().get_mut(&key).unwrap().running = true;
        assert_eq!(read().1, None);
        {
            let mut logs = lock();
            let run = logs.get_mut(&key).unwrap();
            run.running = false;
            run.exit_code = Some(1);
            run.error = Some("failed".into());
            run.users.push(reader);
        }
        assert_eq!(read().1, None);
        drop(other);
        assert_eq!(read().1, Some((7, 42)));
        lock().remove(&key);
    }

    #[test]
    fn task_output_is_ordered_and_generation_scoped_without_a_renderer() {
        let project = "test-task-output";
        let name = "background";
        let key = run_key(project, name);
        lock().insert(key.clone(), Log {
            starter: None, users: Vec::new(), tab_id: None, window: None, app: None, project: project.into(), restarting: false, draining: false, command_done: false, graph: 0, group: String::new(), focus: false,
            project_id: None,
            temporary: None, source: None, name: name.into(), generation: 12,
            lines: VecDeque::new(), running: true, stopped: false, exit_code: None,
            error: None, terminal_id: None, process_started: false, background: true,
            ready_pattern: Some(Regex::new("Finished .*dev.* profile").unwrap()),
            ready: false, compound: false, children: Vec::new(), urls: Vec::new(), started_at_ms: None,
        });
        attach_terminal(project, name, u64::MAX, 12).unwrap();
        assert_eq!(snapshots(project)[0].state, "starting");
        assert!(!terminal_started(project, name, 11, u64::MAX));
        assert!(terminal_started(project, name, 12, u64::MAX));
        assert_eq!(snapshots(project)[0].state, "running");
        terminal_line(project, name, 11, "Finished dev profile");
        assert!(!run_state(project, name).unwrap().1);
        assert!(log_lines(project, name).is_empty());
        for i in 0..MAX_LOG_LINES {
            terminal_line(project, name, 12, &i.to_string());
        }
        terminal_line(project, name, 12, "\x1b[32mFinished\x1b[0m dev profile");
        assert!(run_state(project, name).unwrap().1);
        terminal_closed(u64::MAX);
        let lines = log_lines(project, name);
        assert_eq!(lines.len(), MAX_LOG_LINES);
        assert_eq!(lines[0], "1");
        assert_eq!(lines.last().unwrap(), "Finished dev profile");
        assert!(!is_active(project, name));
        lock().remove(&key);
    }

    #[test]
    fn cleanup_requires_current_unshared_run_and_releases_dead_turns() {
        use std::sync::Arc;
        let project = "test-shared-cleanup";
        let key = run_key(project, "Dev");
        let a = Arc::new(());
        let b = Arc::new(());
        let caller = Arc::downgrade(&a);
        lock().insert(key.clone(), Log {
            generation: 7, running: true, tab_id: Some(88), ..Default::default()
        });
        for turn in [&a, &b, &b] {
            attach_agent(project, "Dev", Some(7), &Arc::downgrade(turn)).unwrap();
        }
        let status = || with_usage(project, "Dev", Some(&caller), json!({"runId":7}));
        assert_eq!(status()["otherAgentCount"], 1);
        for flag in ["canStop", "canRestart", "canClose"] { assert_eq!(status()[flag], false); }
        assert_eq!(cleanup(project, "Dev", 7, &caller).unwrap_err(), SHARED);
        assert_eq!(shutdown_run(project, "Dev", Some(7), true, Some(&caller)).unwrap_err(), SHARED);
        drop(b);
        assert_eq!(status()["canClose"], true);
        assert!(cleanup(project, "Dev", 6, &caller).is_err());
        assert!(lock()[&key].running);
        assert_eq!(cleanup(project, "Dev", 7, &caller).unwrap(), Some(88));
        assert_eq!(cleanup(project, "Dev", 7, &caller).unwrap(), Some(88));
        assert!(lock().remove(&key).unwrap().stopped);
    }

    #[test]
    fn cleanup_keeps_a_dependency_attached_by_another_turn() {
        use std::sync::Arc;
        let project = "test-attached-child";
        let root = run_key(project, "root");
        let child = run_key(project, "server");
        let a = Arc::new(());
        let b = Arc::new(());
        lock().insert(child.clone(), Log { generation: 5, running: true, ..Default::default() });
        lock().insert(root.clone(), Log {
            generation: 4, running: true,
            children: vec![Dependency { key: child.clone(), generation: 5, owned: true }],
            ..Default::default()
        });
        attach_agent(project, "root", Some(4), &Arc::downgrade(&a)).unwrap();
        assert_eq!(cleanup(project, "server", 5, &Arc::downgrade(&b)).unwrap_err(), SHARED);
        attach_agent(project, "server", Some(5), &Arc::downgrade(&b)).unwrap();
        cleanup(project, "root", 4, &Arc::downgrade(&a)).unwrap();
        assert!(lock().remove(&child).unwrap().running);
        lock().remove(&root);
    }

    #[test]
    fn cleanup_timeout_retains_tab_and_blocks_racing_attachment() {
        use std::sync::Arc;
        let project = "test-cleanup-timeout";
        let key = run_key(project, "Dev");
        let owner = Arc::new(());
        let caller = Arc::downgrade(&owner);
        lock().insert(key.clone(), Log {
            generation: 7, running: true, terminal_id: Some(u64::MAX - 99),
            tab_id: Some(45), ..Default::default()
        });
        let worker = thread::spawn(move || cleanup(project, "Dev", 7, &caller));
        let deadline = Instant::now() + Duration::from_secs(2);
        while !lock()[&key].draining {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert!(attach_agent(project, "Dev", Some(7), &Arc::downgrade(&owner)).is_err());
        assert!(cleanup(project, "Dev", 7, &Arc::downgrade(&owner)).is_err());
        assert!(worker.join().unwrap().unwrap_err().contains("Timed out"));
        let run = lock().remove(&key).unwrap();
        assert!(run.running && !run.draining);
        assert_eq!(run.tab_id, Some(45));
    }

    #[test]
    fn restart_waits_for_terminal_shutdown_and_stop_cancels_replacement() {
        let project = "test-shutdown";
        let key = run_key(project, "server");
        let session = u64::MAX - 2;
        lock().insert(key.clone(), Log {
            generation: 23, running: true, process_started: true,
            terminal_id: Some(session), ..Default::default()
        });
        let restart = thread::spawn(move || stop_run(project, "server", Some(23)));
        let deadline = Instant::now() + Duration::from_secs(2);
        while !lock()[&key].restarting {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert!(!restart.is_finished());
        assert!(!terminal_started(project, "server", 23, session));
        terminal_closed(session);
        restart.join().unwrap().unwrap();
        assert_eq!(phase(&lock()[&key]), "restarting");
        stop(project, "server").unwrap();
        assert_eq!(phase(&lock()[&key]), "stopped");
        lock().remove(&key);
    }

    #[test]
    fn finished_compound_command_cannot_be_claimed_by_a_late_fallback() {
        let project = "test-late-fallback";
        let key = run_key(project, "group");
        lock().insert(key.clone(), Log {
            generation: 17, compound: true, running: true, command_done: true,
            ..Default::default()
        });
        assert!(attach_terminal(project, "group", 91, 17).is_err());
        assert!(lock().remove(&key).unwrap().terminal_id.is_none());
    }

    #[test]
    fn parallel_and_sequence_gates() {
        assert!(can_launch(false, false, true));
        assert!(can_launch(false, false, false));
        assert!(!can_launch(true, false, false));
        assert!(!can_launch(true, true, true));
        assert!(can_launch(true, true, false));
    }

    #[test]
    fn partial_failure_clears_after_child_replacement() {
        let mut logs: std::collections::HashMap<String, Log> = std::collections::HashMap::new();
        let mut children = Vec::new();
        for key in ["backend", "frontend"] {
            children.push(Dependency { key: key.into(), owned: true, generation: 1 });
            logs.insert(key.into(), Log {
                name: key.into(), generation: 1, running: true, ready: true, ..Default::default()
            });
        }
        assert_eq!(dependency_state(&logs, &children), (true, true, None));
        let backend = logs.get_mut("backend").unwrap();
        backend.running = false;
        backend.error = Some("Exit 1".into());
        let (busy, _, error) = dependency_state(&logs, &children);
        assert!(busy);
        assert_eq!(error.as_deref(), Some("backend failed: Exit 1"));
        logs.insert("backend".into(), Log { generation: 2, running: true, ..Default::default() });
        assert!(dependency_state(&logs, &children).2.is_some());
        children[0].generation = 2;
        assert_eq!(dependency_state(&logs, &children), (true, false, None));
    }

    #[test]
    fn stopping_a_nested_group_preserves_shared_and_independent_runs() {
        let project = "test-nested-stop";
        let key = |name| run_key(project, name);
        let edge = |name, owned| Dependency { key: key(name), generation: 5, owned };
        for (name, children) in [
            ("root", vec![edge("nested", true), edge("independent", false)]),
            ("nested", vec![edge("shared", true)]),
            ("other", vec![edge("shared", false)]),
            ("shared", vec![]), ("independent", vec![]),
        ] {
            lock().insert(key(name), Log { name: name.into(), generation: 5, running: true, children, ..Default::default() });
        }
        assert!(stop_run(project, "root", Some(4)).is_err());
        stop_run(project, "root", Some(5)).unwrap();
        assert_eq!(phase(&lock()[&key("root")]), "restarting");
        stop(project, "root").unwrap();
        assert_eq!(phase(&lock()[&key("root")]), "stopped");
        assert!(!is_active(project, "nested"));
        assert!(is_active(project, "shared"));
        assert!(is_active(project, "independent"));
        stop(project, "other").unwrap();
        assert!(!is_active(project, "shared"));
        lock().retain(|k, _| !k.starts_with(project));
    }

    #[test]
    fn ansi_codes_are_stripped_for_ready_patterns() {
        assert_eq!(strip_ansi("\u{1b}[32mready\u{1b}[0m in 3s"), "ready in 3s");
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn extracts_localhost_urls_from_task_output() {
        let project = "test-url-extract";
        let name = "vite";
        let key = run_key(project, name);
        lock().insert(
            key.clone(),
            Log {
                name: name.into(),
                generation: 1,
                running: true,
                process_started: true,
                background: true,
                ..Default::default()
            },
        );
        terminal_line(project, name, 1, "  ➜  Local:   \x1b[36mhttp://localhost:5173/\x1b[0m");
        terminal_line(project, name, 1, "  ➜  API:     http://127.0.0.1:4000/api");
        let snap = snapshots(project);
        assert_eq!(snap[0].urls, vec!["http://localhost:5173/", "http://127.0.0.1:4000/api"]);
        lock().remove(&key);
    }

    #[test]
    fn task_approval_respond_and_cancel_by_turn() {
        let (tx1, rx1) = mpsc::channel();
        let (tx2, rx2) = mpsc::channel();
        let (tx3, rx3) = mpsc::channel();
        {
            let mut approvals = pending_approvals().lock().unwrap();
            approvals.insert(
                "task-perm-test-1".into(),
                PendingTaskApproval {
                    app: None,
                    turn_id: Some("turn-a".into()),
                    project: "repo".into(),
                    agent: None,
                    session: None,
                    rule: PermissionRule { key: "cmd:test".into(), label: "test".into() },
                    sender: tx1,
                },
            );
            approvals.insert(
                "task-perm-test-2".into(),
                PendingTaskApproval {
                    app: None,
                    turn_id: Some("turn-a".into()),
                    project: "repo".into(),
                    agent: None,
                    session: None,
                    rule: PermissionRule { key: "cmd:test2".into(), label: "test2".into() },
                    sender: tx2,
                },
            );
            approvals.insert(
                "task-perm-test-3".into(),
                PendingTaskApproval {
                    app: None,
                    turn_id: Some("turn-b".into()),
                    project: "repo".into(),
                    agent: None,
                    session: None,
                    rule: PermissionRule { key: "cmd:test3".into(), label: "test3".into() },
                    sender: tx3,
                },
            );
        }
        assert!(has_pending_approval("task-perm-test-1"));
        respond_approval("task-perm-test-1", true, Some("once"), None).unwrap();
        assert!(!has_pending_approval("task-perm-test-1"));
        assert_eq!(rx1.recv().unwrap(), Ok(true));
        assert!(respond_approval("task-perm-test-1", true, Some("once"), None).is_err());

        cancel_approvals_for_turn("turn-a");
        assert!(!has_pending_approval("task-perm-test-2"));
        assert!(rx2.recv().unwrap().is_err());
        assert!(has_pending_approval("task-perm-test-3"));

        respond_approval("task-perm-test-3", false, Some("deny"), None).unwrap();
        assert_eq!(rx3.recv().unwrap(), Ok(false));
    }
}
