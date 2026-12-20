use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub limit: usize,
    #[serde(default)]
    pub coding: bool,
    #[serde(default)]
    pub worktree: Option<super::worktree::Settings>,
    #[serde(default)]
    pub repairs: Vec<Task>,
    #[serde(default)]
    pub validation_attempt: usize,
    #[serde(default)]
    pub budget: u64,
    #[serde(default)]
    pub worker_budget: u64,
    pub review: bool,
    pub models: Vec<String>,
    pub pin: String,
    pub effort: String,
    pub preset: String,
    pub brief: String,
    #[serde(default)]
    pub resumable: bool,
    #[serde(default)]
    pub resume_from: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Task {
    pub role: String,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    pub goal: String,
    pub difficulty: u8,
    #[serde(default)]
    pub after: Vec<usize>,
}

impl Task {
    pub fn paths(&self) -> impl Iterator<Item = &String> {
        self.file.iter().chain(self.files.iter())
    }

    pub fn claim(&mut self, owners: &mut HashSet<String>) -> Result<(), String> {
        self.claim_paths(owners, 3)
    }

    pub fn claim_worktree(&mut self) -> Result<(), String> {
        self.claim_paths(&mut HashSet::new(), 16)
    }

    fn claim_paths(&mut self, owners: &mut HashSet<String>, limit: usize) -> Result<(), String> {
        let mut paths: Vec<_> = self.paths().map(|s| s.replace('\\', "/")).collect();
        if paths.len() > limit {
            return Err(format!("Maximum {limit} source files per worker"));
        }
        let mut keys = HashSet::new();
        for path in &paths {
            let key = super::draft::key(path)?;
            if owners.contains(&key) || !keys.insert(key) {
                return Err(format!("Duplicate file assignment: {path}"));
            }
        }
        owners.extend(keys);
        self.file = if paths.is_empty() {
            None
        } else {
            Some(paths.remove(0))
        };
        self.files = paths;
        Ok(())
    }
}

pub fn goal_key(goal: &str) -> String {
    goal.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches(['.', '?', '!'])
        .to_lowercase()
}

pub fn parse(raw: &str) -> Result<Vec<Task>, String> {
    let raw = raw
        .trim()
        .trim_start_matches("```json")
        .trim_matches('`')
        .trim();
    let tasks: Vec<Task> =
        serde_json::from_str(raw).map_err(|_| "Planner did not return an assignment list")?;
    if tasks.len() > 8 {
        return Err("Assignment limit exceeded".into());
    }
    let mut seen = HashSet::new();
    for (i, t) in tasks.iter().enumerate() {
        if t.role.trim().is_empty()
            || t.role.len() > 64
            || t.goal.trim().is_empty()
            || t.goal.len() > 1600
            || !(1..=3).contains(&t.difficulty)
            || t.after.iter().any(|n| *n >= i)
            || t.after.iter().collect::<HashSet<_>>().len() != t.after.len()
            || !seen.insert(goal_key(&t.goal))
        {
            return Err("Invalid or duplicate assignment".into());
        }
    }
    Ok(tasks)
}

/// Repair rounds reuse approved ownership and cannot introduce dependencies,
/// alias another target, or silently become a general planning request.
pub fn repair_tasks(tasks: &[Task]) -> Result<Vec<Task>, String> {
    let tasks = parse(&serde_json::to_string(tasks).map_err(|e| e.to_string())?)?;
    let mut paths = HashSet::new();
    for task in &tasks {
        let file = task.file.as_deref().ok_or("Missing repair target")?;
        if !task.files.is_empty()
            || !task.after.is_empty()
            || !paths.insert(super::draft::key(file)?)
        {
            return Err("Invalid repair assignments".into());
        }
    }
    Ok(tasks)
}

/// Prefer investigations that unlock several pending assignments.
pub fn ready(states: &[(&str, &[usize])], slots: usize) -> Vec<usize> {
    let mut ready: Vec<_> = states
        .iter()
        .enumerate()
        .filter(|(_, (state, deps))| {
            *state == "queued"
                && deps
                    .iter()
                    .all(|d| states.get(*d).is_some_and(|s| s.0 == "done"))
        })
        .map(|(i, _)| i)
        .collect();
    ready.sort_by_key(|i| {
        std::cmp::Reverse(
            states
                .iter()
                .filter(|(state, deps)| *state == "queued" && deps.contains(i))
                .count(),
        )
    });
    ready.truncate(slots);
    ready
}

/// Retry a transient failure once in a fresh session, preserving model pins.
/// Move away from a failing model if the provider advertises an alternative.
pub fn reassignment(
    task: &Task,
    opts: &Options,
    lead: &Option<String>,
    failed: &Option<String>,
) -> (Option<String>, Option<String>) {
    let (mut model, effort) = route(task, opts, lead, true);
    if model == *failed && !opts.models.contains(&opts.pin) {
        let alternatives = opts.models.iter().filter(|m| Some(*m) != failed.as_ref());
        if let Some(stronger) = alternatives.clone().find(|m| {
            let id = m.to_lowercase();
            !["mini", "flash", "haiku", "nano"]
                .iter()
                .any(|s| id.contains(s))
        }) {
            model = Some(stronger.clone());
        }
    }
    (model, effort)
}

pub fn retryable(error: &str) -> bool {
    let msg = error.to_ascii_lowercase();
    ![
        "denied",
        "permission",
        "unauthorized",
        "forbidden",
        "rate limit",
        "quota",
        "cancel",
        "stopped",
        "authentication",
    ]
    .iter()
    .any(|s| msg.contains(s))
}

/// One bounded follow-up per assignment. It may refine the original scope only.
pub fn follow_up(reply: &str, attempt: usize, preset: &str) -> Option<String> {
    if attempt != 1 || preset == "Economy" || !retryable(reply) {
        return None;
    }
    let question = reply
        .trim()
        .strip_prefix("NEEDS_RESEARCH:")?
        .lines()
        .next()?
        .trim();
    if question.is_empty() || question.len() > 500 {
        return None;
    }
    Some(question.to_owned())
}

pub fn route(
    t: &Task,
    opts: &Options,
    lead: &Option<String>,
    retry: bool,
) -> (Option<String>, Option<String>) {
    let tier = if retry { 3 } else { t.difficulty };
    let desired = match (tier, opts.preset.as_str()) {
        (1, "Economy") => "minimal",
        (1, _) => "low",
        (2, "Performance") => "high",
        (2, _) => "medium",
        _ => "high",
    };
    let effort = if opts.effort.is_empty() {
        desired
    } else {
        &opts.effort
    };
    let mut model = lead.clone();
    if !opts.pin.is_empty() && opts.models.contains(&opts.pin) {
        model = Some(opts.pin.clone());
    } else if tier == 1 || (tier == 2 && opts.preset == "Economy") {
        if let Some(light) = opts.models.iter().find(|m| {
            let id = m.to_lowercase();
            ["mini", "flash", "haiku", "nano"]
                .iter()
                .any(|s| id.contains(s))
        }) {
            model = Some(light.clone());
        }
    } else if tier == 3
        && lead.as_ref().is_some_and(|id| {
            ["mini", "flash", "haiku", "nano", "sonnet"]
                .iter()
                .any(|s| id.to_lowercase().contains(s))
        })
    {
        if let Some(advanced) = opts.models.iter().find(|m| {
            let id = m.to_lowercase();
            id.contains("opus") || id.contains("gemini") && id.contains("pro")
        }) {
            model = Some(advanced.clone());
        }
    }
    (model, Some(effort.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equivalent_goals_and_overlapping_paths_are_rejected() {
        assert_eq!(goal_key("Read   code!"), goal_key(" read CODE "));
        let mut owners = HashSet::new();
        let mut tasks=parse(r#"[{"role":"A","goal":"Edit","difficulty":2,"files":["a.ts","b.ts"]},{"role":"B","goal":"Write","difficulty":2,"files":["c.ts","B.ts"]}]"#).unwrap();
        tasks[0].claim(&mut owners).unwrap();
        assert!(tasks[1].claim(&mut owners).is_err());
        assert!(!owners.contains("c.ts"));
    }

    #[test]
    fn follow_up_is_explicit_and_bounded() {
        let request = "NEEDS_RESEARCH: Check callers\nPartial findings";
        assert_eq!(
            follow_up(request, 1, "Balanced").as_deref(),
            Some("Check callers")
        );
        assert_eq!(follow_up(request, 2, "Balanced"), None);
        assert_eq!(follow_up(request, 1, "Economy"), None);
        assert_eq!(
            follow_up("NEEDS_RESEARCH: Permission denied", 1, "Balanced"),
            None
        );
        assert_eq!(follow_up("Already done", 1, "Balanced"), None);
    }

    #[test]
    fn prioritizes_ready_dependencies_within_capacity() {
        let mut tasks: [(&str, &[usize]); 4] = [
            ("queued", &[]),
            ("queued", &[]),
            ("queued", &[1]),
            ("queued", &[1, 2]),
        ];
        assert_eq!(ready(&tasks, 1), [1]);
        assert!(ready(&tasks, 0).is_empty());
        tasks[1].0 = "failed";
        assert_eq!(ready(&tasks, 3), [0]);
        tasks[1].0 = "done";
        assert_eq!(ready(&tasks, 3), [2, 0]);
        tasks[2].0 = "cancelled";
        assert_eq!(ready(&tasks, 3), [0]);
    }

    #[test]
    fn no_automatic_retries_for_denials_or_quota() {
        for message in [
            "Permission denied",
            "out of quota",
            "cancelled",
            "rate limit",
        ] {
            assert!(!retryable(message));
        }
        assert!(retryable("Model unavailable"));
    }

    #[test]
    fn rejects_cycles_duplicates_and_bad_difficulty() {
        let first = r#"{"role":"Explorer","goal":"Find files","difficulty":1}"#;
        assert!(parse(&format!("[{first},{first}]")).is_err());
        assert!(parse(r#"[{"role":"A","goal":"Read","difficulty":1,"after":[0]}]"#).is_err());
        assert!(parse(r#"[{"role":"A","goal":"Read","difficulty":5}]"#).is_err());
        assert!(parse("[]").unwrap().is_empty());
        assert_eq!(parse(&format!("[{first}]")).unwrap().len(), 1);
    }

    #[test]
    fn repairs_require_distinct_project_source_files() {
        let mut task = Task {
            role: "Author".into(),
            file: Some("src/main.rs".into()),
            goal: "Fix error".into(),
            difficulty: 2,
            files: vec![],
            after: vec![],
        };
        assert!(repair_tasks(&[task.clone()]).is_ok());
        let first = task.clone();
        task.goal = "Another fix".into();
        task.file = Some("SRC/Main.rs".into());
        assert!(repair_tasks(&[first, task.clone()]).is_err());
        task.file = Some("../main.rs".into());
        assert!(repair_tasks(&[task.clone()]).is_err());
        task.file = None;
        assert!(repair_tasks(&[task]).is_err());
    }

    #[test]
    fn routes_only_available_specialists_and_honors_pin() {
        let task = Task {
            role: "Explorer".into(),
            file: None,
            goal: "Read".into(),
            files: vec![],
            after: vec![],
            difficulty: 1,
        };
        let mut opts = Options {
            limit: 2,
            coding: false,
            worktree: None,
            repairs: vec![],
            validation_attempt: 0,
            resumable: false,
            resume_from: None,
            budget: 0,
            worker_budget: 0,
            review: false,
            models: vec!["mini".into()],
            pin: "unavailable".into(),
            effort: String::new(),
            preset: "Balanced".into(),
            brief: String::new(),
        };
        let lead = Some("lead".to_string());
        assert_eq!(
            route(&task, &opts, &lead, false),
            (Some("mini".into()), Some("low".into()))
        );
        assert_eq!(
            route(&task, &opts, &lead, true),
            (lead.clone(), Some("high".into()))
        );
        opts.models.push("pro".into());
        assert_eq!(
            reassignment(&task, &opts, &lead, &lead),
            (Some("pro".into()), Some("high".into()))
        );
        opts.pin = "mini".into();
        assert_eq!(
            reassignment(&task, &opts, &lead, &Some("mini".into())).0,
            Some("mini".into())
        );
        assert_eq!(route(&task, &opts, &lead, true).0, Some("mini".into()));
        opts.models.clear();
        assert_eq!(route(&task, &opts, &lead, false).0, lead);
    }
}
