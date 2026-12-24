//! Cover the gaps before child registration and between attempts. Setup commands
//! run synchronously on the prompt's blocking worker, including session retries.
use super::{PromptRequest, TurnResult, TurnStatus};
use std::sync::Mutex;
use std::thread::{self, ThreadId};

struct Pending {
    id: String,
    project: String,
    agent: String,
    session: String,
    worker: Option<ThreadId>,
    stopped: bool,
}

static PENDING: Mutex<Vec<Pending>> = Mutex::new(Vec::new());

pub(super) fn while_idle(project: &str, agent: &str, session: &str, write: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    if pending.iter().any(|p| super::same_dir(&p.project, project) && p.agent == agent && p.session == session) {
        return Err("Wait for the current turn to finish.".into());
    }
    write()
}

pub(crate) struct Guard(String);

impl Guard {
    pub(crate) fn register(request: &PromptRequest) -> Result<Self, String> {
        let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
        if pending.iter().any(|p| p.id == request.turn_id) {
            return Err("This turn is already running.".into());
        }
        pending.push(Pending {
            id: request.turn_id.clone(),
            project: request.project.clone(),
            agent: request.agent.clone(),
            session: request.session.clone(),
            worker: None,
            stopped: false,
        });
        Ok(Self(request.turn_id.clone()))
    }

    pub(crate) fn run(self, prompt: impl FnOnce() -> Result<TurnResult, String>) -> Result<TurnResult, String> {
        {
            let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
            let entry = pending.iter_mut().find(|p| p.id == self.0).unwrap();
            entry.worker = Some(thread::current().id());
        }
        let result = check().and_then(|_| prompt());
        if !stopped() {
            return result;
        }
        let mut result = result.unwrap_or_else(|_| TurnResult {
            turn_id: self.0.clone(), status: TurnStatus::Cancelled, code: None,
            stop_reason: None, record_id: None, message: None, stderr: String::new(), argv: vec![],
        });
        result.status = TurnStatus::Cancelled;
        result.message = None;
        Ok(result)
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        PENDING.lock().unwrap_or_else(|e| e.into_inner()).retain(|p| p.id != self.0);
    }
}

pub(super) fn stop_matching(key: Option<&str>) {
    for entry in PENDING.lock().unwrap_or_else(|e| e.into_inner()).iter_mut() {
        if key.is_none_or(|k| crate::project_ade::project_key(&entry.project) == k) {
            entry.stopped = true;
        }
    }
}

pub(super) fn request(id: &str, project: &str, agent: &str, session: &str) -> Result<bool, String> {
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(entry) = pending.iter_mut().find(|p| p.id == id) else { return Ok(false) };
    if entry.project != project || entry.agent != agent || entry.session != session {
        return Err("The turn belongs to a different conversation.".into());
    }
    entry.stopped = true;
    Ok(true)
}

pub(super) fn stopped() -> bool {
    let worker = thread::current().id();
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).iter()
        .any(|p| p.worker == Some(worker) && p.stopped)
}

pub(super) fn check() -> Result<(), String> {
    if stopped() { Err("Turn cancelled.".into()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn register(id: &str) -> Guard {
        Guard::register(&serde_json::from_value(serde_json::json!({
            "turnId": id, "project": "/repo", "agent": "codex",
            "session": "main", "prompt": "hi"
        })).unwrap()).unwrap()
    }

    #[test]
    fn project_close_cancels_before_worker_registration() {
        let guard = Guard::register(&serde_json::from_value(serde_json::json!({
            "turnId": "project-close-pending", "project": "closing", "agent": "codex",
            "session": "main", "prompt": "hi"
        })).unwrap()).unwrap();
        stop_matching(Some("closing"));
        let result = guard.run(|| panic!("closed project dispatched")).unwrap();
        assert!(matches!(result.status, TurnStatus::Cancelled));
    }

    #[test]
    fn stop_before_worker_prevents_dispatch_and_expires() {
        let id = "stop-before-worker";
        let guard = register(id);
        assert!(request(id, "/repo", "codex", "main").unwrap());
        let result = guard.run(|| panic!("cancelled prompt dispatched")).unwrap();
        assert!(matches!(result.status, TurnStatus::Cancelled));
        assert!(!request(id, "/repo", "codex", "main").unwrap());
    }

    #[test]
    fn stop_during_setup_is_scoped_to_the_worker_and_chat() {
        let id = "stop-during-setup";
        let result = register(id).run(|| {
            assert!(request(id, "/repo", "codex", "other").is_err());
            assert!(!stopped());
            thread::spawn(move || {
                assert!(request(id, "/repo", "codex", "main").unwrap());
                assert!(!stopped());
            }).join().unwrap();
            check()?;
            panic!("continued after stop")
        }).unwrap();
        assert!(matches!(result.status, TurnStatus::Cancelled));
        assert!(!stopped());
    }
}
