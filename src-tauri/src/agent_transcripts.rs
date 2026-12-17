use crate::{agents, app_storage, project_identity};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use tauri::AppHandle;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    version: u8,
    id: String,
    project_id: String,
    agent: String,
    title: String,
    updated_at: Option<String>,
    archived: bool,
    #[serde(default)]
    model: Option<String>,
    messages: Vec<Message>,
}

#[derive(Serialize, Deserialize)]
struct Message {
    role: String,
    text: String,
}

fn visible(history: &serde_json::Value) -> Vec<Message> {
    history["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let role = match entry["kind"].as_str()? {
                "user" => "user",
                "message" => "assistant",
                _ => return None,
            };
            Some(Message {
                role: role.into(),
                text: entry["text"].as_str()?.into(),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn agent_transcripts(
    app: AppHandle,
    project: String,
    export_agents: Vec<String>,
    record: Option<String>,
    model: Option<String>,
    destination: Option<String>,
) -> Result<Vec<Transcript>, String> {
    crate::blocking(move || {
        let id = project_identity::registered_id(&project)
            .ok_or("Link this project to a project ID before sharing transcripts.")?;
        uuid::Uuid::parse_str(&id).map_err(|e| e.to_string())?;
        let _guard=app_storage::storage_lock()?;
        let root = app_storage::config(&app)?;
        if record.is_some() && destination.as_deref()!=root.to_str() {return Err("Conversation folder changed. Use Copy project chats to retry.".into());}
        if root.join("ai-chat").is_symlink(){return Err("Unexpected chat link".into())}
        if !root.is_dir() { return Err("Conversation folder unavailable".into()); }
        let dir = root.join("ai-chat/agents").join(&id);
        if root.join("ai-chat/agents").is_symlink() || dir.is_symlink() { return Err("Unexpected transcript link".into()); }
        for agent in export_agents {
            for session in agents::sessions_with_closed(&project, &agent, true)? {
                if record.as_ref().is_some_and(|r| r != &session.record_id) || session.record_id.is_empty() { continue; }
                let key = format!("{:x}", Sha256::digest(format!("{id}\0{agent}\0{}",session.record_id)));
                let path = dir.join(format!("{key}.json"));
                if path.is_symlink() { return Err("Unexpected transcript link".into()); }
                let history = agents::portable_record(&project,&agent,&session.name,&session.record_id)?;
                let messages = visible(&history);
                if messages.is_empty() { continue; }
                let mut transcript = Transcript {
                    model:model.clone(), version: 1, id: key, project_id: id.clone(), agent: agent.clone(),
                    title: session.title.unwrap_or(session.name), updated_at: session.last_used_at,
                    archived: session.closed, messages
                };
                let mut data = serde_json::to_vec_pretty(&transcript).map_err(|e| e.to_string())?;
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                if path.exists() {
                    let previous = fs::read(&path).map_err(|e| e.to_string())?;
                    if previous == data { continue; }
                    let old: Transcript = serde_json::from_slice(&previous).map_err(|e| e.to_string())?;
                    if transcript.model.is_none() {
                        transcript.model=old.model;
                        data=serde_json::to_vec_pretty(&transcript).map_err(|e|e.to_string())?;
                        if data==previous {continue}
                    }
                    if old.id != transcript.id || old.project_id != id || old.messages.len() > transcript.messages.len()
                        || old.messages.iter().zip(&transcript.messages).any(|(a,b)| a.role != b.role || a.text != b.text) {
                        return Err("Transcript conflict. Both the local session and saved copy have been preserved.".into());
                    }
                }
                crate::fs_edit::atomic_write(&path,&data)?;
            }
        }
        if record.is_some(){return Ok(Vec::new())}
        let mut items = Vec::new();
        if dir.is_dir() {
            for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
                let path = entry.map_err(|e| e.to_string())?.path();
                if path.extension().is_none_or(|s| s != "json") || path.is_symlink() { continue; }
                if let Ok(bytes) = fs::read(path)
                    && let Ok(t) = serde_json::from_slice::<Transcript>(&bytes)
                    && t.project_id == id && t.version == 1 { items.push(t); }
            }
        }
        items.sort_by(|a,b| b.updated_at.cmp(&a.updated_at));
        Ok(items)
    }).await
}

#[test]
fn only_visible_text_is_portable() {
    let items = visible(
        &serde_json::json!({"entries":[{"kind":"user","text":"hello","context":"private"},{"kind":"thought","text":"private"},{"kind":"tool","text":"private"},{"kind":"message","text":"ok"}]}),
    );
    assert_eq!(items.len(), 2);
    assert!(!serde_json::to_string(&items).unwrap().contains("private"));
}
