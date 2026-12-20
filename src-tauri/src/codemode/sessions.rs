use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
};

// A detached ACPX queue owner may retain its first MCP catalog across prompts.
// Once a session has advertised Code Mode, send subsequent prompts directly
// with the current config and the same session name and record guard.
#[derive(Default)]
struct Sessions {
    registered: HashSet<(String, String)>,
    failed: HashSet<(String, String)>,
}
static SESSIONS: LazyLock<Mutex<Sessions>> = LazyLock::new(Default::default);

pub fn advertise(project: &str, key: &str) -> bool {
    let Ok(mut sessions) = SESSIONS.lock() else {
        return false;
    };
    let id = (project.to_owned(), key.to_owned());
    if sessions.failed.contains(&id) {
        return false;
    }
    sessions.registered.insert(id);
    true
}
pub fn direct(project: &str, key: &str) -> bool {
    SESSIONS
        .lock()
        .is_ok_and(|s| s.registered.contains(&(project.to_owned(), key.to_owned())))
}
pub fn failed(project: &str, key: &str) -> bool {
    SESSIONS.lock().map_or(true, |s| {
        s.failed.contains(&(project.to_owned(), key.to_owned()))
    })
}
pub fn suspend(project: &str, key: &str) {
    if let Ok(mut sessions) = SESSIONS.lock() {
        sessions.failed.insert((project.to_owned(), key.to_owned()));
    }
}
pub fn retry() {
    if let Ok(mut sessions) = SESSIONS.lock() {
        sessions.failed.clear();
    }
}

#[test]
fn codemode_refresh_retains_session_identity() {
    assert!(!direct("one", "chat"));
    assert!(advertise("one", "chat"));
    suspend("one", "chat");
    assert!(failed("one", "chat"));
    assert!(!advertise("one", "chat"));
    assert!(direct("one", "chat"));
    assert!(!direct("two", "chat"));
    assert!(advertise("two", "chat"));
    retry();
    assert!(advertise("one", "chat"));
}
