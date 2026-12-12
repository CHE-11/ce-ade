//! Runs and stops the tasks declared in `<project>/.ce-ade/tasks.yml`.
//!
//! A task with `dependsOn` runs its dependencies first, in parallel or in
//! sequence. A dependency counts as done when it exits cleanly, or when a
//! background task prints a line that matches its ready pattern.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::app_settings::McpPair;
use crate::project_ade::{self, ProjectTask, project_key};

/// Processes, not counting compound tasks that only wait on their dependencies.
const MAX_RUNNING: usize = 16;
const MAX_LOG_LINES: usize = 400;
const MAX_LINE: usize = 4000;
const POLL: Duration = Duration::from_millis(150);

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

struct Log {
    name: String,
    generation: u64,
    lines: Vec<String>,
    running: bool,
    stopped: bool,
    exit_code: Option<i32>,
    error: Option<String>,
    pid: Option<u32>,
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
    pub name: String,
    pub run_id: u64,
    pub stopped: bool,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskOutput {
    project: String,
    name: String,
    line: String,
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

fn external() -> &'static Mutex<HashSet<String>> {
    static EXTERNAL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    EXTERNAL.get_or_init(|| Mutex::new(HashSet::new()))
}

fn external_lock() -> std::sync::MutexGuard<'static, HashSet<String>> {
    external()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn external_key(project: &str, name: &str) -> String {
    format!("{}\n{}", project_key(project), name.to_ascii_lowercase())
}

/// Records a task the Tasks panel started in a terminal, so another start does not launch a second copy.
pub fn note_external(project: &str, name: &str, running: bool) {
    if running {
        let mut logs = lock();
        let key = run_key(project, name);
        if logs.get(&key).is_some_and(|log| !log.running) {
            logs.remove(&key);
        }
    }
    let key = external_key(project, name);
    let mut set = external_lock();
    if running {
        set.insert(key);
    } else {
        set.remove(&key);
    }
}

fn externally_running(project: &str, name: &str) -> bool {
    external_lock().contains(&external_key(project, name))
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
    externally_running(project, name)
        || run_state(project, name).is_some_and(|(running, _, _)| running)
}

pub fn is_ready(project: &str, name: &str) -> bool {
    run_state(project, name).is_some_and(|(_, ready, _)| ready)
}

pub fn attach_terminal(project: &str, name: &str, id: u64) -> Result<u64, String> {
    let task = project_ade::all_tasks(project)?
        .into_iter().find(|task| task.name == name)
        .ok_or_else(|| format!("No task named {name}"))?;
    let mut logs = lock();
    let key = run_key(project, name);
    if logs.get(&key).is_some_and(|log| log.running) {
        return Err(format!("{name} is already running"));
    }
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    logs.insert(key, Log {
        name: name.to_string(), generation, lines: Vec::new(), running: true,
        stopped: false, exit_code: None, error: None, pid: None,
        terminal_id: Some(id),
        background: task.is_background,
        ready_pattern: Regex::new(&task.ready_pattern).ok().filter(|_| !task.ready_pattern.is_empty()),
        ready: task.is_background && task.ready_pattern.is_empty(),
        compound: false, children: Vec::new(),
    });
    Ok(generation)
}

pub fn terminal_line(app: &AppHandle, project: &str, name: &str, generation: u64, line: &str) {
    push_line(app, project, name, &run_key(project, name), generation,
        strip_ansi(line).chars().take(MAX_LINE).collect());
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
        note_external(project, name, false);
    }
    let error = code.filter(|code| *code != 0).map(|code| format!("Exited with code {code}"));
    finish(app, project, name, &key, generation, code, error);
}

pub fn terminal_closed(id: u64) {
    let mut logs = lock();
    for (key, log) in logs.iter_mut() {
        if log.terminal_id == Some(id) && log.running {
            log.stopped = true;
            log.running = false;
            log.ready = false;
            log.terminal_id = None;
            if let Some((project, name)) = key.split_once('\n') {
                note_external(project, name, false);
            }
        }
    }
}

pub fn terminal_failed(app: &AppHandle, project: &str, name: &str, generation: u64, error: String) {
    note_external(project, name, false);
    finish(app, project, name, &run_key(project, name), generation, None, Some(error));
}

pub fn phase(project: &str, name: &str) -> &'static str {
    let logs = lock();
    match find_log(&logs, project, name) {
        Some(log) if log.running && log.ready && (log.background || log.compound) => "ready",
        Some(log) if log.running => "running",
        Some(log) if log.stopped => "cancelled",
        Some(log) if log.error.is_some() => "failed",
        Some(log) if log.exit_code == Some(0) || log.compound => "completed",
        _ if externally_running(project, name) => "starting",
        _ => "unknown",
    }
}

pub fn wait_for_agent(project: &str, name: &str, timeout: Duration) {
    let Ok(tasks) = project_ade::all_tasks(project) else {
        return;
    };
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
        } else if !externally_running(project, &task.name) {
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
    start(&app, project, name, &tasks).map(|_| ())
}

/// Starts a task unless it is already running. Returns whether this call started it.
fn start(
    app: &AppHandle,
    project: &str,
    name: &str,
    tasks: &[ProjectTask],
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
        if logs.get(&key).is_some_and(|log| log.running) || externally_running(project, &task.name)
        {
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
                name: task.name.clone(),
                generation,
                lines: Vec::new(),
                running: true,
                stopped: false,
                exit_code: None,
                error: None,
                pid: None,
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
    push_line(
        app,
        project,
        &task.name,
        key,
        generation,
        "Dependencies are ready.".into(),
    );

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
        push_line(
            app,
            project,
            &task.name,
            key,
            generation,
            format!("> {dependency}"),
        );
        let started = start(app, project, dependency, tasks)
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
    let mut child = match shell(cwd, &task.command, &task.env).spawn() {
        Ok(child) => child,
        Err(error) => {
            let message = format!("Could not start {}: {error}", task.name);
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
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let pid = child.id();
    let stopped = {
        let mut logs = lock();
        match logs.get_mut(key) {
            Some(log) if log.generation == generation => {
                log.pid = Some(pid);
                if task.is_background && log.ready_pattern.is_none() {
                    log.ready = true;
                }
                log.stopped
            }
            _ => false,
        }
    };
    if stopped {
        kill_pid(pid);
    }

    let mut readers = Vec::new();
    for reader in [
        stdout.map(|out| Box::new(out) as Box<dyn Read + Send>),
        stderr.map(|err| Box::new(err) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        readers.push(spawn_reader(
            app.clone(),
            project.to_string(),
            task.name.clone(),
            key.to_string(),
            generation,
            reader,
        ));
    }

    let app_wait = app.clone();
    let project_wait = project.to_string();
    let name_wait = task.name.clone();
    let key_wait = key.to_string();
    let spawned = thread::Builder::new()
        .name(format!("task-{pid}"))
        .spawn(move || {
            let status = child.wait();
            for reader in readers.into_iter().flatten() {
                let _ = reader.join();
            }
            let stopped = lock()
                .get(&key_wait)
                .is_some_and(|log| log.stopped && log.generation == generation);
            let (code, error) = if stopped {
                (None, None)
            } else {
                match status {
                    Ok(status) if status.success() => (status.code(), None),
                    Ok(status) => {
                        let code = status.code();
                        let error = Some(match code {
                            Some(value) => format!("Exited with code {value}"),
                            None => "Stopped.".to_string(),
                        });
                        (code, error)
                    }
                    Err(error) => (None, Some(format!("Could not wait for the task: {error}"))),
                }
            };
            finish(
                &app_wait,
                &project_wait,
                &name_wait,
                &key_wait,
                generation,
                code,
                error,
            );
        });
    if let Err(error) = spawned {
        kill_pid(pid);
        let message = format!("Could not start {}: {error}", task.name);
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
    Ok(())
}

pub fn stop(project: &str, name: &str) -> Result<(), String> {
    let key = run_key(project, name);
    let (pid, terminal_id, children) = {
        let mut logs = lock();
        let Some(log) = logs.get_mut(&key) else {
            return Ok(());
        };
        if !log.running {
            return Ok(());
        }
        log.stopped = true;
        let children: Vec<String> = log
            .children
            .iter()
            .filter(|(_, started)| *started)
            .map(|(name, _)| name.clone())
            .collect();
        (log.pid, log.terminal_id, children)
    };
    if let Some(pid) = pid {
        kill_pid(pid);
    }
    if let Some(id) = terminal_id {
        crate::terminal::close_session(id);
    }
    for child in children {
        stop(project, &child)?;
    }
    Ok(())
}

pub fn stop_all() {
    let pids: Vec<u32> = lock().values().filter_map(|log| log.pid).collect();
    for pid in pids {
        kill_pid(pid);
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
        log.exit_code = code;
        log.error = error.clone();
        log.pid = None;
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

fn push_line(app: &AppHandle, project: &str, name: &str, key: &str, generation: u64, line: String) {
    {
        let mut logs = lock();
        let Some(log) = logs.get_mut(key) else {
            return;
        };
        if log.generation != generation {
            return;
        }
        if !log.ready
            && log
                .ready_pattern
                .as_ref()
                .is_some_and(|pattern| pattern.is_match(&strip_ansi(&line)))
        {
            log.ready = true;
        }
        log.lines.push(line.clone());
        if log.lines.len() > MAX_LOG_LINES {
            let extra = log.lines.len() - MAX_LOG_LINES;
            log.lines.drain(0..extra);
        }
    }
    let _ = app.emit(
        "task-output",
        TaskOutput {
            project: project.to_string(),
            name: name.to_string(),
            line,
        },
    );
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

fn spawn_reader(
    app: AppHandle,
    project: String,
    name: String,
    key: String,
    generation: u64,
    reader: impl Read + Send + 'static,
) -> Option<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name(format!("task-log-{generation}"))
        .spawn(move || {
            let mut reader = BufReader::new(reader);
            let mut buffer = Vec::new();
            loop {
                buffer.clear();
                match reader.read_until(b'\n', &mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if buffer.last() == Some(&b'\n') {
                            buffer.pop();
                        }
                        if buffer.last() == Some(&b'\r') {
                            buffer.pop();
                        }
                        let mut line = String::from_utf8_lossy(&buffer).into_owned();
                        if line.chars().count() > MAX_LINE {
                            line = line.chars().take(MAX_LINE).collect();
                            line.push('…');
                        }
                        push_line(&app, &project, &name, &key, generation, line);
                    }
                }
            }
        })
        .ok()
}

fn shell(cwd: &Path, script: &str, env: &[McpPair]) -> Command {
    let mut command = platform_shell(script);
    command.current_dir(cwd);
    for pair in env {
        command.env(&pair.name, &pair.value);
    }
    command.stdin(Stdio::null());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    hide_window(&mut command);
    command
}

#[cfg(windows)]
fn platform_shell(script: &str) -> Command {
    let wrapped = format!(
        "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()\r\n{script}"
    );
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        &wrapped,
    ]);
    command
}

#[cfg(not(windows))]
fn platform_shell(script: &str) -> Command {
    use std::os::unix::process::CommandExt;
    let mut command = Command::new("sh");
    command.args(["-lc", script]);
    command.process_group(0);
    command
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

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_window(&mut command);
        let _ = command.status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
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
