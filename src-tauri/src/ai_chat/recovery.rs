use super::*;
use sha2::{Digest, Sha256};

fn fingerprint(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn marker(folder: &Path, id: &str) -> PathBuf {
    folder.join("deleted").join(format!("{id}.json"))
}

pub(super) fn deleted(folder: &Path, id: &str) -> bool {
    marker(folder, id).is_file()
}

pub(super) fn shadow(folder: &Path, id: &str) -> PathBuf {
    queue_dir(folder)
        .join("last-written")
        .join(format!("{id}.json"))
}

pub(super) fn remove(folder: &Path, id: &str) -> Result<(), String> {
    check_id(id)?;
    let path = conversation_path(folder, id);
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let data = read(&path)?;
    let deleted = folder.join("deleted");
    if deleted.is_symlink() {
        return Err("Cannot use a linked deletion folder".into());
    }
    fs::create_dir_all(&deleted).map_err(|e| e.to_string())?;
    write_json(
        &marker(folder, id),
        &serde_json::json!({
            "hash":fingerprint(&data),"ancestors":data["ancestors"],"updatedAt":data["updatedAt"]
        }),
    )?;
    reconcile(folder, id)
}

// Modification times cannot order edits made by machines with different clocks.
fn known_deleted(stamp: &Value, entry: &Value) -> Result<bool, String> {
    let hash = stamp["hash"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Incomplete deletion marker")?;
    let revision = fingerprint(entry);
    Ok(hash == revision
        || stamp["ancestors"]
            .as_array()
            .is_some_and(|list| list.iter().any(|s| s == &revision)))
}

pub(super) fn read(path: &Path) -> Result<Value, String> {
    if path.is_symlink() {
        return Err("Unexpected linked conversation".into());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|_| "Conversation data is incomplete".into())
}

// A new ID derived from the content makes recovery repeatable across machines.
pub(super) fn preserve(folder: &Path, mut value: Value) -> Result<String, String> {
    let id = fingerprint(&value)[..16].to_owned();
    let target = conversation_path(folder, &id);
    if !target.exists() && !deleted(folder, &id) {
        value
            .as_object_mut()
            .ok_or("Invalid conflict data")?
            .remove("unread");
        value["id"] = Value::String(id.clone());
        value["title"] = Value::String(format!(
            "{} (conflict)",
            value["title"].as_str().unwrap_or("Chat")
        ));
        write_json(&target, &value)?;
    }
    Ok(id)
}

pub(super) fn descends(value: &Value, other: &Value) -> bool {
    value == other
        || value["ancestors"]
            .as_array()
            .is_some_and(|items| items.iter().any(|h| h == &fingerprint(other)))
}

pub(super) fn reconcile(folder: &Path, id: &str) -> Result<(), String> {
    let file = conversation_path(folder, id);
    let local = shadow(folder, id);
    if !deleted(folder, id) && !local.is_file() {
        return Ok(());
    }
    let incoming = read(&file)?;
    let previous = if local.exists() {
        Some(read(&local)?)
    } else {
        None
    };
    if deleted(folder, id) {
        let stamp = read(&marker(folder, id))?;
        for entry in std::iter::once(&incoming).chain(previous.as_ref()) {
            if !known_deleted(&stamp, entry)? {
                preserve(folder, entry.clone())?;
            }
        }
        if read(&file)? == incoming {
            fs::remove_file(&file).map_err(|e| e.to_string())?;
        }
        let _ = fs::remove_file(local);
    } else if let Some(previous) = previous
        && incoming != previous
    {
        if !descends(&incoming, &previous) {
            preserve(folder, previous)?;
        }
        let _ = fs::remove_file(local);
    }
    Ok(())
}

pub(super) fn commit(folder: &Path, id: &str, mut value: Value) -> Result<(), String> {
    let path = conversation_path(folder, id);
    if deleted(folder, id) {
        return Err("This chat was deleted on another device".into());
    }
    if path.is_file() {
        reconcile(folder, id)?;
        let previous = read(&path)?;
        let mut ancestors = previous["ancestors"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        ancestors.push(Value::String(fingerprint(&previous)));
        if ancestors.len() > 128 {
            ancestors.drain(..ancestors.len() - 128);
        }
        value["ancestors"] = Value::Array(ancestors);
    }
    let local = shadow(folder, id);
    fs::create_dir_all(local.parent().unwrap()).map_err(|e| e.to_string())?;
    write_json(&path, &value)?;
    write_json(&local, &value)
}

pub(super) fn import_conflict(folder: &Path, path: &Path) -> Result<(), String> {
    let data = read(path)?;
    let chat: AiChatConversation =
        serde_json::from_value(data.clone()).map_err(|e| e.to_string())?;
    check_id(&chat.id)?;
    if deleted(folder, &chat.id) && known_deleted(&read(&marker(folder, &chat.id))?, &data)? {
        return Ok(());
    }
    if read(&conversation_path(folder, &chat.id)).ok().as_ref() != Some(&data) {
        preserve(folder, data)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Maintenance {
    legacy: Vec<String>,
    expired: usize,
    review: String,
}

#[tauri::command]
pub async fn chat_maintenance(
    app: AppHandle,
    days: u32,
    review: Option<String>,
    legacy: Option<String>,
    project_id: Option<String>,
) -> Result<Maintenance, String> {
    crate::blocking(move || {
        let projects = app_settings::app_settings(&app)?.projects;
        let _lock = crate::app_storage::storage_lock()?;
        let folder = chat_folder(&app)?;
        recover_pending(&folder)?;
        let mut expired = Vec::new();
        let mut paths = std::collections::BTreeSet::new();
        let mut changes = Vec::new();
        if review.is_some() && has_active_turns() {
            return Err("Finish active chats before cleanup".into());
        }
        let cutoff = now_ms().saturating_sub(u64::from(days) * 86_400_000);
        for item in read_index(&folder)? {
            if !item.project.is_empty()
                && !item.project.starts_with("project:")
                && !item.project.starts_with("standalone:")
            {
                if let Some(id) = crate::project_identity::registered_id(&item.project) {
                    changes.push((item.id.clone(), id));
                } else if legacy.as_deref() == Some(item.project.as_str()) {
                    let id = project_id.as_ref().ok_or("Choose a project")?;
                    if !projects.iter().any(|p| {
                        p.id == *id
                            && p.local_path
                            && crate::project_identity::registered_id(&p.path).as_ref() == Some(id)
                    }) {
                        return Err("Select a linked local project".into());
                    }
                    changes.push((item.id.clone(), id.clone()));
                } else {
                    paths.insert(item.project.clone());
                }
            }
            if days > 0 && item.updated_at > 0 && item.updated_at < cutoff {
                let hash = fingerprint(&read(&conversation_path(&folder, &item.id))?);
                expired.push((item.id, hash));
            }
        }
        expired.sort();
        let token = fingerprint(&serde_json::json!([folder, days, expired]));
        if let Some(review) = review {
            if days == 0 || review != token {
                return Err("History changed. Preview again.".into());
            }
            for (id, stamp) in &expired {
                if fingerprint(&read(&conversation_path(&folder, id))?) != *stamp {
                    return Err("Chat changed. Preview again.".into());
                }
                remove(&folder, id)?;
            }
        } else if legacy.is_some() {
            for (id, key) in changes {
                let mut chat = load_conversation(&folder, &id)?;
                if legacy.as_ref() != Some(&chat.project) {
                    continue;
                }
                chat.project = format!("project:{key}");
                save_conversation(&folder, &chat)?;
            }
        }
        Ok(Maintenance {
            legacy: paths.into_iter().collect(),
            expired: expired.len(),
            review: token,
        })
    })
    .await
}

#[test]
fn concurrent_updates_and_deletion_are_idempotent() {
    let folder = std::env::temp_dir().join(format!("chat-sync-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(folder.join("conversations")).unwrap();
    let mut chat = new_conversation("project:one", "provider", "model");
    save_conversation(&folder, &chat).unwrap();
    let file = conversation_path(&folder, &chat.id);
    let mut incoming = read(&file).unwrap();
    chat.title = "Local".into();
    save_conversation(&folder, &chat).unwrap();
    incoming["title"] = Value::String("Remote".into());
    write_json(&file, &incoming).unwrap();
    reconcile(&folder, &chat.id).unwrap();
    reconcile(&folder, &chat.id).unwrap();
    assert_eq!(read_index(&folder).unwrap().len(), 2);
    remove(&folder, &chat.id).unwrap();
    write_json(&file, &incoming).unwrap();
    assert_eq!(read_index(&folder).unwrap().len(), 1);
    assert!(!file.exists());
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn deletion_retains_divergent_edits_regardless_of_clock() {
    let folder = std::env::temp_dir().join(format!("chat-clock-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(folder.join("conversations")).unwrap();
    let mut chat = new_conversation("project:one", "provider", "model");
    save_conversation(&folder, &chat).unwrap();
    let path = conversation_path(&folder, &chat.id);
    let mut stale = read(&path).unwrap();
    chat.title = "Later".into();
    save_conversation(&folder, &chat).unwrap();
    remove(&folder, &chat.id).unwrap();
    write_json(&path, &stale).unwrap();
    reconcile(&folder, &chat.id).unwrap();
    assert!(read_index(&folder).unwrap().is_empty());
    stale["updatedAt"] = serde_json::json!(1);
    stale["title"] = serde_json::json!("Independent");
    for _ in 0..2 {
        write_json(&path, &stale).unwrap();
        reconcile(&folder, &chat.id).unwrap();
    }
    let items = read_index(&folder).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].title, "Independent (conflict)");
    assert!(known_deleted(&Value::Null, &stale).is_err());
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn offline_queue_recovers_once_and_does_not_overwrite_a_partial_sync() {
    let folder = std::env::temp_dir().join(format!("chat-queue-{}", uuid::Uuid::new_v4()));
    let mut chat = new_conversation("project:one", "provider", "model");
    chat.messages.push(AiChatMessage {
        id: new_id(),
        role: "assistant".into(),
        text: "preserved".into(),
        created_at: now_ms(),
        attachments: vec![],
    });
    assert!(save_reply(&folder, &chat).is_err());
    fs::create_dir_all(folder.join("conversations")).unwrap();
    let file = conversation_path(&folder, &chat.id);
    fs::write(&file, "{").unwrap();
    recover_pending(&folder).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), "{");
    fs::remove_file(file).unwrap();
    recover_pending(&folder).unwrap();
    recover_pending(&folder).unwrap();
    assert_eq!(read_index(&folder).unwrap().len(), 1);
    assert_eq!(
        load_conversation(&folder, &chat.id).unwrap().messages[0].text,
        "preserved"
    );
    fs::remove_dir_all(folder).unwrap();
}
