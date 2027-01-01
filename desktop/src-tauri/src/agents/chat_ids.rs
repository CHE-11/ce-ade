//! A chat's own ID. Provider sessions belong to a chat, so the ID outlives any one of them.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Chat {
    project: String,
    /// Session name by agent.
    sessions: BTreeMap<String, String>,
}

type Chats = BTreeMap<String, Chat>;
static LOCK: Mutex<()> = Mutex::new(());

fn file() -> PathBuf {
    crate::app_settings::state_folder().join("chat-ids.json")
}

fn read(path: &Path) -> Result<Chats, String> {
    match std::fs::read(path) {
        // Replacing a damaged file would give every chat a new identity.
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Could not read chat IDs: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Chats::new()),
        Err(e) => Err(format!("Could not read chat IDs: {e}")),
    }
}

fn write(path: &Path, chats: &Chats) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    crate::fs_edit::atomic_write(path, &serde_json::to_vec(chats).map_err(|e| e.to_string())?)
}

fn owner(chats: &Chats, project: &str, agent: &str, session: &str) -> Option<String> {
    chats.iter()
        .find(|(_, chat)| chat.project == project && chat.sessions.get(agent).is_some_and(|name| name == session))
        .map(|(id, _)| id.clone())
}

fn id_in(path: &Path, project: &str, agent: &str, session: &str) -> Result<String, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let project = crate::project_ade::project_key(project);
    let mut chats = read(path)?;
    if let Some(id) = owner(&chats, &project, agent, session) {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    chats.insert(id.clone(), Chat { project, sessions: [(agent.to_owned(), session.to_owned())].into() });
    write(path, &chats)?;
    Ok(id)
}

fn forget_in(path: &Path, project: &str, agent: &str, session: &str) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut chats = read(path)?;
    let Some(id) = owner(&chats, &crate::project_ade::project_key(project), agent, session) else { return Ok(()) };
    let chat = chats.get_mut(&id).expect("found chat");
    chat.sessions.remove(agent);
    if chat.sessions.is_empty() {
        chats.remove(&id);
    }
    write(path, &chats)
}

fn relocate_in(path: &Path, previous: &str, project: &str) -> Result<(), String> {
    let (previous, project) = (crate::project_ade::project_key(previous), crate::project_ade::project_key(project));
    if previous == project {
        return Ok(());
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut chats = read(path)?;
    let mut moved = false;
    for chat in chats.values_mut().filter(|chat| chat.project == previous) {
        chat.project.clone_from(&project);
        moved = true;
    }
    if moved { write(path, &chats) } else { Ok(()) }
}

/// The chat that owns this session. A new session starts a new chat.
pub(super) fn id(project: &str, agent: &str, session: &str) -> Result<String, String> {
    id_in(&file(), project, agent, session)
}

/// Called when a session is deleted, so a later session with the same name is a new chat.
pub(super) fn forget(project: &str, agent: &str, session: &str) {
    if let Err(error) = forget_in(&file(), project, agent, session) {
        eprintln!("{error}");
    }
}

pub(super) fn relocate(previous: &str, project: &str) -> Result<(), String> {
    relocate_in(&file(), previous, project)
}

#[test]
fn ids_are_stable_separate_and_follow_the_project() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("chat-ids-{}", uuid::Uuid::new_v4()));
    let path = dir.join("chat-ids.json");
    let id = |project: &str, agent: &str, session: &str| id_in(&path, project, agent, session).unwrap();
    let main = id("/repo", "codex", "main");
    assert_eq!(id("/repo/", "codex", "main"), main);
    let others = [id("/repo", "claude", "main"), id("/repo", "codex", "side"), id("/other", "codex", "main")];
    assert!(!others.contains(&main));

    relocate_in(&path, "/repo", "/moved").unwrap();
    assert_eq!(id("/moved", "codex", "main"), main);
    forget_in(&path, "/moved", "codex", "main").unwrap();
    assert_ne!(id("/moved", "codex", "main"), main);
    assert_eq!(id("/moved", "claude", "main"), others[0]);

    std::fs::write(&path, "damaged").unwrap();
    assert!(id_in(&path, "/moved", "codex", "main").is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"damaged");
    std::fs::remove_dir_all(dir).unwrap();
}
