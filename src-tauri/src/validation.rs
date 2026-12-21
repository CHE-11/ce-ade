//! Deterministic, non-interactive validation check runner with bounded output,
//! concurrency limits, cancellation, timeouts, and diagnostic parsing.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const DEFAULT_TIMEOUT_SECS: u64 = 120;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationCheckSpec {
    pub id: String,
    pub name: String,
    pub command: String,
    pub cwd: String,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationRunRequest {
    pub run_id: String,
    pub project: String,
    pub checks: Vec<ValidationCheckSpec>,
    #[serde(default)]
    pub max_concurrency: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationCheckResult {
    pub id: String,
    pub name: String,
    pub command: String,
    pub cwd: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub output: String,
    pub summary: String,
    pub diagnostic_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationRunResult {
    pub run_id: String,
    pub status: String,
    pub duration_ms: u64,
    pub checks: Vec<ValidationCheckResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationProgressEvent {
    pub run_id: String,
    pub project: String,
    pub check: ValidationCheckResult,
}

struct RunControl {
    project: String,
    cancelled: AtomicBool,
    pids: Mutex<Vec<u32>>,
}

impl RunControl {
    fn new(project: &str) -> Self {
        Self {
            project: crate::project_ade::project_key(project),
            cancelled: AtomicBool::new(false),
            pids: Mutex::new(Vec::new()),
        }
    }

    fn register_pid(&self, pid: u32) {
        self.pids.lock().unwrap_or_else(|p| p.into_inner()).push(pid);
    }

    fn unregister_pid(&self, pid: u32) {
        let mut guard = self.pids.lock().unwrap_or_else(|p| p.into_inner());
        guard.retain(|&id| id != pid);
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pids: Vec<u32> = self.pids.lock().unwrap_or_else(|p| p.into_inner()).clone();
        for pid in pids {
            kill_pid(pid);
        }
    }
}

fn active_runs() -> &'static Mutex<HashMap<String, Arc<RunControl>>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Arc<RunControl>>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cancel(run_id: &str) {
    let control = active_runs()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(run_id)
        .cloned();
    if let Some(ctrl) = control {
        ctrl.cancel();
    }
}

pub fn cancel_all() {
    cancel_matching(None);
}

pub fn cancel_matching(project: Option<&str>) {
    let key = project.map(crate::project_ade::project_key);
    let controls: Vec<Arc<RunControl>> = active_runs()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .values()
        .filter(|ctrl| key.as_ref().is_none_or(|k| *k == ctrl.project))
        .cloned()
        .collect();
    for ctrl in controls {
        ctrl.cancel();
    }
}

pub fn run(app: Option<&AppHandle>, request: ValidationRunRequest) -> ValidationRunResult {
    let started = Instant::now();
    if request.checks.is_empty() {
        return ValidationRunResult {
            run_id: request.run_id,
            status: "inconclusive".into(),
            duration_ms: 0,
            checks: Vec::new(),
        };
    }

    let control = Arc::new(RunControl::new(&request.project));
    {
        active_runs()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(request.run_id.clone(), Arc::clone(&control));
    }

    let count = request.checks.len();
    let max_concurrency = request.max_concurrency.unwrap_or(2).clamp(1, 4).min(count);
    let results: Mutex<Vec<Option<ValidationCheckResult>>> = Mutex::new(vec![None; count]);
    let next_index = Mutex::new(0usize);

    thread::scope(|scope| {
        for _ in 0..max_concurrency {
            scope.spawn(|| loop {
                if control.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                let idx = {
                    let mut guard = next_index.lock().unwrap_or_else(|p| p.into_inner());
                    if *guard >= count {
                        break;
                    }
                    let current = *guard;
                    *guard += 1;
                    current
                };
                let spec = &request.checks[idx];
                emit_progress(
                    app,
                    &request.run_id,
                    &request.project,
                    ValidationCheckResult {
                        id: spec.id.clone(),
                        name: spec.name.clone(),
                        command: spec.command.clone(),
                        cwd: spec.cwd.clone(),
                        status: "running".into(),
                        exit_code: None,
                        duration_ms: 0,
                        output: String::new(),
                        summary: String::new(),
                        diagnostic_count: 0,
                    },
                );
                let result = execute_check(spec, &control);
                emit_progress(app, &request.run_id, &request.project, result.clone());
                let mut out = results.lock().unwrap_or_else(|p| p.into_inner());
                out[idx] = Some(result);
            });
        }
    });

    {
        active_runs()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&request.run_id);
    }

    let mut final_checks = Vec::with_capacity(count);
    let guard = results.into_inner().unwrap_or_else(|p| p.into_inner());
    for (idx, item) in guard.into_iter().enumerate() {
        if let Some(res) = item {
            final_checks.push(res);
        } else {
            let spec = &request.checks[idx];
            final_checks.push(ValidationCheckResult {
                id: spec.id.clone(),
                name: spec.name.clone(),
                command: spec.command.clone(),
                cwd: spec.cwd.clone(),
                status: "cancelled".into(),
                exit_code: None,
                duration_ms: 0,
                output: String::new(),
                summary: "Cancelled".into(),
                diagnostic_count: 0,
            });
        }
    }

    let overall_status = if control.cancelled.load(Ordering::SeqCst)
        || final_checks.iter().any(|c| c.status == "cancelled")
    {
        "cancelled"
    } else if final_checks.iter().any(|c| c.status == "failed") {
        "failed"
    } else if final_checks
        .iter()
        .any(|c| c.status == "timedOut" || c.status == "error")
    {
        "inconclusive"
    } else if !final_checks.is_empty() && final_checks.iter().all(|c| c.status == "passed") {
        "passed"
    } else {
        "inconclusive"
    };

    ValidationRunResult {
        run_id: request.run_id,
        status: overall_status.into(),
        duration_ms: started.elapsed().as_millis() as u64,
        checks: final_checks,
    }
}

fn emit_progress(app: Option<&AppHandle>, run_id: &str, project: &str, check: ValidationCheckResult) {
    let Some(app) = app else {
        return;
    };
    let _ = app.emit(
        "validation-progress",
        ValidationProgressEvent {
            run_id: run_id.to_string(),
            project: project.to_string(),
            check,
        },
    );
}

fn execute_check(spec: &ValidationCheckSpec, control: &RunControl) -> ValidationCheckResult {
    let started = Instant::now();
    if control.cancelled.load(Ordering::SeqCst) {
        return ValidationCheckResult {
            id: spec.id.clone(),
            name: spec.name.clone(),
            command: spec.command.clone(),
            cwd: spec.cwd.clone(),
            status: "cancelled".into(),
            exit_code: None,
            duration_ms: 0,
            output: String::new(),
            summary: "Cancelled".into(),
            diagnostic_count: 0,
        };
    }

    if spec.command.trim().is_empty() {
        return ValidationCheckResult {
            id: spec.id.clone(),
            name: spec.name.clone(),
            command: spec.command.clone(),
            cwd: spec.cwd.clone(),
            status: "error".into(),
            exit_code: None,
            duration_ms: 0,
            output: String::new(),
            summary: "Empty command".into(),
            diagnostic_count: 0,
        };
    }

    if !Path::new(&spec.cwd).is_dir() {
        return ValidationCheckResult {
            id: spec.id.clone(),
            name: spec.name.clone(),
            command: spec.command.clone(),
            cwd: spec.cwd.clone(),
            status: "error".into(),
            exit_code: None,
            duration_ms: 0,
            output: String::new(),
            summary: format!("Working directory does not exist: {}", spec.cwd),
            diagnostic_count: 0,
        };
    }

    let mut command = shell_command(&spec.command, &spec.cwd);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return ValidationCheckResult {
                id: spec.id.clone(),
                name: spec.name.clone(),
                command: spec.command.clone(),
                cwd: spec.cwd.clone(),
                status: "error".into(),
                exit_code: None,
                duration_ms: started.elapsed().as_millis() as u64,
                output: String::new(),
                summary: format!("Could not start command: {error}"),
                diagnostic_count: 0,
            };
        }
    };

    let pid = child.id();
    control.register_pid(pid);

    let stdout_handle = child.stdout.take().map(spawn_reader);
    let stderr_handle = child.stderr.take().map(spawn_reader);

    let timeout = Duration::from_secs(spec.timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS).clamp(5, 900));
    let mut timed_out = false;
    let mut exit_code = None;

    loop {
        if control.cancelled.load(Ordering::SeqCst) {
            kill_child(&mut child);
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    kill_child(&mut child);
                    break;
                }
                thread::sleep(Duration::from_millis(45));
            }
            Err(_) => break,
        }
    }

    let _ = child.wait();
    control.unregister_pid(pid);

    let stdout_text = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    let combined = match (stdout_text.trim().is_empty(), stderr_text.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout_text,
        (true, false) => stderr_text,
        (false, false) => format!("{stdout_text}\n{stderr_text}"),
    };
    let output = clip_output(&combined);
    let (diagnostic_count, first_diag) = analyze_output(&output);
    let duration_ms = started.elapsed().as_millis() as u64;

    let (status, summary) = if control.cancelled.load(Ordering::SeqCst) {
        ("cancelled", "Cancelled".to_string())
    } else if timed_out {
        ("timedOut", format!("Timed out after {}s", timeout.as_secs()))
    } else if exit_code == Some(0) {
        ("passed", "Passed".to_string())
    } else if let Some(code) = exit_code {
        let detail = first_diag.unwrap_or_else(|| format!("Exited with code {code}"));
        ("failed", detail)
    } else {
        ("error", "Process ended without an exit code".to_string())
    };

    ValidationCheckResult {
        id: spec.id.clone(),
        name: spec.name.clone(),
        command: spec.command.clone(),
        cwd: spec.cwd.clone(),
        status: status.into(),
        exit_code,
        duration_ms,
        output,
        summary,
        diagnostic_count,
    }
}

fn shell_command(command: &str, cwd: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            command,
        ])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x0800_0000);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.args(["-lc", command])
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd
    }
}

fn spawn_reader<R: Read + Send + 'static>(mut reader: R) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if buf.len() < MAX_OUTPUT_BYTES * 2 {
                        buf.extend_from_slice(&chunk[..n]);
                    }
                }
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    })
}

fn kill_child(child: &mut Child) {
    kill_pid(child.id());
    let _ = child.kill();
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

fn clip_output(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.len() <= MAX_OUTPUT_BYTES {
        return trimmed.to_string();
    }
    let head_len = MAX_OUTPUT_BYTES / 3;
    let tail_len = MAX_OUTPUT_BYTES - head_len - 40;
    let head = &trimmed[..trimmed.floor_char_boundary(head_len)];
    let tail_start = trimmed.ceil_char_boundary(trimmed.len().saturating_sub(tail_len));
    let tail = &trimmed[tail_start..];
    format!("{head}\n\n… [output truncated] …\n\n{tail}")
}

fn ts_error_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"error TS\d+:").expect("valid ts regex"))
}

fn rust_error_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)^error(?:\[E\d+\])?:").expect("valid rust regex"))
}

pub fn analyze_output(output: &str) -> (usize, Option<String>) {
    let ts_count = ts_error_regex().find_iter(output).count();
    let rust_count = rust_error_regex().find_iter(output).count();
    let count = ts_count + rust_count;
    let first = output
        .lines()
        .map(str::trim)
        .find(|line| {
            ts_error_regex().is_match(line)
                || line.starts_with("error:")
                || line.starts_with("error[E")
                || line.contains("FAIL ")
                || line.contains("ERR!")
        })
        .map(|s| s.chars().take(180).collect());
    (count, first)
}

#[cfg(test)]
mod tests {
    use super::{ValidationCheckSpec, ValidationRunRequest, analyze_output, run};

    #[test]
    fn analyzes_typescript_and_rust_errors() {
        let ts = "src/App.tsx(42,10): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/Main.tsx(3,1): error TS1005: ';' expected.";
        let (count, first) = analyze_output(ts);
        assert_eq!(count, 2);
        assert!(first.unwrap().contains("TS2322"));

        let rust = "   Compiling demo v0.1.0\nerror[E0308]: mismatched types\n  --> src/main.rs:12:5\nerror: aborting due to 1 previous error";
        let (r_count, r_first) = analyze_output(rust);
        assert_eq!(r_count, 2);
        assert!(r_first.unwrap().contains("E0308"));
    }

    #[test]
    fn runs_passing_and_failing_checks() {
        let cwd = std::env::temp_dir().display().to_string();
        let res = run(
            None,
            ValidationRunRequest {
                run_id: "test-1".into(),
                project: cwd.clone(),
                checks: vec![
                    ValidationCheckSpec {
                        id: "ok".into(),
                        name: "ok".into(),
                        command: "echo hello".into(),
                        cwd: cwd.clone(),
                        timeout_secs: Some(15),
                    },
                    ValidationCheckSpec {
                        id: "fail".into(),
                        name: "fail".into(),
                        command: "exit 2".into(),
                        cwd,
                        timeout_secs: Some(15),
                    },
                ],
                max_concurrency: Some(2),
            },
        );
        assert_eq!(res.status, "failed");
        assert_eq!(res.checks[0].status, "passed");
        assert_eq!(res.checks[1].status, "failed");
        assert_eq!(res.checks[1].exit_code, Some(2));
    }
}
