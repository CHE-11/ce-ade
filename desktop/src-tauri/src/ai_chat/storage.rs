use super::*;
use crate::{app_storage, chat_mode};
use sha2::{Digest, Sha256};

// A local continuation shadows its synced original only for this App Config.
pub(crate) fn local_history(shared: &Path) -> Result<PathBuf, String> {
    // Keep the original hash key so offline drafts and continuations follow the rename.
    let managed = shared.ends_with(chat_mode::ROOT);
    let identity = if managed { shared.with_file_name(chat_mode::OLD_ROOT) } else { shared.to_owned() };
    let key = format!("{:x}", Sha256::digest(identity.to_string_lossy().as_bytes()));
    let parent = app_storage::local().join("chat-history").join(key);
    if parent.is_symlink() { return Err("Unexpected linked chat history".into()); }
    if managed { chat_mode::migrate(&parent)?; }
    let dir = parent.join(if managed { chat_mode::ROOT } else { chat_mode::WORKSPACES });
    for child in ["", "conversations", "deleted", "pending", "pending/last-written", "read"] {
        let path = dir.join(child);
        if path.is_symlink() { return Err("Unexpected linked chat directory".into()); }
        if !path.is_dir() { fs::create_dir_all(path).map_err(|e| e.to_string())?; }
    }
    Ok(dir)
}

pub(super) fn read_folder(shared: &Path, id: &str) -> Result<PathBuf, String> {
    check_id(id)?;
    let local = local_history(shared)?;
    if recovery::deleted(&local, id) || conversation_path(&local, id).try_exists().map_err(|e| e.to_string())? {
        return Ok(local);
    }
    Ok(shared.to_owned())
}

pub(super) fn write_folder(app: &AppHandle, shared: &Path, chat: &AiChatConversation) -> Result<PathBuf, String> {
    let since = app_storage::chat_sync_since(app)?;
    destination(shared, &local_history(shared)?, chat, since)
}

fn destination(shared: &Path, local: &Path, chat: &AiChatConversation, since: Option<u64>) -> Result<PathBuf, String> {
    check_id(&chat.id)?;
    let path = conversation_path(local, &chat.id);
    if path.try_exists().map_err(|e| e.to_string())? || recovery::deleted(local, &chat.id) {
        return Ok(local.to_owned());
    }
    if since.is_some_and(|start| chat.created_at >= start) {
        return Ok(shared.to_owned());
    }
    // Preserve the original revision as an ancestor for an optional later move.
    let original = conversation_path(shared, &chat.id);
    if original.try_exists().map_err(|e| e.to_string())? {
        let value = recovery::read(&original)?;
        recovery::commit(local, &chat.id, value)?;
    }
    Ok(local.to_owned())
}

pub(super) fn history_index(shared: &Path, syncing: bool) -> Result<Vec<AiChatSummary>, String> {
    let local = local_history(shared)?;
    recover_pending(&local)?;
    if syncing { recover_pending(shared)?; }
    let mut rows = read_index(&local)?;
    let mut remote = index_entries(shared, syncing)?;
    remote.retain(|row| !conversation_path(&local, &row.id).exists() && !recovery::deleted(&local, &row.id));
    for row in &mut remote {
        if row.unread && fs::read_to_string(read_marker(&local, &row.id)?).ok()
            .and_then(|s| s.trim().parse::<u64>().ok()) == Some(row.updated_at) {
            row.unread = false;
        }
    }
    rows.extend(remote);
    Ok(rows)
}

pub(crate) fn move_history(config: &Path) -> Result<(), String> {
    for shared in [chat_mode::initialize(config)?, chat_mode::workspace_history(config)?] {
        if !config.is_dir() || shared.is_symlink() || shared.join("conversations").is_symlink()
            || shared.join("deleted").is_symlink() || shared.join("pending").is_symlink()
            || shared.join("pending/last-written").is_symlink() {
            return Err("Unsafe or unavailable chat destination".into());
        }
        let local = local_history(&shared)?;
        recover_pending(&local)?;
        fs::create_dir_all(shared.join("conversations")).map_err(|e| e.to_string())?;
        for row in read_index(&local)? {
            move_chat(&local, &shared, &row.id)?;
        }
    }
    Ok(())
}

fn move_chat(local: &Path, shared: &Path, id: &str) -> Result<(), String> {
    let source = conversation_path(local, id);
    let target = conversation_path(shared, id);
    let data = recovery::read(&source)?;
    let mut moved_as_conflict = false;
    if recovery::deleted(shared, id) {
        preserve_local(shared, &data)?;
        moved_as_conflict = true;
    } else if target.try_exists().map_err(|e| e.to_string())? {
        let existing = recovery::read(&target)?;
        if !recovery::descends(&existing, &data) {
            if recovery::descends(&data, &existing) {
                write_json(&target, &data)?;
            } else {
                preserve_local(shared, &data)?;
                moved_as_conflict = true;
            }
        }
    } else {
        write_json(&target, &data)?;
    }
    if !moved_as_conflict && !recovery::descends(&recovery::read(&target)?, &data) {
        return Err("The synced chat changed. The local chat was kept.".into());
    }
    if recovery::read(&source)? == data {
        fs::remove_file(source).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(recovery::shadow(local, id));
    }
    Ok(())
}

fn preserve_local(shared: &Path, data: &Value) -> Result<(), String> {
    let id = recovery::preserve(shared, data.clone())?;
    let mut expected = data.clone();
    expected["id"] = Value::String(id.clone());
    expected["title"] = Value::String(format!("{} (conflict)", data["title"].as_str().unwrap_or("Chat")));
    if recovery::deleted(shared, &id) || recovery::read(&conversation_path(shared, &id))? != expected {
        return Err("Could not verify the conflict copy. The local chat was kept.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_autosave_preserves_local_continuations_until_moved() {
        let base = std::env::temp_dir().join(new_id());
        let shared = base.join("shared").join(chat_mode::ROOT);
        let local = base.join("local").join(chat_mode::ROOT);
        for dir in [&shared, &local] {
            fs::create_dir_all(dir.join("conversations")).unwrap();
        }
        let mut chat = new_conversation("test", "vercel", "test");
        chat.created_at = 100;
        assert_eq!(destination(&shared, &local, &chat, None).unwrap(), local);
        assert_eq!(destination(&shared, &local, &chat, Some(99)).unwrap(), shared);
        save_conversation(&shared, &chat).unwrap();
        let original = chat.title.clone();
        let dir = destination(&shared, &local, &chat, Some(101)).unwrap();
        assert_eq!(dir, local);
        chat.title = "Local continuation".into();
        save_conversation(&dir, &chat).unwrap();
        assert_eq!(load_conversation(&shared, &chat.id).unwrap().title, original);
        assert_eq!(destination(&shared, &local, &chat, Some(0)).unwrap(), local);
        move_chat(&local, &shared, &chat.id).unwrap();
        assert_eq!(load_conversation(&shared, &chat.id).unwrap().title, chat.title);
        assert!(!conversation_path(&local, &chat.id).exists());
        fs::remove_dir_all(base).unwrap();
    }
}
