//! Runs and stops the tasks declared in `<project>/.ce-ade/tasks.yml`.
//!
//! A task with `dependsOn` runs its dependencies first, in parallel or in
//! sequence. A dependency counts as done when it exits cleanly, or when a
//! background task prints a line that matches its ready pattern.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::project_ade::{self, ProjectTask, project_key};

/// Processes, not counting compound tasks that only wait on their dependencies.
const MAX_RUNNING: usize = 16;
const MAX_LOG_LINES: usize = 400;
const MAX_LINE: usize = 4000;
const POLL: Duration = Duration::from_millis(150);

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

struct Log {
    temporary: Option<ProjectTask>,
    source: Option<String>,
    name: String,
    generation: u64,
    lines: Vec<String>,
    running: bool,
    stopped: bool,
    exit_code: Option<i32>,
    error: Option<String>,
    terminal_id: Option<u64>,
    background: bool,
    ready_pattern: Option<Regex>,
    /// A background task matched its ready pattern, or a compound task finished its dependencies.
    ready: bool,
    compound: bool,
    /// Dependencies of this run, and whether this run started them (stop leaves the others alone).
    children: Vec<(String, bool)>,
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
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskStatus {
    project: String,
    name: String,
    running: bool,
    exit_code: Option<i32>,
    error: Option<String>,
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
    find_log(&logs, project, name).map(|log| (log.running, log.ready, log.error.clone()))
}

pub fn is_active(project: &str, name: &str) -> bool {
    run_state(project, name).is_some_and(|(running, _, _)| running)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskTerminalRequest {
    project: String,
    task: ProjectTask,
    run_id: u64,
}

pub fn attach_terminal(project: &str, name: &str, id: u64, run_id: Option<u64>) -> Result<u64, String> {
    let mut logs = lock();
    let key = run_key(project, name);
    if let Some(run_id) = run_id {
        let log = logs.get_mut(&key).ok_or_else(|| format!("{name} is no longer running"))?;
        if log.generation != run_id || !log.running || log.stopped || log.terminal_id.is_some() {
            return Err(format!("{name} is no longer waiting for a terminal"));
        }
        log.terminal_id = Some(id);
        if log.background && log.ready_pattern.is_none() {
            log.ready = true;
        }
        return Ok(run_id);
    }
    drop(logs);
    let task = project_ade::all_tasks(project)?
        .into_iter().find(|task| task.name == name)
        .ok_or_else(|| format!("No task named {name}"))?;
    let mut logs = lock();
    if logs.get(&key).is_some_and(|log| log.running) {
        // A backend launch won the race with a local terminal opening.
        return Err("TASK_ALREADY_RUNNING".into());
    }
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    logs.insert(key, Log {
        temporary: None,
        source: None,
        name: name.to_string(), generation, lines: Vec::new(), running: true,
        stopped: false, exit_code: None, error: None,
        terminal_id: Some(id),
        background: task.is_background,
        ready_pattern: Regex::new(&task.ready_pattern).ok().filter(|_| !task.ready_pattern.is_empty()),
        ready: task.is_background && task.ready_pattern.is_empty(),
        compound: false, children: Vec::new(),
    });
    Ok(generation)
}

pub fn terminal_line(project: &str, name: &str, generation: u64, line: &str) {
    let cleaned: String = strip_ansi(line).chars().take(MAX_LINE).collect();
    push_line(&run_key(project, name), generation, cleaned);
}

pub fn terminal_is_active(project: &str, name: &str, generation: u64) -> bool {
    find_log(&lock(), project, name).is_some_and(|log| log.generation == generation && log.running)
}

pub fn terminal_finished(app: &AppHandle, project: &str, name: &str, generation: u64, code: Option<i32>) {
    let key = run_key(project, name);
    {
        let mut logs = lock();
        let Some(log) = logs.get_mut(&key).filter(|log| log.generation == generation) else { return; };
        log.stopped |= code.is_none();
    }
    let error = code.filter(|code| *code != 0).map(|code| format!("Exited with code {code}"));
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
        }
    }
}

pub fn terminal_failed(app: &AppHandle, project: &str, name: &str, generation: u64, error: String) {
    finish(app, project, name, &run_key(project, name), generation, None, Some(error));
}

fn phase(log: &Log) -> &'static str {
    match log {
        log if log.running && log.ready && (log.background || log.compound) => "ready",
        log if log.running => "running",
        log if log.stopped => "cancelled",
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
            running: log.running,
            exit_code: log.exit_code,
            error: log.error.clone(),
        })
        .collect();
    runs.sort_by(|left, right| left.name.cmp(&right.name));
    runs
}

pub fn log_lines(project: &str, name: &str) -> Vec<String> {
    lock()
        .get(&run_key(project, name))
        .map(|log| log.lines.clone())
        .unwrap_or_default()
}

pub fn run(app: AppHandle, project: &str, name: &str) -> Result<(), String> {
    if !Path::new(project).is_dir() {
        return Err(format!("Folder does not exist: {project}"));
    }
    let tasks = project_ade::all_tasks(project)?;
    start(&app, project, name, &tasks, false, None).map(|_| ())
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
pub fn run_parallel(app: &AppHandle, project: &str, source: &str, reveal: bool) -> Result<String, String> {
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
    if !start(app, project, &name, &tasks, true, Some(source))? {
        return Err("Another task took the terminal name. Try again.".into());
    }
    Ok(name)
}

pub fn run_agent(app: &AppHandle, project: &str, name: &str, command: Option<&str>, reveal: bool, restart: Option<u64>) -> Result<(), String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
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
        if reveal {
            let _ = app.emit("task-reveal", (project, name));
        }
        return Ok(());
    }
    let custom = temporary && source.is_none();
    if custom {
        let prompt = format!("Run this agent command in the built-in terminal?\n\nFolder: {project}\n\n{}", task.command);
        if !app.dialog().message(prompt).title("Agent terminal task")
            .buttons(MessageDialogButtons::OkCancel).blocking_show() {
            return Err("Terminal command declined.".into());
        }
    }
    if let Some(expected) = restart {
        stop_run(project, name, Some(expected))?;
    }
    task.presentation.focus = custom || reveal;
    let started = start(app, project, name, &tasks, temporary, source.as_deref())?;
    if !started && reveal {
        let _ = app.emit("task-reveal", (project, name));
    }
    Ok(())
}

/// Starts a task unless it is already running. Returns whether this call started it.
fn start(
    app: &AppHandle,
    project: &str,
    name: &str,
    tasks: &[ProjectTask],
    temporary: bool,
    source: Option<&str>,
) -> Result<bool, String> {
    let task = tasks
        .iter()
        .find(|task| task.name == name)
        .cloned()
        .ok_or_else(|| format!("No task named \"{name}\" in .ce-ade/tasks.yml."))?;
    let key = run_key(project, &task.name);
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    let compound = !task.depends_on.is_empty();
    {
        let mut logs = lock();
        if logs.get(&key).is_some_and(|log| log.running) {
            return Ok(false);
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
        logs.insert(
            key.clone(),
            Log {
                temporary: temporary.then(|| task.clone()),
                source: source.map(str::to_owned),
                name: task.name.clone(),
                generation,
                lines: Vec::new(),
                running: true,
                stopped: false,
                exit_code: None,
                error: None,
                terminal_id: None,
                background: task.is_background,
                ready_pattern: (!task.ready_pattern.is_empty())
                    .then(|| Regex::new(&task.ready_pattern).ok())
                    .flatten(),
                ready: false,
                compound,
                children: Vec::new(),
            },
        );
    }
    emit_status(app, project, &task.name, true, None, None);

    if !compound {
        spawn_process(app, project, &task, &key, generation)?;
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
fn coordinate(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    tasks: &[ProjectTask],
    key: &str,
    generation: u64,
) {
    if let Err(error) = run_dependencies(app, project, task, tasks, key, generation) {
        let error = (!is_stopped(key, generation)).then_some(error);
        finish(app, project, &task.name, key, generation, None, error);
        return;
    }
    if !task.command.is_empty() {
        let _ = spawn_process(app, project, task, key, generation);
        return;
    }
    {
        let mut logs = lock();
        match logs.get_mut(key) {
            Some(log) if log.generation == generation => log.ready = true,
            _ => return,
        }
    }
    push_line(key, generation, "Dependencies are ready.".into());

    let children: Vec<String> = loop {
        thread::sleep(POLL);
        let logs = lock();
        let Some(log) = logs.get(key).filter(|log| log.generation == generation) else {
            return;
        };
        if log.stopped {
            break Vec::new();
        }
        let names: Vec<String> = log.children.iter().map(|(name, _)| name.clone()).collect();
        let busy = names.iter().any(|name| {
            logs.get(&run_key(project, name))
                .is_some_and(|child| child.running)
        });
        if !busy {
            break names;
        }
    };
    let error = {
        let logs = lock();
        children.iter().find_map(|name| {
            logs.get(&run_key(project, name))
                .and_then(|child| child.error.as_ref())
                .map(|error| format!("\"{name}\" failed: {error}"))
        })
    };
    finish(app, project, &task.name, key, generation, None, error);
}

fn run_dependencies(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    tasks: &[ProjectTask],
    key: &str,
    generation: u64,
) -> Result<(), String> {
    let sequence = task.depends_order == "sequence";
    let mut waiting = Vec::new();
    for dependency in &task.depends_on {
        if is_stopped(key, generation) {
            return Err("Stopped.".into());
        }
        push_line(key, generation, format!("> {dependency}"));
        let started = start(app, project, dependency, tasks, false, None)
            .map_err(|error| format!("Could not start \"{dependency}\": {error}"))?;
        {
            let mut logs = lock();
            if let Some(log) = logs.get_mut(key).filter(|log| log.generation == generation) {
                log.children.push((dependency.clone(), started));
            }
        }
        if sequence {
            wait_for(project, dependency, key, generation)?;
        } else {
            waiting.push(dependency);
        }
    }
    for dependency in waiting {
        wait_for(project, dependency, key, generation)?;
    }
    Ok(())
}

/// Waits until a dependency exits cleanly or reports ready.
fn wait_for(project: &str, name: &str, parent: &str, generation: u64) -> Result<(), String> {
    let key = run_key(project, name);
    loop {
        {
            let logs = lock();
            match logs.get(parent) {
                Some(log) if log.generation == generation && !log.stopped => {}
                _ => return Err("Stopped.".into()),
            }
            let Some(log) = logs.get(&key) else {
                return Err(format!("\"{name}\" did not start."));
            };
            if log.ready {
                return Ok(());
            }
            if !log.running {
                return match &log.error {
                    Some(error) => Err(format!("\"{name}\" failed: {error}")),
                    None if log.stopped => Err(format!("\"{name}\" was stopped.")),
                    None => Ok(()),
                };
            }
        }
        thread::sleep(POLL);
    }
}

fn is_stopped(key: &str, generation: u64) -> bool {
    lock()
        .get(key)
        .is_none_or(|log| log.generation != generation || log.stopped)
}

fn spawn_process(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    key: &str,
    generation: u64,
) -> Result<(), String> {
    let cwd = Path::new(&task.cwd);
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
    if let Err(error) = app.emit("task-terminal-request", TaskTerminalRequest {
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
                Some(log) if log.generation == generation && log.running && log.terminal_id.is_some() => return,
                Some(log) if log.generation == generation && log.running => {}
                _ => return,
            }
            drop(state);
            if attempt % 10 == 9 {
                let _ = app_wait.emit("task-terminal-request", TaskTerminalRequest {
                    project: project_wait.clone(),
                    task: task_wait.clone(),
                    run_id: generation,
                });
            }
        }
        if !lock().get(&key_wait).is_some_and(|log| {
            log.generation == generation && log.running && log.terminal_id.is_none()
        }) {
            return;
        }
        let owner = crate::terminal::TaskOwner {
            project: project_wait.clone(),
            name: task_wait.name.clone(),
            run_id: Some(generation),
        };
        if let Err(error) = crate::terminal::open_session(
            app_wait.clone(),
            Path::new(&task_wait.cwd),
            24,
            100,
            None,
            Some(&task_wait.command),
            &task_wait.env,
            Some(owner),
        ) {
            finish(
                &app_wait,
                &project_wait,
                &task_wait.name,
                &key_wait,
                generation,
                None,
                Some(format!("Could not open a terminal for this task: {error}")),
            );
        }
    });
    Ok(())
}

pub fn stop(project: &str, name: &str) -> Result<(), String> {
    stop_run(project, name, None)
}

fn stop_run(project: &str, name: &str, expected: Option<u64>) -> Result<(), String> {
    let key = run_key(project, name);
    let (terminal_id, children) = {
        let mut logs = lock();
        if expected.is_some() && logs.get(&key).map(|log| log.generation) != expected {
            return Err("Task run changed. Check task_status before restarting.".into());
        }
        let Some(log) = logs.get_mut(&key) else {
            return Ok(());
        };
        if !log.running {
            return Ok(());
        }
        log.stopped = true;
        if log.terminal_id.is_none() {
            log.running = false;
            log.ready = false;
        }
        let children: Vec<String> = log
            .children
            .iter()
            .filter(|(_, started)| *started)
            .map(|(name, _)| name.clone())
            .collect();
        (log.terminal_id, children)
    };
    if let Some(id) = terminal_id {
        crate::terminal::close_session(id);
    }
    for child in children {
        stop(project, &child)?;
    }
    Ok(())
}

pub fn stop_all() {
    let ids: Vec<u64> = lock().values().filter_map(|log| log.terminal_id).collect();
    for id in ids {
        crate::terminal::close_session(id);
    }
}

/// Records the end of a run, unless a newer run of the same task has replaced it.
fn finish(
    app: &AppHandle,
    project: &str,
    name: &str,
    key: &str,
    generation: u64,
    code: Option<i32>,
    error: Option<String>,
) {
    {
        let mut logs = lock();
        let Some(log) = logs.get_mut(key) else {
            return;
        };
        if log.generation != generation || !log.running {
            return;
        }
        log.running = false;
        log.ready = false;
        log.terminal_id = None;
        log.exit_code = code;
        log.error = error.clone();
    }
    emit_status(app, project, name, false, code, error);
}

fn emit_status(
    app: &AppHandle,
    project: &str,
    name: &str,
    running: bool,
    exit_code: Option<i32>,
    error: Option<String>,
) {
    let _ = app.emit(
        "task-status",
        TaskStatus {
            project: project.to_string(),
            name: name.to_string(),
            running,
            exit_code,
            error,
        },
    );
}

fn push_line(key: &str, generation: u64, line: String) {
    let mut logs = lock();
    let Some(log) = logs.get_mut(key) else {
        return;
    };
    if log.generation != generation {
        return;
    }
    if log.running && !log.ready
        && log
            .ready_pattern
            .as_ref()
            .is_some_and(|pattern| pattern.is_match(&line))
    {
        log.ready = true;
    }
    log.lines.push(line);
    if log.lines.len() > MAX_LOG_LINES {
        let extra = log.lines.len() - MAX_LOG_LINES;
        log.lines.drain(0..extra);
    }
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
    use super::strip_ansi;

    #[test]
    fn ansi_codes_are_stripped_for_ready_patterns() {
        assert_eq!(strip_ansi("\u{1b}[32mready\u{1b}[0m in 3s"), "ready in 3s");
        assert_eq!(strip_ansi("plain"), "plain");
    }
}
