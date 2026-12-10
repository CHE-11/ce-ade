//! Runs and stops the tasks declared in `<project>/.ce-ade/tasks.yml`.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::project_ade::{self, project_key};

const MAX_RUNNING: usize = 16;
const MAX_LOG_LINES: usize = 400;
const MAX_LINE: usize = 4000;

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
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSnapshot {
    pub name: String,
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
    let task = project_ade::task_named(project, name)?;
    if !Path::new(project).is_dir() {
        return Err(format!("Folder does not exist: {project}"));
    }
    let key = run_key(project, &task.name);
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    {
        let mut logs = lock();
        if logs.get(&key).is_some_and(|log| log.running) {
            return Ok(());
        }
        let running = logs.values().filter(|log| log.running).count();
        if running >= MAX_RUNNING {
            return Err("Too many tasks are running. Stop one first.".into());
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
            },
        );
    }

    let mut child = match shell(Path::new(project), &task.command).spawn() {
        Ok(child) => child,
        Err(error) => {
            fail_start(
                &key,
                generation,
                format!("Could not start {}: {error}", task.name),
            );
            return Err(format!("Could not start {}: {error}", task.name));
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let pid = child.id();
    let stopped = {
        let mut logs = lock();
        match logs.get_mut(&key) {
            Some(log) if log.generation == generation => {
                log.pid = Some(pid);
                log.stopped
            }
            _ => false,
        }
    };
    if stopped {
        kill_pid(pid);
    }

    if let Some(stdout) = stdout {
        spawn_reader(
            app.clone(),
            project.to_string(),
            task.name.clone(),
            key.clone(),
            generation,
            stdout,
        );
    }
    if let Some(stderr) = stderr {
        spawn_reader(
            app.clone(),
            project.to_string(),
            task.name.clone(),
            key.clone(),
            generation,
            stderr,
        );
    }

    let app_wait = app.clone();
    let project_wait = project.to_string();
    let name_wait = task.name.clone();
    let key_wait = key.clone();
    let spawned = thread::Builder::new()
        .name(format!("task-{pid}"))
        .spawn(move || {
            let status = child.wait();
            let (code, error, running_generation) = {
                let logs = lock();
                let current = logs.get(&key_wait);
                let generation_now = current.map(|log| log.generation);
                let stopped =
                    current.is_some_and(|log| log.stopped && log.generation == generation);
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
                (code, error, generation_now)
            };
            if running_generation != Some(generation) {
                return;
            }
            {
                let mut logs = lock();
                if let Some(log) = logs.get_mut(&key_wait) {
                    if log.generation == generation {
                        log.running = false;
                        log.exit_code = code;
                        log.error = error.clone();
                        log.pid = None;
                    }
                }
            }
            emit_status(&app_wait, &project_wait, &name_wait, false, code, error);
        });
    if let Err(error) = spawned {
        kill_pid(pid);
        let message = format!("Could not start {}: {error}", task.name);
        fail_start(&key, generation, message.clone());
        return Err(message);
    }
    Ok(())
}

pub fn stop(project: &str, name: &str) -> Result<(), String> {
    let key = run_key(project, name);
    let pid = {
        let mut logs = lock();
        let Some(log) = logs.get_mut(&key) else {
            return Ok(());
        };
        if !log.running {
            return Ok(());
        }
        log.stopped = true;
        log.pid
    };
    if let Some(pid) = pid {
        kill_pid(pid);
    }
    Ok(())
}

pub fn stop_all() {
    let pids: Vec<u32> = lock().values().filter_map(|log| log.pid).collect();
    for pid in pids {
        kill_pid(pid);
    }
}

fn fail_start(key: &str, generation: u64, error: String) {
    let mut logs = lock();
    if let Some(log) = logs.get_mut(key) {
        if log.generation == generation {
            log.running = false;
            log.error = Some(error);
            log.pid = None;
        }
    }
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

fn spawn_reader(
    app: AppHandle,
    project: String,
    name: String,
    key: String,
    generation: u64,
    reader: impl Read + Send + 'static,
) {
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
        .ok();
}

fn shell(cwd: &Path, script: &str) -> Command {
    let mut command = platform_shell(script);
    command.current_dir(cwd);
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
