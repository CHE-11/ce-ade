use super::*;

pub(super) type Catalog = std::collections::BTreeMap<String, Vec<String>>;

pub(super) fn validate_model(catalog: &Catalog, model: &str, level: Option<&str>) -> Result<(), String> {
    let levels = catalog.get(model).ok_or_else(|| format!("Unavailable or excluded model: {model}"))?;
    if let Some(level) = level && !levels.iter().any(|s| s == level) {
        return Err(format!("Unsupported thinking level {level} for {model}"));
    }
    Ok(())
}

impl Assignment {
    pub(super) fn claim(&self) -> Result<swarm::routing::Task, String> {
        let mut task = swarm::routing::Task { role: self.title.clone(), file: None, files: self.files.clone(), goal: self.objective.clone(), difficulty: 1, after: vec![] };
        task.claim_worktree()?;
        Ok(task)
    }
}

// Earlier-only edges give a topological ordering. Validate the entire batch
// before making any of it runnable, including implicit file ownership edges.
pub(super) fn append(run: &mut Run, batch: Vec<Assignment>, catalog: &Catalog) -> Result<(), String> {
    if batch.is_empty() || batch.len() + run.tasks.len() > 20 { return Err("Expected 1–20 total assignments per run".into()); }
    let mut ids = HashSet::new();
    let mut retired = HashSet::new();
    let mut goals = HashSet::new();
    let mut owners = HashMap::new();
    let mut additions = Vec::new();
    for t in &run.tasks {
        ids.insert(t.assignment.id.clone());
        if t.state == "retired" {
            retired.insert(&t.assignment.id);
            continue;
        }
        goals.insert(swarm::routing::goal_key(&t.assignment.objective));
        for file in &t.assignment.files { owners.insert(file.to_lowercase(), t.assignment.id.clone()); }
    }
    for mut a in batch {
        if a.id.is_empty() || a.id.len() > 48 || !a.id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c,b'-'|b'_'))
            || a.title.len() > 140 || [&a.title, &a.objective, &a.acceptance].iter().any(|s| s.trim().is_empty() || s.len() > 8000)
            || !goals.insert(swarm::routing::goal_key(&a.objective)) || ids.contains(&a.id) {
            return Err(format!("Invalid or duplicate assignment: {}", a.id));
        }
        if a.after.iter().any(|id| !ids.contains(id) || retired.contains(id)) || a.after.iter().collect::<HashSet<_>>().len() != a.after.len() {
            return Err(format!("{} must reference distinct earlier tasks", a.id));
        }
        ids.insert(a.id.clone());
        if a.model.is_none() {
            a.model = Some(run.model.clone());
            if a.thinking.is_none() { a.thinking = run.thinking.clone(); }
        }
        validate_model(catalog, a.model.as_deref().unwrap(), a.thinking.as_deref())?;
        a.files = a.claim()?.paths().cloned().collect();
        for file in &a.files {
            if let Some(previous) = owners.insert(file.to_lowercase(), a.id.clone()) && !a.after.contains(&previous) {
                a.after.push(previous);
            }
        }
        // Reproduce the combined failure, not just the files claimed by the fix.
        if let Some(start) = run.correction_start {
            for prior in run.tasks.get(..start).ok_or("Invalid repair checkpoint")? {
                if prior.state == "reviewed" && !prior.assignment.files.is_empty() && !a.after.contains(&prior.assignment.id) {
                    a.after.push(prior.assignment.id.clone());
                }
            }
        }
        let state = if a.after.is_empty() { "queued" } else { "waiting" };
        additions.push(Task { assignment: a, state: state.into(), retirement: None, attempts: vec![] });
    }
    run.tasks.extend(additions);
    Ok(())
}

pub(super) fn ready(tasks: &[Task]) -> Vec<usize> {
    let mut indices: Vec<_> = tasks.iter().enumerate().filter_map(|(i, t)| {
        (matches!(t.state.as_str(), "queued" | "waiting") && t.assignment.after.iter().all(|id|
            tasks.iter().any(|p| p.assignment.id == *id && p.state == "reviewed"))).then_some(i)
    }).collect();
    indices.sort_by_key(|&i| std::cmp::Reverse(tasks.iter().filter(|t| t.assignment.after.contains(&tasks[i].assignment.id)).count()));
    indices
}

// Cool down the whole harness, not just the affected run. No replay of a
// provider request: the scheduler always allocates a fresh, checkpointed attempt.
static COOLDOWN: LazyLock<Mutex<HashMap<String, std::time::Instant>>> = LazyLock::new(Default::default);

pub(super) fn backoff(agent: &str, error: &str, attempt: usize) -> bool {
    let error = error.to_ascii_lowercase();
    if !["rate limit", "rate_limit", "too many requests", "http 429"].iter().any(|s| error.contains(s)) { return false; }
    let until = std::time::Instant::now() + Duration::from_secs(15 << attempt.min(3));
    let mut deadlines = COOLDOWN.lock().unwrap();
    let deadline = deadlines.entry(agent.to_owned()).or_insert(until);
    *deadline = (*deadline).max(until);
    true
}

pub(super) fn cooling(agent: &str) -> bool {
    COOLDOWN.lock().unwrap().get(agent).is_some_and(|until| *until > std::time::Instant::now())
}

static CAPACITY: AtomicU64 = AtomicU64::new(0);
pub(super) struct Permit;
impl Permit {
    pub(super) fn acquire() -> Option<Self> {
        CAPACITY.try_update(Ordering::AcqRel, Ordering::Acquire, |n| (n < 4).then_some(n + 1)).ok().map(|_| Self)
    }
}
impl Drop for Permit {
    fn drop(&mut self) { CAPACITY.fetch_sub(1, Ordering::Release); }
}
