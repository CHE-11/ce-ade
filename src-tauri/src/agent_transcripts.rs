use crate::{agents, app_storage, project_identity};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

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
    #[serde(default)]
    source_device: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    received_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    running_on: Vec<String>,
    messages: Vec<Message>,
}

#[derive(Serialize, Deserialize)]
struct Message {
    role: String,
    text: String,
}

pub(crate) fn device() -> String {
    let name = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Unknown computer".into());
    let machine = crate::app_settings::current_machine_guid();
    let hash = format!("{:x}", Sha256::digest(format!("ce-ade-chat:{machine}")));
    format!("{name} ({})", &hash[..10])
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    device: String,
    revisions: std::collections::BTreeMap<String, String>,
}

// Each device owns its file. Never update a receipt just because another device did.
pub(crate) fn receipts(root: &std::path::Path, scope: &str,
    revisions: std::collections::BTreeMap<String, String>,
) -> Result<std::collections::HashMap<String, Vec<String>>, String> {
    let mut result = std::collections::HashMap::<String, Vec<String>>::new();
    if revisions.is_empty() { return Ok(result); }
    let parent = root.join("receipts");
    let dir = parent.join(format!("{:x}", Sha256::digest(scope)));
    if parent.is_symlink() || dir.is_symlink() { return Err("Unexpected chat receipt link".into()); }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let device = device();
    let path = dir.join(format!("{:x}.json", Sha256::digest(&device)));
    if path.is_symlink() { return Err("Unexpected device link".into()); }
    let local = Receipt {device, revisions};
    let bytes = serde_json::to_vec(&local).map_err(|e| e.to_string())?;
    if fs::read(&path).ok().as_ref() != Some(&bytes) {
        crate::fs_edit::atomic_write(&path, &bytes)?;
    }
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let file = entry.path();
        if file == path || file.is_symlink() || file.extension().is_none_or(|ext| ext != "json") { continue; }
        let Some(other) = fs::read(file).ok().and_then(|data| serde_json::from_slice::<Receipt>(&data).ok()) else {continue};
        if other.device == local.device { continue; }
        for (key, rev) in other.revisions {
            if local.revisions.get(&key) == Some(&rev) {
                result.entry(key).or_default().push(other.device.clone());
            }
        }
    }
    Ok(result)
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
    remove: Option<String>,
    running: Option<bool>,
    parent_id: Option<String>,
) -> Result<Vec<Transcript>, String> {
    crate::blocking(move || {
        let id = project_identity::registered_id(&project)
            .ok_or("Link this project to a project ID before sharing transcripts.")?;
        uuid::Uuid::parse_str(&id).map_err(|e| e.to_string())?;
        let _guard=app_storage::storage_lock()?;
        let root = app_storage::config(&app)?;
        if (record.is_some() || destination.is_some()) && destination.as_deref()!=root.to_str() {return Err("Conversation folder changed. Reopen the project to retry.".into());}
        if root.join("ai").is_symlink(){return Err("Unexpected chat link".into())}
        if !root.is_dir() { return Err("Conversation folder unavailable".into()); }
        let dir = root.join("ai/agents").join(&id);
        if root.join("ai/agents").is_symlink() || dir.is_symlink() { return Err("Unexpected transcript link".into()); }
        // A heartbeat describes a native turn, never grants authority to control it.
        if let Some(active) = running {
            let agent = export_agents.first().ok_or("Missing agent")?;
            let record = record.as_ref().ok_or("Missing session")?;
            let key = format!("{:x}", Sha256::digest(format!("{id}\0{agent}\0{record}")));
            let host = device();
            let path = dir.join(format!("{key}.{:x}.activity", Sha256::digest(&host)));
            if path.is_symlink() { return Err("Unexpected activity link".into()); }
            if dir.join(format!("{key}.json")).is_file() {
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
                let pulse = serde_json::to_vec(&(host, if active { now } else { 0 })).map_err(|e| e.to_string())?;
                crate::fs_edit::atomic_write(&path, &pulse)?;
            }
            return Ok(Vec::new());
        }
        if let Some(key) = remove {
            if destination.is_none() || key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Invalid shared chat".into());
            }
            let path = dir.join(format!("{key}.json"));
            let marker = dir.join(format!("{key}.deleted"));
            if !path.is_file() || path.is_symlink() || marker.is_symlink() { return Err("Invalid transcript path".into()); }
            crate::fs_edit::atomic_write(&marker, b"deleted")?;
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        let store = app.store("settings.json").map_err(|e| e.to_string())?;
        let auto_save = || store.get("autoTranscripts") == Some(serde_json::json!(true));
        let bulk_save = record.is_none() && !export_agents.is_empty();
        let since = app_storage::chat_sync_since(&app)?.unwrap_or(u64::MAX);
        let mut found = false;
        for agent in export_agents {
            if !auto_save() { return Ok(Vec::new()); }
            for session in agents::sessions_with_closed(&project, &agent, true)? {
                if record.as_ref().is_some_and(|r| r != &session.record_id) || session.record_id.is_empty() { continue; }
                let key = format!("{:x}", Sha256::digest(format!("{id}\0{agent}\0{}",session.record_id)));
                let path = dir.join(format!("{key}.json"));
                if path.is_symlink() { return Err("Unexpected transcript link".into()); }
                if dir.join(format!("{key}.deleted")).exists() {
                    found = true;
                    continue;
                }
                let history = agents::portable_record(&project,&agent,&session.name,&session.record_id)?;
                if since > 0 && !created_after(&history["createdAt"], since) {
                    found = true;
                    continue;
                }
                let messages = visible(&history);
                if messages.is_empty() { continue; }
                found = true;
                let mut transcript = Transcript {
                    running_on: Vec::new(),
                    parent_id: parent_id.clone().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())),
                    received_by: Vec::new(), source_device: Some(device()), model:model.clone(), version: 1, id: key, project_id: id.clone(), agent: agent.clone(),
                    title: session.title.unwrap_or(session.name), updated_at: session.last_used_at,
                    archived: session.closed, messages
                };
                let mut data = serde_json::to_vec_pretty(&transcript).map_err(|e| e.to_string())?;
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                if path.exists() {
                    let previous = fs::read(&path).map_err(|e| e.to_string())?;
                    if previous == data { continue; }
                    let old: Transcript = serde_json::from_slice(&previous).map_err(|e| e.to_string())?;
                    if transcript.model.is_none() || transcript.parent_id.is_none() {
                        transcript.model = transcript.model.or(old.model);
                        transcript.parent_id = transcript.parent_id.or(old.parent_id);
                        data=serde_json::to_vec_pretty(&transcript).map_err(|e|e.to_string())?;
                        if data==previous {continue}
                    }
                    if old.id != transcript.id || old.project_id != id || old.messages.len() > transcript.messages.len()
                        || old.messages.iter().zip(&transcript.messages).any(|(a,b)| a.role != b.role || a.text != b.text) {
                        return Err("Transcript conflict. Both the local session and saved copy have been preserved.".into());
                    }
                }
                if !auto_save() { return Ok(Vec::new()); }
                crate::fs_edit::atomic_write(&path,&data)?;
            }
        }
        if record.is_some() {
            if !found { return Err("Session messages are not available yet.".into()); }
            return Ok(Vec::new());
        }
        if bulk_save { return Ok(Vec::new()); }
        let mut items = Vec::new();
        let mut revisions = std::collections::BTreeMap::new();
        let mut activity = std::collections::HashMap::<String, Vec<String>>::new();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        if dir.is_dir() {
            for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
                let path = entry.map_err(|e| e.to_string())?.path();
                if path.is_symlink() { continue; }
                if path.extension().is_some_and(|s| s == "activity")
                    && let Some(key) = path.file_name().and_then(|s| s.to_str()).and_then(|s| s.get(..64))
                    && let Ok(bytes) = fs::read(&path)
                    && let Ok((host, time)) = serde_json::from_slice::<(String, u64)>(&bytes)
                    && time.abs_diff(now) < 90 {
                    activity.entry(key.into()).or_default().push(host);
                }
                if path.extension().is_none_or(|s| s != "json") { continue; }
                if let Ok(bytes) = fs::read(&path)
                    && let Ok(mut t) = serde_json::from_slice::<Transcript>(&bytes)
                    && t.project_id == id && t.version == 1 && t.id.len() == 64
                    && t.id.bytes().all(|c| c.is_ascii_hexdigit())
                    && !path.with_file_name(format!("{}.deleted", t.id)).exists() {
                    let revision = format!("{:x}", Sha256::digest(&bytes));
                    if path.file_stem().and_then(|s| s.to_str()) != Some(t.id.as_str()) {
                        t.id = revision.clone();
                        t.title.push_str(" (conflict)");
                    }
                    t.received_by.clear();
                    if revisions.insert(t.id.clone(), revision).is_none() { items.push(t); }
                }
            }
        }
        if auto_save() {
            let mut seen = receipts(&root.join("ai"), &format!("agents:{id}"), revisions).unwrap_or_default();
            for item in &mut items { item.received_by = seen.remove(&item.id).unwrap_or_default(); }
        }
        for item in &mut items { item.running_on = activity.remove(&item.id).unwrap_or_default(); }
        items.sort_by(|a,b| b.updated_at.cmp(&a.updated_at));
        Ok(items)
    }).await
}

fn created_after(value: &serde_json::Value, since: u64) -> bool {
    value.as_u64().or_else(|| {
        value.as_str()?.parse::<jiff::Timestamp>().ok()?.as_millisecond().try_into().ok()
    }).is_some_and(|created| created >= since)
}

#[test]
fn chat_autosave_checks_creation_instead_of_last_activity() {
    let created = serde_json::json!("2026-01-01T00:00:00Z");
    assert!(created_after(&created, 1767225599000));
    assert!(!created_after(&created, 1767225601000));
    assert!(!created_after(&serde_json::Value::Null, 1));
}

#[test]
fn only_visible_text_is_portable() {
    let items = visible(
        &serde_json::json!({"entries":[{"kind":"user","text":"hello","context":"private"},{"kind":"thought","text":"private"},{"kind":"tool","text":"private"},{"kind":"message","text":"ok"}]}),
    );
    assert_eq!(items.len(), 2);
    assert!(!serde_json::to_string(&items).unwrap().contains("private"));
}
