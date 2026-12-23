//! Local chat metadata. Paseo owns the transcript and provider identity.
use super::*;
use sha2::{Digest, Sha256};

static WRITE: Mutex<()> = Mutex::new(());
pub(super) fn native(id: &str) -> bool {
    id.starts_with("paseo-") && valid_record_id(id)
}
fn dir(project: &str, agent: &str) -> PathBuf {
    let key = format!(
        "{:x}",
        Sha256::digest(format!("{project}\0{agent}").as_bytes())
    );
    crate::app_settings::state_folder()
        .join("paseo-records")
        .join(key)
}
pub(super) fn path(project: &str, agent: &str, name: &str, id: &str) -> Result<PathBuf, String> {
    let row = get(project, agent, id)?;
    if row.name != name {
        return Err("Paseo chat name mismatch.".into());
    }
    Ok(dir(project, agent).join(format!("{id}.json")))
}
fn get(project: &str, agent: &str, id: &str) -> Result<AgentSession, String> {
    if !native(id) {
        return Err("Switch to ACPX to continue this conversation.".into());
    }
    let file = dir(project, agent).join(format!("{id}.json"));
    let row: AgentSession =
        serde_json::from_value(read_session_file(&file)?).map_err(|e| e.to_string())?;
    if row.cwd != project || row.record_id != id {
        return Err("Paseo project mismatch.".into());
    }
    Ok(row)
}
pub(super) fn list(project: &str, agent: &str, closed: bool) -> Result<Vec<AgentSession>, String> {
    let root = dir(project, agent);
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut rows = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let file = entry.map_err(|e| e.to_string())?.path();
        if file.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Some(id) = file.file_stem().and_then(|v| v.to_str())
            && native(id)
        {
            let row = get(project, agent, id)?;
            if closed || !row.closed {
                rows.push(row)
            }
        }
    }
    rows.sort_by(|a, b| b.last_used_at.cmp(&a.last_used_at));
    Ok(rows)
}
fn save(agent: &str, row: &AgentSession) -> Result<(), String> {
    let root = dir(&row.cwd, agent);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    crate::fs_edit::atomic_write(
        &root.join(format!("{}.json", row.record_id)),
        &serde_json::to_vec(row).map_err(|e| e.to_string())?,
    )
}
pub(super) fn update(
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
    change: impl FnOnce(&mut AgentSession),
) -> Result<(), String> {
    let _guard = WRITE.lock().map_err(|_| "Paseo metadata unavailable")?;
    let mut row = get(project, agent, id)?;
    if row.name != name {
        return Err("Paseo chat name mismatch.".into());
    }
    change(&mut row);
    row.last_used_at = Some(jiff::Timestamp::now().to_string());
    save(agent, &row)
}
pub(super) fn find(project: &str, agent: &str, name: &str) -> Result<Option<AgentSession>, String> {
    Ok(list(project, agent, false)?
        .into_iter()
        .find(|row| row.name == name))
}
pub(super) fn ensure(project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    validate_token(name, "session name")?;
    if agent != "codex" {
        return Err(format!(
            "{agent} is unavailable with Paseo project permissions. Choose Codex."
        ));
    }
    let _guard = WRITE.lock().map_err(|_| "Paseo metadata unavailable")?;
    if let Some(row) = find(project, agent, name)? {
        return Ok(row);
    }
    if let Some(record) = saved_record(project, agent, name)
        && let Some(row) = session_from(&record)
        && !row.closed
    {
        if paseo_chat::binding(project, agent, name, &row.record_id)?.is_some() {
            return Ok(row);
        }
        return Err("Switch to ACPX to continue this conversation.".into());
    }
    let now = jiff::Timestamp::now().to_string();
    let row = AgentSession {
        runtime: runtime::RuntimeId::Paseo,
        record_id: format!("paseo-{}", uuid::Uuid::new_v4()),
        name: name.into(),
        cwd: project.into(),
        closed: false,
        created_at: Some(now.clone()),
        last_used_at: Some(now),
        title: None,
        request_summary: None,
    };
    save(agent, &row)?;
    Ok(row)
}
