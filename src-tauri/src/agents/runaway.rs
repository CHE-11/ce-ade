//! Runaway is owned by the application, independent of any chat or mounted panel.
use super::{PromptRequest, TurnResult, TurnStatus, backend, prompt_stop, remote, turn_changes};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{LazyLock, Mutex, mpsc},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

mod checkpoint;
mod planning;
mod quota;
mod routing;
mod targets;
#[cfg(all(test, windows))]
mod desktop;
#[cfg(test)]
mod tests;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn short(text: &str, n: usize) -> String {
    text.chars().take(n).collect()
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Combo {
    model: String,
    thinking: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Provider {
    agent: String,
    star: usize,
    combos: Vec<Combo>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    path: String,
    project_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Goal {
    id: String,
    text: String,
    targets: Vec<Target>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Config {
    providers: Vec<Provider>,
    goals: Vec<Goal>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Task {
    id: String,
    path: String,
    goal: String,
    title: String,
    criteria: String,
    reason: String,
    after: Vec<String>,
    priority: u8,
    combo: usize,
    attempts: u32,
    state: String,
    evidence: String,
    review: String,
    agent: String,
    selection: Combo,
    turn: String,
    files: Vec<String>,
    #[serde(default)]
    retry: String,
    #[serde(default)]
    assignments: Vec<Assignment>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Assignment {
    turn: String,
    agent: String,
    role: String,
    selection: Combo,
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Run {
    id: String,
    revision: u64,
    config: Config,
    index: usize,
    phase: String,
    note: String,
    tasks: Vec<Task>,
    handoffs: Vec<String>,
    disabled: Vec<String>,
    started: u64,
    elapsed: u64,
    since: u64,
    remaining: Option<f64>,
    version: u32,
    roots: BTreeMap<String, PathBuf>,
    cursor: usize,
    misses: usize,
    #[serde(default)]
    requests: Vec<Value>,
}

impl Run {
    fn finish(&mut self, phase: &str, note: &str) {
        if self.since != 0 {
            self.elapsed += now().saturating_sub(self.since)
        }
        self.since = 0;
        self.phase = phase.into();
        self.note = note.into();
    }
    fn add(&mut self, goals: Vec<Goal>) {
        for g in goals {
            for t in &g.targets {
                self.tasks
                    .push(Task::seed(t.path.clone(), g.id.clone(), g.text.clone()))
            }
            self.config.goals.push(g);
        }
    }
    fn save(&mut self, app: &AppHandle) -> Result<(), String> {
        self.revision += 1;
        let requests = std::mem::take(&mut self.requests);
        let result = checkpoint::save(self);
        self.requests = requests;
        if let Err(e) = &result {
            self.finish("Interrupted", &format!("Checkpoint failed: {e}"));
            self.stop_children();
        }
        let _ = app.emit("runaway-state", &*self);
        result
    }
    fn active(&self) -> bool {
        self.tasks.iter().any(|t| !t.turn.is_empty())
    }
    fn stop_children(&self) {
        for t in self.tasks.iter().filter(|t| !t.turn.is_empty()) {
            let _ = prompt_stop::request(&t.turn, &t.path, &t.agent, &t.turn);
            crate::agent_questions::cancel_for_turn(&t.turn);
            crate::tasks::cancel_approvals_for_turn(&t.turn);
            crate::plugins::lifecycle::cancel(&t.turn);
        }
    }
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);
static COMMAND: Mutex<()> = Mutex::new(());
static ASKS: LazyLock<Mutex<HashMap<String, Value>>> = LazyLock::new(Default::default);

pub(super) fn permission(turn: &str, value: Value) {
    if !turn.starts_with("runaway-") {
        return;
    }
    let mut pending = ASKS.lock().unwrap();
    if value.is_null() {
        pending.remove(turn);
    } else {
        pending.insert(turn.into(), value);
    }
}

fn requests(run: &Run) -> Vec<Value> {
    let asks = ASKS.lock().unwrap();
    let mut list = Vec::new();
    for t in run.tasks.iter().filter(|t| !t.turn.is_empty()) {
        if let Some(a) = asks.get(&t.turn) {
            list.push(a.clone())
        }
        list.extend(crate::agent_questions::pending_for_turn(&t.turn));
    }
    list
}

pub fn command(
    app: &AppHandle,
    action: &str,
    id: Option<String>,
    config: Option<Config>,
) -> Result<Option<Run>, String> {
    let _serial = COMMAND.lock().unwrap();
    let mut slot = RUN.lock().unwrap();
    if slot.is_none() {
        if action == "exit" {
            return Ok(None);
        }
        *slot = checkpoint::load()?
    }
    if action == "snapshot" {
        return Ok(slot.clone());
    }
    if action != "exit" && slot.as_ref().map(|r| &r.id) != id.as_ref() {
        return Err("Run changed. Refresh the panel.".into());
    }
    if matches!(action, "stop" | "pause" | "exit") {
        let Some(r) = slot.as_mut() else {
            return Ok(None);
        };
        if action == "exit" && r.since == 0 && !r.active() {
            return Ok(None);
        }
        if (r.phase == "Exhausted" || r.phase == "Stopped") && !r.active() {
            return Ok(Some(r.clone()));
        }
        r.finish(
            match action {
                "stop" => "Stopped",
                "exit" => "Interrupted",
                _ => "Paused",
            },
            "Scheduling stopped. Existing changes retained.",
        );
        r.stop_children();
        r.save(app)?;
        let mut wait = r.active();
        drop(slot);
        for _ in 0..300 {
            if !wait {
                break;
            }
            thread::sleep(Duration::from_millis(50));
            wait = RUN.lock().unwrap().as_ref().is_some_and(Run::active);
        }
        if wait {
            return Err("Waiting for Runaway workers to stop. Check again before closing.".into());
        }
        return Ok(RUN.lock().unwrap().clone());
    }
    if action == "add" {
        let current = slot.as_mut().ok_or("No run.")?;
        if matches!(current.phase.as_str(), "Exhausted" | "Stopped") {
            return Err("This run ended.".into());
        }
        let mut updated = current.clone();
        updated.add(config.ok_or("Missing goals.")?.goals);
        targets::validate(app, &mut updated)?;
        updated.misses = 0;
        *current = updated;
        current.save(app)?;
        return Ok(slot.clone());
    }
    let mut run = match action {
        "start" => {
            if slot
                .as_ref()
                .is_some_and(|r| r.active() || !matches!(r.phase.as_str(), "Exhausted" | "Stopped"))
            {
                return Err("Stop the current run first.".into());
            }
            let cfg = config.ok_or("Missing setup.")?;
            let mut r = Run {
                version: 1,
                id: uid(),
                started: now(),
                revision: slot.as_ref().map_or(0, |r| r.revision),
                ..Default::default()
            };
            r.config.providers = cfg.providers;
            r.add(cfg.goals);
            r
        }
        "resume" => {
            let mut r = slot.clone().ok_or("No saved run.")?;
            if r.active()
                || r.since != 0
                || !matches!(r.phase.as_str(), "Blocked" | "Paused" | "Interrupted")
            {
                return Err("Cannot resume this run.".into());
            }
            for t in &mut r.tasks {
                if t.state == "blocked" {
                    t.state = std::mem::take(&mut t.retry);
                    if t.state.is_empty() {
                        t.state = "review".into()
                    }
                }
            }
            r.misses = 0;
            r
        }
        _ => return Err("Unknown Runaway command.".into()),
    };
    drop(slot);
    targets::validate(app, &mut run)?;
    routing::validate(app, &run.config.providers[run.index..])?;
    run.since = now();
    run.phase = "Planning".into();
    run.note = "Checking provider limits".into();
    run.save(app)?;
    *RUN.lock().unwrap() = Some(run.clone());
    let app = app.clone();
    let key = run.id.clone();
    let generation = run.since;
    thread::spawn(move || schedule(app, key, generation));
    Ok(Some(run))
}

struct Report {
    turn: String,
    reply: Result<String, String>,
    files: Vec<String>,
}

fn execute(
    app: &AppHandle,
    req: &mut PromptRequest,
    files: &mut Vec<String>,
) -> Result<String, String> {
    let mut reply = Err("Agent interrupted.".into());
    let turn = req.turn_id.clone();
    let guard = prompt_stop::Guard::register(req)?;
    if !RUN.lock().unwrap().as_ref().is_some_and(|r| {
        r.since != 0 && r.phase != "Switching provider" && r.tasks.iter().any(|t| t.turn == turn)
    }) {
        return Err("Stopped.".into());
    }
    guard.run(|| {
        remote::prepare(app, req)?;
        #[cfg(all(test, windows))]
        desktop::script(req)?;
        if req.cwd() != req.project {
            return Err("Unexpected checkout.".into());
        }
        let _lease = backend::enter(app, req)?;
        prompt_stop::check()?;
        if RUN
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|r| r.roots.get(&req.project))
            .cloned()
            != Some(targets::identity(&req.project)?)
        {
            return Err("Target changed while waiting for checkout.".into());
        }
        let capture = turn_changes::Turn::start(app, req);
        let result = remote::stage(app, req);
        if let Some(id) = &req.record_id {
            remote::release(id)
        }
        if let Some(capture) = capture {
            let value = serde_json::to_value(capture.finish()).unwrap_or_default();
            *files = value["files"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["path"].as_str().map(String::from))
                .take(120)
                .collect();
        }
        let (attempt, _) = result?;
        reply = if attempt.code == Some(0) {
            Ok(attempt.last_message)
        } else {
            Err(attempt.error.unwrap_or_else(|| "Agent turn failed.".into()))
        };
        Ok(TurnResult {
            turn_id: turn.clone(),
            status: TurnStatus::Done,
            code: attempt.code,
            stop_reason: None,
            record_id: None,
            message: None,
            stderr: String::new(),
            argv: vec![],
        })
    })?;
    reply
}

fn dispatch(
    app: &AppHandle,
    r: &mut Run,
    i: usize,
    tx: mpsc::Sender<Report>,
) -> Result<(), String> {
    let path = r.tasks[i].path.clone();
    for target in r
        .config
        .goals
        .iter()
        .flat_map(|g| &g.targets)
        .filter(|t| t.path == path)
    {
        if r.roots.get(&path) != Some(&targets::check(app, target)?) {
            return Err(format!("Folder changed: {path}"));
        }
    }
    let settings = crate::app_settings::app_settings(app)?.agents;
    let p = &r.config.providers[r.index];
    if !crate::app_settings::agent_enabled(&settings, &p.agent) {
        return Err("Provider disabled.".into());
    }
    let task = &mut r.tasks[i];
    if task.state == "queued"
        && p.combos
            .get(task.combo)
            .is_none_or(|c| r.disabled.contains(&c.model))
    {
        task.state = "route".into()
    }
    let edit = task.state == "queued";
    let c = &p.combos[if edit { task.combo } else { p.star }];
    let turn = format!("runaway-{}", uid());
    task.turn = turn.clone();
    task.agent = p.agent.clone();
    task.selection = c.clone();
    task.assignments.push(Assignment {
        turn: turn.clone(),
        agent: p.agent.clone(),
        role: task.state.clone(),
        selection: c.clone(),
    });
    if task.assignments.len() > 16 {
        task.assignments.remove(0);
    }
    if edit {
        task.attempts += 1
    }
    r.phase = match task.state.as_str() {
        "queued" => "Working",
        "review" => "Reviewing",
        "discover" => "Discovering",
        _ => "Planning",
    }
    .into();
    r.note = short(&task.title, 180);
    let mode = match settings.permission_mode.as_str() {
        _ if !edit => "read-project-strict",
        "full-access" => "edit-project-ask",
        s => s,
    };
    let mut req = PromptRequest {
        turn_id: turn.clone(),
        session: turn.clone(),
        record_id: Some(remote::temporary_chat()),
        project: path,
        agent: p.agent.clone(),
        model: Some(c.model.clone()),
        thinking: Some(c.thinking.clone()),
        permission_mode: mode.into(),
        policy_json: settings.policy_json,
        always_ask: settings.always_ask,
        prompt: planning::prompt(r, &r.tasks[i]),
        computer_use: Some(false),
        work_mode: Some("agent".into()),
        ..Default::default()
    };
    if let Err(e) = r.save(app) {
        r.tasks[i].reconcile();
        return Err(e);
    }
    let app = app.clone();
    thread::spawn(move || {
        let mut files = Vec::new();
        let reply = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            execute(&app, &mut req, &mut files)
        }))
        .unwrap_or_else(|_| Err("Worker interrupted.".into()));
        permission(&turn, Value::Null);
        let _ = tx.send(Report { turn, reply, files });
    });
    Ok(())
}
fn block(t: &mut Task, reason: String) {
    t.retry = std::mem::replace(&mut t.state, "blocked".into());
    t.review = short(&reason, 1200);
}

fn complete(r: &mut Run, report: Report) {
    let Some(i) = r.tasks.iter().position(|t| t.turn == report.turn) else {
        return;
    };
    let t = &mut r.tasks[i];
    if t.state == "queued" {
        for path in report.files {
            if !t.files.contains(&path) {
                t.files.push(path);
            }
        }
    }
    if r.since == 0 || (r.phase == "Switching provider" && report.reply.is_err()) {
        t.reconcile();
        return;
    }
    match report.reply {
        Ok(text) => {
            t.turn.clear();
            if let Err(e) = planning::apply(r, i, &text) {
                block(&mut r.tasks[i], e)
            }
        }
        Err(e) if quota::refusal(&e) => {
            if quota::account_refusal(&e) {
                r.disabled = r.config.providers[r.index]
                    .combos
                    .iter()
                    .map(|c| c.model.clone())
                    .collect();
            }
            if !r.disabled.contains(&t.selection.model) {
                r.disabled.push(t.selection.model.clone())
            }
            if t.state == "queued" && t.files.is_empty() {
                t.turn.clear();
                t.state = "route".into();
            } else {
                t.reconcile()
            }
        }
        Err(e) => {
            t.reconcile();
            block(t, e);
        }
    }
}

fn schedule(app: AppHandle, key: String, generation: u64) {
    let (tx, rx) = mpsc::channel();
    let mut refresh = true;
    let mut checked = std::time::Instant::now();
    loop {
        let report = rx.recv_timeout(Duration::from_millis(200)).ok();
        let mut slot = RUN.lock().unwrap();
        let Some(r) = slot
            .as_mut()
            .filter(|r| r.id == key && (r.since == generation || r.since == 0))
        else {
            return;
        };
        let pending = requests(r);
        if pending != r.requests {
            r.requests = pending;
            r.revision += 1;
            let _ = app.emit(
                "runaway-requests",
                json!({"id":r.id,"revision":r.revision,"requests":r.requests}),
            );
        }
        if let Some(report) = report {
            complete(r, report);
            refresh = true;
            let _ = r.save(&app);
        }
        if r.since == 0 {
            if !r.active() {
                return;
            }
            continue;
        }
        if routing::spent(r) {
            if r.active() {
                if r.phase != "Switching provider" {
                    r.phase = "Switching provider".into();
                    r.note = "Reconciling remaining assignments".into();
                    r.stop_children();
                    let _ = r.save(&app);
                }
                continue;
            }
            routing::advance(r);
            let _ = r.save(&app);
            refresh = true;
            continue;
        }
        if refresh || checked.elapsed() >= Duration::from_secs(60) {
            let agent = r.config.providers[r.index].agent.clone();
            drop(slot);
            let probe = quota::read(&agent);
            let mut slot = RUN.lock().unwrap();
            let Some(r) = slot
                .as_mut()
                .filter(|r| r.id == key && (r.since == generation || r.since == 0))
            else {
                return;
            };
            if r.since == 0 {
                continue;
            }
            if let Err(e) = probe.and_then(|v| routing::update(r, &v)) {
                r.finish("Blocked", &e);
                r.stop_children();
            }
            let _ = r.save(&app);
            checked = std::time::Instant::now();
            refresh = false;
            continue;
        }
        let waiting = |t: &Task| r.requests.iter().any(|q| q["turnId"] == t.turn);
        if r.tasks
            .iter()
            .filter(|t| !t.turn.is_empty() && !waiting(t))
            .count()
            >= 4
        {
            continue;
        }
        let all_waiting = r.active() && r.tasks.iter().filter(|t| !t.turn.is_empty()).all(waiting);
        if r.phase == "Waiting" && !all_waiting {
            r.phase = "Working".into();
            r.note = "Continuing assignments".into();
            let _ = r.save(&app);
        }
        if let Some(i) = planning::next(r) {
            if let Err(e) = dispatch(&app, r, i, tx.clone()) {
                block(&mut r.tasks[i], e);
                let _ = r.save(&app);
            }
            refresh = true;
        } else if !r.active() {
            r.finish(
                "Blocked",
                "No ready assignments. Check the plan, resolve blockers and resume.",
            );
            let _ = r.save(&app);
        } else if all_waiting && r.phase != "Waiting" {
            r.phase = "Waiting".into();
            r.note = "Respond to the pending requests in Activity.".into();
            let _ = r.save(&app);
        }
    }
}
