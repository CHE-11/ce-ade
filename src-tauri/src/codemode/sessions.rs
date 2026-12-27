use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
};

// A session keeps the Code Mode catalog it first advertised.
// Later prompts reuse that registration with the same session name.
#[derive(Default)]
struct Sessions {
    failed: HashSet<(String, String)>,
}
static SESSIONS: LazyLock<Mutex<Sessions>> = LazyLock::new(Default::default);

pub fn advertise(project: &str, key: &str) -> bool {
    let Ok(sessions) = SESSIONS.lock() else {
        return false;
    };
    !sessions.failed.contains(&(project.to_owned(), key.to_owned()))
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
    assert!(advertise("one", "chat"));
    suspend("one", "chat");
    assert!(failed("one", "chat"));
    assert!(!advertise("one", "chat"));
    assert!(advertise("two", "chat"));
    retry();
    assert!(advertise("one", "chat"));
}
