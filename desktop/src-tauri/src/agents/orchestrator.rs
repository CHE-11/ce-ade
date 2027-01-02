//! Native owner of persistent, project-local orchestration runs. Only this module
//! dispatches managed chats; no prompt fields can opt into a managed turn.
use super::*;
use std::sync::{LazyLock, atomic::AtomicBool};
use swarm::{worktree, verification};
use tauri::Webview;

mod coordinator;
mod recovery;
mod scheduler;
mod sessions;
pub(crate) mod tools;
#[cfg(test)]
mod tests;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    project: String,
    agent: String,
    parent: AgentSession,
    revision: u64,
    runs: Vec<Run>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    goal: String,
    #[serde(default)]
    guidance: Guidance,
    model: String,
    thinking: Option<String>,
    started_at: u64,
    phase: String,
    detail: String,
    branch: String,
    base: String,
    checks: Vec<String>,
    #[serde(default)]
    check_signature: String,
    #[serde(default)]
    verified_commit: Option<String>,
    tasks: Vec<Task>,
    integration: Option<worktree::Branch>,
    rounds: usize,
    #[serde(default)]
    usage: HashMap<String, Value>,
    #[serde(default)]
    corrections: Vec<worktree::Branch>,
    #[serde(default)]
    correction_start: Option<usize>,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    conflicts: Vec<String>,
    #[serde(default)]
    review: Option<worktree::Branch>,
    #[serde(default)]
    cleaned: Vec<String>,
    #[serde(default)]
    notes: Vec<String>,
    parent_turn: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Assignment {
    id: String,
    title: String,
    objective: String,
    acceptance: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    after: Vec<String>,
    model: Option<String>,
    thinking: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Task {
    assignment: Assignment,
    state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retirement: Option<String>,
    attempts: Vec<Attempt>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    #[serde(default)]
    assignment: Option<Assignment>,
    chat: AgentSession,
    turn: String,
    started_at: u64,
    ended_at: Option<u64>,
    tree: worktree::Branch,
    result: String,
}

// Only persist selectors. Resolve rule bodies and the skill catalog from the
// owning project on each dispatch, even if the UI has since changed projects.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Guidance {
    rule_paths: Vec<String>,
    linked_skills: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    Start { goal: String, model: String, thinking: Option<String>, confirmed: bool, #[serde(default)] guidance: Guidance },
    Stop { task: Option<String> },
    StopForArchive { run: String },
    Retry { task: String, confirmed: bool },
    Integrate { confirmed: bool },
    Instruct { text: String, #[serde(default)] guidance: Guidance },
    Harness { agent: String },
    Reconcile,
    Resume { confirmed: bool },
    Cleanup { run: String, branch: String },
}

#[derive(Default)]
struct Signals {
    decision: Mutex<Option<Value>>,
    usage: Mutex<HashMap<String, Value>>,
    stop: AtomicBool,
    cancelled: Mutex<HashSet<String>>,
    retries: Mutex<HashSet<String>>,
    instructions: Mutex<Vec<(String, Guidance)>>,
    // Dispatch and promotion share this lock with stop requests.
    turns: Mutex<HashMap<String, (String, String)>>,
}

static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Signals>>>> = LazyLock::new(Default::default);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub(super) fn observe(turn: &str, decision: Option<&Value>, usage: Option<&Value>) {
    for live in ACTIVE.lock().unwrap().values() {
        let turns = live.turns.lock().unwrap();
        if let Some(batch) = decision && turns.get("").is_some_and(|(_, id)| id == turn) {
            *live.decision.lock().unwrap() = Some(batch.clone());
        }
        if let Some(value) = usage && turns.values().any(|(_, id)| id == turn) {
            live.usage.lock().unwrap().insert(turn.into(), value.clone());
        }
    }
}

pub(super) fn managed_name(name: &str) -> bool {
    name.strip_prefix("orchestrator-").or_else(|| name.strip_prefix("assignment-"))
        .is_some_and(|id| id.len() == 36 && uuid::Uuid::parse_str(id).is_ok())
}

pub(crate) fn owns_turn(turn: &str) -> bool {
    ACTIVE.lock().unwrap().values().any(|live| live.turns.lock().unwrap().values().any(|(_, id)| id == turn))
}

// Unlike an ordinary chat the webview must not rejoin the daemon stream. Return
// only live waiters to its owning window; never persist them in the checkpoint.
#[tauri::command]
pub(crate) async fn orchestrator_pending(window: Webview, turn_id: String) -> Result<Value, String> {
    crate::blocking(move || {
        crate::windows::verify_turn(window.label(), &turn_id)?;
        if !owns_turn(&turn_id) || !crate::windows::shows_turn(&turn_id) {
            return Ok(json!({"permission":null, "questions":[]}));
        }
        let permission = pending_permissions().lock().unwrap_or_else(|e| e.into_inner())
            .get(&turn_id).and_then(|p| p.managed_request.clone());
        let questions = crate::agent_questions::pending_for_turn(&turn_id);
        crate::windows::verify_turn(window.label(), &turn_id)?;
        Ok(json!({"permission":permission, "questions":questions}))
    }).await
}

// Keep the registry locked through the record mutation. An idle check alone
// would race a Start/Resume, including the gap before the first daemon turn.
pub(super) fn require_idle(project: &str, agent: &str, name: &str) -> Result<Option<impl Drop>, String> {
    if !managed_name(name) { return Ok(None); }
    let active = ACTIVE.lock().map_err(|_| "Coordinator unavailable")?;
    let state = Snapshot::load(project, agent, name)?;
    if active.contains_key(&state.parent.name) || state.runs.last().is_some_and(|run|
        matches!(run.phase.as_str(), "planning" | "running" | "reviewing" | "verifying")) {
        return Err("Stop or reconcile the Orchestrator before archiving or deleting this conversation.".into());
    }
    Ok(Some(active))
}

fn checkpoint(id: &str) -> Result<PathBuf, String> {
    if !valid_record_id(id) { return Err("Invalid Orchestrator identity".into()); }
    Ok(crate::app_settings::state_folder().join("orchestrators").join(format!("{id}.json")))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Progress {
    phase: String,
    reviewed: usize,
    total: usize,
}

// Read one projection per team, not a full snapshot (including diffs) per row.
// Listing must never dispatch or hide conversations when a checkpoint is missing.
pub(crate) fn annotate(project: &str, agent: &str, rows: &mut [AgentSession]) {
    #[derive(Deserialize)]
    struct Index { project: String, agent: String, parent: AgentSession, runs: Vec<RunIndex> }
    #[derive(Deserialize)]
    struct RunIndex { phase: String, tasks: Vec<TaskIndex> }
    #[derive(Deserialize)]
    struct TaskIndex { state: String, attempts: Vec<AttemptIndex> }
    #[derive(Deserialize)]
    struct AttemptIndex { chat: AgentSession }
    let mut teams: HashMap<String, Vec<&mut AgentSession>> = HashMap::new();
    for row in rows {
        if let Some(id) = row.orchestrator_id.clone() { teams.entry(id).or_default().push(row); }
    }
    for (id, team) in teams {
        let Ok(path) = checkpoint(&id) else { continue };
        let Ok(bytes) = fs::read(path) else { continue };
        let Ok(saved) = serde_json::from_slice::<Index>(&bytes) else { continue };
        if saved.parent.record_id != id || saved.agent != agent || !same_dir(&saved.project, project) { continue; }
        let Some(last) = saved.runs.last() else { continue };
        let interrupted = matches!(last.phase.as_str(), "planning" | "running" | "reviewing" | "verifying")
            && !ACTIVE.lock().unwrap().contains_key(&saved.parent.name);
        let mut states = HashMap::new();
        for run in &saved.runs {
            for task in &run.tasks {
                for (i, attempt) in task.attempts.iter().enumerate() {
                    let phase = if i + 1 != task.attempts.len() { "previous" }
                        else if interrupted && matches!(task.state.as_str(), "running" | "stopping") { "interrupted" }
                        else { &task.state };
                    states.insert(&attempt.chat.record_id, phase);
                }
            }
        }
        for row in team {
            if row.record_id == id {
                row.orchestration = Some(Progress {
                    phase: if interrupted { "interrupted".into() } else { last.phase.clone() },
                    reviewed: last.tasks.iter().filter(|t| t.state == "reviewed").count(), total: last.tasks.iter().filter(|t| t.state != "retired").count(),
                });
            } else if let Some(phase) = states.get(&row.record_id) {
                row.orchestration = Some(Progress { phase: (*phase).into(), reviewed: 0, total: 0 });
            }
        }
    }
}

impl Snapshot {
    fn save(&mut self, app: &AppHandle) -> Result<(), String> {
        let path = checkpoint(&self.parent.record_id)?;
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        self.revision += 1;
        crate::fs_edit::atomic_write(&path, &serde_json::to_vec(self).map_err(|e| e.to_string())?)?;
        let _ = app.emit("orchestrator-changed", json!({"project": self.project, "agent": self.agent, "session": self.parent.name, "revision": self.revision}));
        Ok(())
    }

    fn load(project: &str, agent: &str, session: &str) -> Result<Self, String> {
        let records = sessions_with_closed(project, agent, true)?;
        let chat = records.iter().find(|s| s.name == session)
            .ok_or("Orchestrator chat not found")?;
        let owner = chat.orchestrator_id.clone().ok_or("Not a managed conversation")?;
        let mut saved: Self = serde_json::from_slice(&fs::read(checkpoint(&owner)?).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        if saved.parent.record_id != owner || saved.agent != agent || !same_dir(&saved.project, project)
            || (chat.record_id != owner && !saved.runs.iter().flat_map(|r| &r.tasks).flat_map(|t| &t.attempts).any(|a| a.chat.record_id == chat.record_id)) {
            return Err("This Orchestrator belongs to another conversation.".into());
        }
        if let Some(parent) = records.into_iter().find(|s| s.record_id == owner && s.orchestrator_id.as_ref() == Some(&owner)) {
            saved.parent = parent;
        } else {
            // Deleted parent: keep assignment history readable but never dispatch.
            saved.parent.closed = true;
        }
        Ok(saved)
    }

    fn run(&mut self) -> &mut Run { self.runs.last_mut().expect("active run") }
}

#[tauri::command]
pub(crate) async fn orchestrator_create(app: AppHandle, project: String, agent: String) -> Result<AgentSession, String> {
    crate::blocking(move || {
        sessions::settings(&app, &agent)?;
        worktree::repository(&project, ".")?;
        let parent = chats::managed(&project, &agent, None, "Orchestrator")?;
        let mut state = Snapshot { project, agent, parent, revision: 0, runs: vec![] };
        state.save(&app)?;
        Ok(state.parent)
    }).await
}

#[tauri::command]
pub(crate) async fn orchestrator_snapshot(project: String, agent: String, session: String) -> Result<Snapshot, String> {
    crate::blocking(move || {
        let mut state = Snapshot::load(&project, &agent, &session)?;
        if !ACTIVE.lock().unwrap().contains_key(&state.parent.name) && let Some(run) = state.runs.last_mut()
            && matches!(run.phase.as_str(), "planning" | "running" | "reviewing" | "verifying") {
            run.phase = "interrupted".into();
            run.detail = "Coordinator interrupted. Inspect saved worktrees and daemon turns before restarting. No changes will be applied automatically.".into();
        }
        Ok(state)
    }).await
}

#[tauri::command]
pub(crate) async fn orchestrator_control(window: Webview, app: AppHandle, project: String, agent: String, session: String, revision: u64, action: Action) -> Result<(), String> {
    let write = crate::windows::agent(&window, &project, &agent, &session)?;
    crate::blocking(move || {
        let mut active = ACTIVE.lock().map_err(|_| "Coordinator unavailable")?;
        let mut state = Snapshot::load(&project, &agent, &session)?;
        if state.parent.name != session || state.parent.closed { return Err("Open the owning Orchestrator first.".into()); }
        if let Some(signals) = active.get(&session).cloned() {
            if let Action::StopForArchive { run } = &action {
                if state.runs.last().is_none_or(|r| r.id != *run) { return Err("The run changed. Nothing was stopped.".into()); }
                drop(active);
                return coordinator::signal(&app, &state, &signals, Action::Stop { task: None });
            }
            if revision != state.revision { return Err("The run changed; check the latest assignments and try again.".into()); }
            drop(active);
            return coordinator::signal(&app, &state, &signals, action);
        }
        if revision != state.revision { return Err("The run has changed. Refresh before retrying.".into()); }
        if let Action::Harness { agent } = &action {
            return recovery::change_harness(&app, &mut state, agent);
        }
        if matches!(action, Action::Reconcile) {
            return recovery::reconcile(&app, &mut state);
        }
        if state.runs.last().is_some_and(|run| matches!(run.phase.as_str(), "planning" | "running" | "reviewing" | "verifying")) {
            return Err("Interrupted run: reconcile the saved daemon turns before dispatching more work.".into());
        }
        match &action {
            Action::Cleanup { run, branch } => return recovery::cleanup(&app, &mut state, run, branch),
            Action::Resume { .. } if !state.runs.last().is_some_and(|r| r.phase == "failed" && r.review.is_some() && r.rounds < 24) => return Err("No recoverable coordination checkpoint".into()),
            Action::Integrate { .. } if !state.runs.last().is_some_and(|r| r.phase == "blocked") => return Err("No blocked integration".into()),
            Action::Retry { task, .. } => {
                let mut check = state.runs.last().filter(|r| r.phase == "failed").ok_or("No failed run")?.clone();
                coordinator::retry(&mut check, task)?;
            }
            _ => {}
        }
        if !matches!(action, Action::Start { confirmed: true, .. } | Action::Retry { confirmed: true, .. } | Action::Integrate { confirmed: true } | Action::Resume { confirmed: true }) {
            return Err("Confirm Full Access in the Orchestrator before execution.".into());
        }
        sessions::settings(&app, &agent)?;
        let signals = Arc::new(Signals::default());
        active.insert(session.clone(), signals.clone());
        drop(active);
        std::thread::spawn(move || {
            let _write = write;
            let previous = state.runs.len();
            let starting = matches!(action, Action::Start { .. });
            let result = coordinator::execute(&window, &app, &mut state, &signals, action);
            let uncertain = result.is_err() && remote::confirmed_turns().and_then(|rows| recovery::idle(&state, &rows)).is_err();
            if let Some(run) = state.runs.last_mut() {
                run.usage.extend(signals.usage.lock().unwrap().drain());
                run.receive_instructions(&signals);
            }
            let started = !starting || state.runs.len() > previous;
            if let Err(error) = result {
                if started && let Some(run) = state.runs.last_mut().filter(|run| !matches!(run.phase.as_str(), "completed" | "integrated")) {
                    run.phase = if uncertain { "running" } else if signals.stop.load(Ordering::Acquire) { "cancelled" } else if run.integration.is_some() || run.phase == "verifying" { "blocked" } else { "failed" }.into();
                    run.detail = error.clone();
                    for task in &mut run.tasks {
                        if !uncertain && (matches!(task.state.as_str(), "running" | "stopping") || (run.phase == "cancelled" && matches!(task.state.as_str(), "queued" | "waiting"))) { task.state = "stopped".into(); }
                    }
                }
                if previous == state.runs.len() {
                    let _ = app.emit_to(window.label(), "orchestrator-error", json!({"project":project,"session":session,"error":error}));
                }
            }
            let mut active = ACTIVE.lock().unwrap();
            active.remove(&session);
            if let Err(error) = state.save(&app) {
                let _ = app.emit_to(window.label(), "orchestrator-error", json!({"project":project,"session":session,"error":error}));
            }
        });
        Ok(())
    }).await
}
