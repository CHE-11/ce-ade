use super::*;
use crate::project_ade::ProjectTask;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Default)]
pub struct Suite {
    install: Option<ProjectTask>,
    check: ProjectTask,
}

fn eligible(repo: &Path, task: &ProjectTask) -> Option<&'static str> {
    let category = crate::workspace_discovery::categorize_task(
        &task.name,
        &task.command,
        &task.group,
        task.is_background,
    );
    if task.is_background
        || !task.depends_on.is_empty()
        || !task.mcp_server.is_empty()
        || task.command.trim().is_empty()
        || Path::new(&task.cwd).canonicalize().ok()? != repo.canonicalize().ok()?
        || crate::project_ade::project_key(&task.command)
            .contains(&crate::project_ade::project_key(repo.to_str()?))
    {
        return None;
    }
    match category.as_str() {
        "validate" | "test" => Some("check"),
        "install" => Some("install"),
        _ => None,
    }
}

// Keep the exact task that was checked, rather than reopening the task file by name.
pub(in crate::agents) fn standalone(repo: &Path, task: ProjectTask) -> Option<Suite> {
    (eligible(repo, &task) == Some("check")).then_some(Suite { install: None, check: task })
}

pub fn choices(project: &str, relative: &str) -> Result<Value, String> {
    let repo = worktree::repository(project, relative)?;
    let mut options = json!({"check":[],"install":[]});
    for task in crate::project_ade::all_tasks(repo.to_str().ok_or("Invalid repository")?)? {
        if let Some(kind) = eligible(&repo, &task) {
            options[kind].as_array_mut().unwrap().push(json!(task.name));
        }
    }
    Ok(options)
}

pub fn resolve(repo: &Path, settings: &worktree::Settings) -> Result<Suite, String> {
    let tasks = crate::project_ade::all_tasks(repo.to_str().ok_or("Invalid repository")?)?;
    let select = |name: &str, kind: &str| {
        tasks
            .iter()
            .find(|t| t.name == name && eligible(repo, t) == Some(kind))
            .cloned()
            .ok_or_else(|| {
                format!("Choose a saved standalone {kind} task in the selected repository")
            })
    };
    Ok(Suite {
        check: select(&settings.check, "check")?,
        install: settings
            .install
            .as_deref()
            .map(|name| select(name, "install"))
            .transpose()?,
    })
}

// A normal failing process reports both an exit code and an error string.
// Only a confirmed nonzero exit can be used as evidence for a repair.
pub(in crate::agents) fn check_failed(stopped: bool, code: Option<i32>) -> bool {
    !stopped && code.is_some_and(|c| c != 0)
}

pub fn check(
    app: &AppHandle,
    project: &str,
    suite: &Suite,
    branch: &mut worktree::Branch,
    stop: &AtomicBool,
) -> Result<(), String> {
    static CHECK: Mutex<()> = Mutex::new(());
    let _guard = loop {
        if stop.load(Ordering::Acquire) {
            return Err("Cancelled".into());
        }
        match CHECK.try_lock() {
            Ok(lock) => break lock,
            Err(std::sync::TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(100)),
            Err(_) => return Err("Check lock unavailable".into()),
        }
    };
    if let Some(install) = &suite.install {
        run_task(app, project, install, branch, stop)
            .map_err(|e| format!("Dependency setup failed: {e}"))?;
    }
    run_task(app, project, &suite.check, branch, stop)
}

fn run_task(
    app: &AppHandle,
    project: &str,
    task: &ProjectTask,
    branch: &mut worktree::Branch,
    stop: &AtomicBool,
) -> Result<(), String> {
    if stop.load(Ordering::Acquire) {
        return Err("Cancelled".into());
    }
    branch.verify()?;
    let started = std::time::Instant::now();
    let mut copy = task.clone();
    copy.cwd = branch.path.clone();
    let temp = Path::new(&branch.path).with_extension("tmp");
    std::fs::create_dir_all(&temp).map_err(|e| e.to_string())?;
    for key in ["TEMP", "TMP", "TMPDIR"] {
        copy.env.retain(|p| !p.name.eq_ignore_ascii_case(key));
        copy.env.push(crate::app_settings::McpPair {
            name: key.into(),
            value: temp.to_string_lossy().into_owned(),
        });
    }
    copy.name = format!("{} · {}", task.name, branch.name);
    copy.presentation.focus = false;
    copy.presentation.group.clear();
    let name = copy.name.clone();
    let id = crate::tasks::swarm_check(app, project, copy)?;
    loop {
        let run = crate::tasks::snapshots(project)
            .into_iter()
            .find(|s| s.name == name && s.run_id == id)
            .ok_or("Check closed or replaced")?;
        if !run.running {
            let status = format!(
                "{} in {}s · exit {}",
                task.name,
                started.elapsed().as_secs(),
                run.exit_code
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "unknown".into())
            );
            branch.checks.push(status.clone());
            if check_failed(run.stopped, run.exit_code) {
                let lines = crate::tasks::log_lines(project, &name);
                return Err(format!(
                    "Check failed: {status}\n{}",
                    lines[lines.len().saturating_sub(10)..].join("\n")
                ));
            }
            if run.stopped || run.error.is_some() || run.exit_code.is_none() {
                return Err(run.error.unwrap_or_else(|| format!("Task interrupted: {status}")));
            }
            return branch.verify();
        }
        if stop.load(Ordering::Acquire) || started.elapsed() > Duration::from_secs(900) {
            crate::tasks::stop_swarm_check(project, &name, id)?;
            return Err("Check cancelled or timed out".into());
        }
        thread::sleep(Duration::from_millis(200));
    }
}
