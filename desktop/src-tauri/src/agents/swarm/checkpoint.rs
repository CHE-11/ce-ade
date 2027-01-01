//! Saved research is evidence for a new turn. It never carries execution permissions.
use super::routing::Task;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTask {
    #[serde(default)]
    pub branch: Option<super::worktree::Branch>,
    pub task: Task,
    #[serde(default)]
    pub proposals: Vec<super::workspace::Saved>,
    #[serde(default)]
    pub attempt: usize,
    pub state: String,
    pub result: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub reported_model: Option<String>,
    pub reported_effort: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    #[serde(default)]
    pub worktree: Option<(super::worktree::Settings, String, String)>,
    pub project: String,
    pub agent: String,
    pub session: String,
    pub record_id: String,
    pub turn_id: String,
    pub brief: String,
    pub updated_at: u64,
    #[serde(default)]
    pub coding: bool,
    #[serde(default)]
    pub validation_attempt: usize,
    pub tasks: Vec<SavedTask>,
}

impl Checkpoint {
    pub fn matches(&self, project: &str, agent: &str, session: &str, record: &str) -> bool {
        !record.is_empty()
            && self.record_id == record
            && self.project == project
            && self.agent == agent
            && self.session == session
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.tasks.is_empty()
            || self.tasks.len() > 8
            || self.brief.trim().is_empty()
            || self.brief.len() > 128_000
        {
            return Err("Invalid Swarm checkpoint".into());
        }
        let mut owners = std::collections::HashSet::new();
        for (i, w) in self.tasks.iter().enumerate() {
            let mut task = w.task.clone();
            if self.worktree.is_some() {
                task.claim_worktree()?;
            } else {
                task.claim(&mut owners)?;
            }
            if w.attempt > 3
                || (!self.coding && (task.file.is_some() || !w.proposals.is_empty()))
                || (!w.proposals.is_empty()
                    && (w.state != "done" || w.proposals.len() != task.paths().count()))
            {
                return Err("Invalid saved draft ownership".into());
            }
            // Index zero belongs to the planner, which has already finished.
            if w.task.after.iter().any(|d| *d == 0 || *d > i)
                || w.task.goal.trim().is_empty()
                || w.task.goal.len() > 2400
                || w.task.role.len() > 64
                || !(1..=3).contains(&w.task.difficulty)
                || !matches!(w.state.as_str(), "queued" | "done" | "cancelled")
                || (w.state == "done"
                    && (w.result.trim().is_empty()
                        || w.result.len() > 12800
                        || w.task
                            .after
                            .iter()
                            .any(|d| self.tasks[*d - 1].state != "done")))
            {
                return Err("Invalid saved Swarm assignment".into());
            }
        }
        Ok(())
    }
}

pub fn recover_state(state: &str) -> &'static str {
    match state {
        "done" => "done",
        "cancelled" | "stopping" => "cancelled",
        _ => "queued",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Checkpoint {
        let first = SavedTask {
            branch: None,
            proposals: vec![],
            attempt: 1,
            task: Task {
                role: "Explorer".into(),
                file: None,
                files: vec![],
                goal: "Find entry".into(),
                difficulty: 1,
                after: vec![],
            },
            state: "done".into(),
            result: "src/main.rs".into(),
            model: None,
            effort: None,
            reported_model: None,
            reported_effort: None,
        };
        let mut second = first.clone();
        second.task.after = vec![1];
        second.state = "queued".into();
        second.result.clear();
        Checkpoint {
            worktree: None,
            coding: false,
            validation_attempt: 0,
            project: "p".into(),
            agent: "a".into(),
            session: "s".into(),
            record_id: "r".into(),
            turn_id: "turn-1".into(),
            brief: "Trace entry".into(),
            updated_at: 1,
            tasks: vec![first, second],
        }
    }
    #[test]
    fn checkpoint_roundtrip_is_bound_to_original_chat() {
        let saved: Checkpoint =
            serde_json::from_slice(&serde_json::to_vec(&fixture()).unwrap()).unwrap();
        assert!(saved.validate().is_ok());
        assert!(saved.matches("p", "a", "s", "r"));
        assert!(!saved.matches("p", "a", "s", "new"));
        assert!(!saved.matches("p", "other", "s", "r"));
        assert!(!saved.matches("other", "a", "s", "r"));
        assert_eq!(saved.tasks[0].result, "src/main.rs");
    }
    #[test]
    fn malformed_dependencies_never_reach_scheduler() {
        for bad in [0, 2, 100] {
            let mut saved = fixture();
            saved.tasks[1].task.after = vec![bad];
            assert!(saved.validate().is_err());
        }
    }
    #[test]
    fn never_resume_cancelled_or_repeat_finished_work() {
        for state in ["running", "blocked", "failed", "queued"] {
            assert_eq!(recover_state(state), "queued")
        }
        assert_eq!(recover_state("done"), "done");
        assert_eq!(recover_state("stopping"), "cancelled");
        assert_eq!(recover_state("cancelled"), "cancelled");
    }
}
