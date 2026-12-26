//! One Logs panel run that checks every provider, work mode and security level.
use super::remote::{self, DaemonTestResult};
use super::*;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

const WORK_MODES: &[&str] = &["plan", "agent", "cheap", "ask", "debug", "swarm", "simple"];
const PERMISSIONS: &[&str] = &["read-project-strict", "edit-project-ask", "full-access", "policy"];
const POLICY_JSON: &str = r#"{"defaultAction":"deny"}"#;
const EVENT: &str = "compat-matrix";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatMatrixCase {
    pub provider: String,
    pub work_mode: String,
    pub permission_mode: String,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatMatrixCaseResult {
    pub ok: bool,
    pub skipped: bool,
    pub provider: String,
    pub work_mode: String,
    pub permission_mode: String,
    pub effective_permission: String,
    pub duration_ms: u64,
    pub status: Option<String>,
    pub reply: Option<String>,
    pub summary: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatMatrixProgress {
    pub running: bool,
    pub cancelled: bool,
    pub done: usize,
    pub total: usize,
    pub passed: usize,
    pub failed: usize,
    pub skipped: usize,
    pub current: Option<CompatMatrixCaseView>,
    pub latest: Option<CompatMatrixCaseResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatMatrixCaseView {
    pub provider: String,
    pub work_mode: String,
    pub permission_mode: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatMatrixResult {
    pub ok: bool,
    pub cancelled: bool,
    pub duration_ms: u64,
    pub passed: usize,
    pub failed: usize,
    pub skipped: usize,
    pub summary: String,
    pub cases: Vec<CompatMatrixCaseResult>,
}

#[derive(Clone)]
struct ActiveCase {
    turn_id: String,
    project: String,
    agent: String,
    session: String,
    work_mode: String,
}

struct RunState {
    cancelled: AtomicBool,
    running: AtomicBool,
    active: Mutex<Vec<ActiveCase>>,
}

fn state() -> &'static RunState {
    static STATE: OnceLock<RunState> = OnceLock::new();
    STATE.get_or_init(|| RunState {
        cancelled: AtomicBool::new(false),
        running: AtomicBool::new(false),
        active: Mutex::new(Vec::new()),
    })
}

pub fn effective_permission(work_mode: &str, permission_mode: &str) -> String {
    if matches!(work_mode, "plan" | "ask") {
        "read-project-strict".into()
    } else {
        crate::app_settings::normalize_permission_mode(permission_mode)
    }
}

pub fn cancel() {
    let run = state();
    run.cancelled.store(true, Ordering::SeqCst);
    let active = run.active.lock().unwrap_or_else(|error| error.into_inner()).clone();
    for case in active {
        match case.work_mode.as_str() {
            "cheap" => {
                let _ = cheap::cancel(&case.turn_id, &case.project, &case.agent, &case.session);
            }
            "swarm" => swarm::stop(&case.turn_id),
            _ => {
                let _ = remote::cancel_compat_turn(&case.turn_id);
            }
        }
    }
}

pub fn run(
    app: &AppHandle,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    cases: Vec<CompatMatrixCase>,
) -> Result<CompatMatrixResult, String> {
    let run = state();
    if run.running.swap(true, Ordering::SeqCst) {
        return Err("A compatibility matrix is already running.".into());
    }
    run.cancelled.store(false, Ordering::SeqCst);
    run.active.lock().unwrap_or_else(|error| error.into_inner()).clear();
    let started = Instant::now();
    let outcome = run_inner(app, cwd, timeout_secs.unwrap_or(60), cases, started);
    run.running.store(false, Ordering::SeqCst);
    run.active.lock().unwrap_or_else(|error| error.into_inner()).clear();
    outcome
}

fn run_inner(
    app: &AppHandle,
    cwd: Option<String>,
    timeout_secs: u64,
    cases: Vec<CompatMatrixCase>,
    started: Instant,
) -> Result<CompatMatrixResult, String> {
    let timeout = timeout_secs.clamp(15, 180);
    let work_dir = prepare_cwd(cwd)?;
    let start = remote::start_service(app);
    if !start.ok {
        return Err(start.error.unwrap_or(start.summary));
    }
    let cases = if cases.is_empty() { default_cases() } else { cases };
    let total = cases.len();
    emit(app, CompatMatrixProgress {
        running: true,
        cancelled: false,
        done: 0,
        total,
        passed: 0,
        failed: 0,
        skipped: 0,
        current: None,
        latest: None,
    });

    let mut by_provider: Vec<(String, Vec<CompatMatrixCase>)> = Vec::new();
    for case in cases {
        if let Some((_, list)) = by_provider.iter_mut().find(|(provider, _)| provider == &case.provider) {
            list.push(case);
        } else {
            by_provider.push((case.provider.clone(), vec![case]));
        }
    }

    let results = Mutex::new(Vec::<CompatMatrixCaseResult>::new());
    std::thread::scope(|scope| {
        for (provider, provider_cases) in by_provider {
            let results = &results;
            let work_dir = work_dir.clone();
            scope.spawn(move || {
                run_provider(app, &provider, provider_cases, &work_dir, timeout, total, results);
            });
        }
    });

    let mut cases = results.into_inner().unwrap_or_else(|error| error.into_inner());
    cases.sort_by(|left, right| {
        left.provider.cmp(&right.provider)
            .then(left.work_mode.cmp(&right.work_mode))
            .then(left.permission_mode.cmp(&right.permission_mode))
    });
    let passed = cases.iter().filter(|case| case.ok && !case.skipped).count();
    let skipped = cases.iter().filter(|case| case.skipped).count();
    let failed = cases.iter().filter(|case| !case.ok && !case.skipped).count();
    let cancelled = state().cancelled.load(Ordering::SeqCst);
    let duration_ms = started.elapsed().as_millis() as u64;
    let summary = if cancelled {
        format!("Stopped after {duration_ms} ms. {passed} passed, {failed} failed, {skipped} skipped.")
    } else if failed == 0 {
        format!("All {passed} compatibility checks passed in {duration_ms} ms. {skipped} skipped.")
    } else {
        format!("{failed} compatibility checks failed in {duration_ms} ms. {passed} passed, {skipped} skipped.")
    };
    emit(app, CompatMatrixProgress {
        running: false,
        cancelled,
        done: cases.len(),
        total,
        passed,
        failed,
        skipped,
        current: None,
        latest: None,
    });
    Ok(CompatMatrixResult {
        ok: failed == 0 && !cancelled,
        cancelled,
        duration_ms,
        passed,
        failed,
        skipped,
        summary,
        cases,
    })
}

fn run_provider(
    app: &AppHandle,
    provider: &str,
    cases: Vec<CompatMatrixCase>,
    work_dir: &Path,
    timeout: u64,
    total: usize,
    results: &Mutex<Vec<CompatMatrixCaseResult>>,
) {
    if state().cancelled.load(Ordering::SeqCst) {
        for case in cases {
            push_result(app, results, skipped_case(&case, "Stopped before this combination ran.", "The matrix was stopped."), total);
        }
        return;
    }
    if !remote::known_drivers().contains(&provider) {
        for case in cases {
            push_result(app, results, failed_case(&case, "Unknown provider.", format!("{provider} is not a daemon driver.")), total);
        }
        return;
    }
    if !remote::driver_cli_found(provider) {
        for case in cases {
            push_result(app, results, skipped_case(&case, "CLI missing.", format!("{provider} CLI was not found.")), total);
        }
        return;
    }
    let models = remote::test_models(provider);
    if !models.ok {
        for case in cases {
            push_result(
                app,
                results,
                failed_case(&case, "Model probe failed.", models.error.clone().unwrap_or(models.summary.clone())),
                total,
            );
        }
        return;
    }
    for case in cases {
        if state().cancelled.load(Ordering::SeqCst) {
            push_result(app, results, skipped_case(&case, "Stopped before this combination ran.", "The matrix was stopped."), total);
            continue;
        }
        emit_current(app, results, &case, total);
        let result = run_case(app, &case, work_dir, timeout);
        push_result(app, results, result, total);
    }
}

fn run_case(app: &AppHandle, case: &CompatMatrixCase, work_dir: &Path, timeout: u64) -> CompatMatrixCaseResult {
    let started = Instant::now();
    let work_mode = case.work_mode.trim();
    let permission = case.permission_mode.trim();
    if !WORK_MODES.contains(&work_mode) {
        return failed_case(case, "Unknown work mode.", format!("{work_mode} is not a chat mode."));
    }
    if !PERMISSIONS.contains(&permission) {
        return failed_case(case, "Unknown security level.", format!("{permission} is not a security level."));
    }
    let effective = effective_permission(work_mode, permission);
    let prompt = if case.prompt.trim().is_empty() {
        default_prompt(work_mode, permission)
    } else {
        case.prompt.clone()
    };
    let turn_id = format!("compat-{}", uuid::Uuid::new_v4());
    let session = format!("compat-{}", uuid::Uuid::new_v4());
    let project = work_dir.display().to_string();
    let request = PromptRequest {
        turn_id: turn_id.clone(),
        project: project.clone(),
        agent: case.provider.clone(),
        session: session.clone(),
        prompt,
        permission_mode: permission.to_owned(),
        policy_json: if permission == "policy" { POLICY_JSON.into() } else { String::new() },
        timeout_secs: timeout as u32,
        work_mode: Some(work_mode.to_owned()),
        allow_all: matches!(work_mode, "cheap" | "swarm"),
        ..Default::default()
    };
    track(ActiveCase {
        turn_id: turn_id.clone(),
        project: project.clone(),
        agent: case.provider.clone(),
        session: session.clone(),
        work_mode: work_mode.to_owned(),
    });
    let outcome = match work_mode {
        "cheap" => run_cheap(app, request),
        "swarm" => run_swarm(app, request),
        _ => Ok(remote::run_compat_prompt(app, request, timeout)),
    };
    untrack(&turn_id);
    if matches!(work_mode, "cheap" | "swarm") {
        let _ = remote::close_chat(&project, &case.provider, &session);
    }
    match outcome {
        Ok(result) => from_daemon(case, effective, result),
        Err(error) => CompatMatrixCaseResult {
            ok: false,
            skipped: false,
            provider: case.provider.clone(),
            work_mode: work_mode.to_owned(),
            permission_mode: permission.to_owned(),
            effective_permission: effective,
            duration_ms: started.elapsed().as_millis() as u64,
            status: Some("error".into()),
            reply: None,
            summary: format!("{} · {} · {} failed.", case.provider, work_mode, permission),
            error: Some(error),
        },
    }
}

fn run_cheap(app: &AppHandle, request: PromptRequest) -> Result<DaemonTestResult, String> {
    let started = Instant::now();
    let result = backend::guarded(app, request, |request| cheap::start(app, request, String::new()))?;
    Ok(from_turn(result, started, "cheap"))
}

fn run_swarm(app: &AppHandle, request: PromptRequest) -> Result<DaemonTestResult, String> {
    let started = Instant::now();
    let brief = request.prompt.clone();
    let options = swarm::Options {
        limit: 1,
        coding: false,
        worktree: None,
        repairs: Vec::new(),
        validation_attempt: 0,
        budget: 0,
        worker_budget: 0,
        review: false,
        models: Vec::new(),
        pin: String::new(),
        effort: "low".into(),
        preset: "Economy".into(),
        brief,
        resumable: false,
        resume_from: None,
    };
    let result = backend::guarded(app, request, |request| swarm::start(app, request, options))?;
    Ok(from_turn(result, started, "swarm"))
}

fn from_turn(result: TurnResult, started: Instant, action: &str) -> DaemonTestResult {
    let ok = result.status == TurnStatus::Done;
    let status = match result.status {
        TurnStatus::Done => "done",
        TurnStatus::Error => "error",
        TurnStatus::Usage => "usage",
        TurnStatus::Timeout => "timeout",
        TurnStatus::NoSession => "noSession",
        TurnStatus::PermissionDenied => "permissionDenied",
        TurnStatus::Cancelled => "cancelled",
    };
    DaemonTestResult {
        ok,
        action: action.into(),
        provider: None,
        duration_ms: started.elapsed().as_millis() as u64,
        connect_ms: None,
        first_event_ms: None,
        status: Some(status.into()),
        stop_reason: result.stop_reason,
        reply: result.message.clone(),
        thought: None,
        usage: None,
        summary: if ok {
            format!("{action} finished in {} ms.", started.elapsed().as_millis())
        } else {
            result.message.clone().unwrap_or_else(|| format!("{action} ended with {status}."))
        },
        error: if ok { None } else { result.message.or(Some(result.stderr)).filter(|text| !text.is_empty()) },
        data: None,
        events: Vec::new(),
    }
}

fn from_daemon(case: &CompatMatrixCase, effective: String, result: DaemonTestResult) -> CompatMatrixCaseResult {
    let skipped = result.status.as_deref() == Some("cancelled") && state().cancelled.load(Ordering::SeqCst);
    CompatMatrixCaseResult {
        ok: result.ok && !skipped,
        skipped,
        provider: case.provider.clone(),
        work_mode: case.work_mode.clone(),
        permission_mode: case.permission_mode.clone(),
        effective_permission: effective,
        duration_ms: result.duration_ms,
        status: result.status,
        reply: result.reply,
        summary: result.summary,
        error: result.error,
    }
}

fn default_cases() -> Vec<CompatMatrixCase> {
    let mut cases = Vec::new();
    for provider in remote::known_drivers() {
        for work_mode in WORK_MODES {
            for permission_mode in PERMISSIONS {
                cases.push(CompatMatrixCase {
                    provider: (*provider).to_owned(),
                    work_mode: (*work_mode).to_owned(),
                    permission_mode: (*permission_mode).to_owned(),
                    prompt: default_prompt(work_mode, permission_mode),
                });
            }
        }
    }
    cases
}

fn default_prompt(work_mode: &str, permission_mode: &str) -> String {
    format!(
        "Automated compatibility check for {work_mode} with {permission_mode}. Do not use tools, do not edit files, and do not ask questions. Reply with the single word ok."
    )
}

fn prepare_cwd(cwd: Option<String>) -> Result<PathBuf, String> {
    let _ = cwd;
    // Always use a throwaway folder so Full Access checks cannot edit the open project.
    let dir = remote::home().join("compat-cwd");
    fs::create_dir_all(&dir).map_err(|error| format!("Could not create the compatibility folder: {error}"))?;
    let readme = dir.join("README.md");
    if !readme.exists() {
        fs::write(&readme, "compat\n").map_err(|error| format!("Could not write the compatibility readme: {error}"))?;
    }
    if !dir.join(".git").exists() {
        let _ = Command::new("git").args(["init", "-q"]).current_dir(&dir).status();
        let _ = Command::new("git").args(["add", "."]).current_dir(&dir).status();
        let _ = Command::new("git")
            .args(["-c", "user.name=compat", "-c", "user.email=compat@invalid", "commit", "-qm", "compat"])
            .current_dir(&dir)
            .status();
    }
    Ok(dir)
}

fn skipped_case(case: &CompatMatrixCase, summary: &str, error: impl Into<String>) -> CompatMatrixCaseResult {
    CompatMatrixCaseResult {
        ok: false,
        skipped: true,
        provider: case.provider.clone(),
        work_mode: case.work_mode.clone(),
        permission_mode: case.permission_mode.clone(),
        effective_permission: effective_permission(&case.work_mode, &case.permission_mode),
        duration_ms: 0,
        status: Some("skipped".into()),
        reply: None,
        summary: summary.into(),
        error: Some(error.into()),
    }
}

fn failed_case(case: &CompatMatrixCase, summary: &str, error: String) -> CompatMatrixCaseResult {
    CompatMatrixCaseResult {
        ok: false,
        skipped: false,
        provider: case.provider.clone(),
        work_mode: case.work_mode.clone(),
        permission_mode: case.permission_mode.clone(),
        effective_permission: effective_permission(&case.work_mode, &case.permission_mode),
        duration_ms: 0,
        status: Some("error".into()),
        reply: None,
        summary: summary.into(),
        error: Some(error),
    }
}

fn track(case: ActiveCase) {
    state().active.lock().unwrap_or_else(|error| error.into_inner()).push(case);
}

fn untrack(turn_id: &str) {
    state().active.lock().unwrap_or_else(|error| error.into_inner()).retain(|case| case.turn_id != turn_id);
}

fn push_result(app: &AppHandle, results: &Mutex<Vec<CompatMatrixCaseResult>>, result: CompatMatrixCaseResult, total: usize) {
    let mut guard = results.lock().unwrap_or_else(|error| error.into_inner());
    guard.push(result.clone());
    let done = guard.len();
    let passed = guard.iter().filter(|case| case.ok && !case.skipped).count();
    let skipped = guard.iter().filter(|case| case.skipped).count();
    let failed = guard.iter().filter(|case| !case.ok && !case.skipped).count();
    drop(guard);
    emit(app, CompatMatrixProgress {
        running: true,
        cancelled: state().cancelled.load(Ordering::SeqCst),
        done,
        total,
        passed,
        failed,
        skipped,
        current: None,
        latest: Some(result),
    });
}

fn emit_current(app: &AppHandle, results: &Mutex<Vec<CompatMatrixCaseResult>>, case: &CompatMatrixCase, total: usize) {
    let guard = results.lock().unwrap_or_else(|error| error.into_inner());
    let done = guard.len();
    let passed = guard.iter().filter(|row| row.ok && !row.skipped).count();
    let skipped = guard.iter().filter(|row| row.skipped).count();
    let failed = guard.iter().filter(|row| !row.ok && !row.skipped).count();
    drop(guard);
    emit(app, CompatMatrixProgress {
        running: true,
        cancelled: false,
        done,
        total,
        passed,
        failed,
        skipped,
        current: Some(CompatMatrixCaseView {
            provider: case.provider.clone(),
            work_mode: case.work_mode.clone(),
            permission_mode: case.permission_mode.clone(),
        }),
        latest: None,
    });
}

fn emit(app: &AppHandle, progress: CompatMatrixProgress) {
    let _ = app.emit(EVENT, progress);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_matrix_covers_every_provider_mode_and_security_level() {
        let cases = default_cases();
        assert_eq!(cases.len(), remote::known_drivers().len() * WORK_MODES.len() * PERMISSIONS.len());
        assert_eq!(effective_permission("plan", "full-access"), "read-project-strict");
        assert_eq!(effective_permission("ask", "edit-project-ask"), "read-project-strict");
        assert_eq!(effective_permission("agent", "full-access"), "full-access");
        assert_eq!(effective_permission("simple", "policy"), "policy");
    }
}
