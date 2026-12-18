use crate::{ai_chat, app_settings, fs_edit::atomic_write};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

pub fn local() -> PathBuf {
    app_settings::app_data_root().join("local")
}
pub fn plans() -> PathBuf {
    app_settings::app_data_root()
        .join("temp")
        .join(if cfg!(debug_assertions) {
            "plans-dev"
        } else {
            "plans"
        })
}
pub fn config(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(PathBuf::from(app_settings::settings_folder(app)?))
}

#[tauri::command]
pub async fn transcript_settings(
    app: AppHandle,
    auto: Option<bool>,
    move_history: Option<bool>,
    destination: Option<String>,
    context_chars: Option<u64>,
) -> Result<serde_json::Value, String> {
    crate::blocking(move || {
        let store = app.store("settings.json").map_err(|e| e.to_string())?;
        if let Some(enabled) = auto {
            let _guard = storage_lock()?;
            let root = config(&app)?;
            if destination.as_deref().map(Path::new) != Some(root.as_path()) {
                return Err("App Config changed. Reopen Settings.".into());
            }
            if ai_chat::has_active_turns() {
                return Err("Wait for AI Chat and Chat Mode replies to finish, then try again.".into());
            }
            let previous = store.get("autoTranscripts");
            let since = store.get("chatSyncSince");
            if enabled && move_history == Some(true) {
                ai_chat::move_history(&root)?;
                store.delete("chatSyncSince");
            } else if enabled {
                store.set("chatSyncSince", jiff::Timestamp::now().as_millisecond());
            }
            store.set("autoTranscripts", enabled);
            if let Err(error) = store.save() {
                for (key, old) in [("autoTranscripts", previous), ("chatSyncSince", since)] {
                    if let Some(value) = old { store.set(key, value); } else { store.delete(key); }
                }
                return Err(error.to_string());
            }
            use tauri::Emitter;
            let _ = app.emit("ai-chat-changed", ());
            let _ = app.emit("chat-mode-changed", ());
        }
        if let Some(value) = context_chars {
            if !(1..=9_007_199_254_740_991).contains(&value) {
                return Err("Enter a positive whole number of characters.".into());
            }
            store.set("transcriptContextChars", value);
            store.save().map_err(|e| e.to_string())?;
        }
        let limit = store.get("transcriptContextChars").and_then(|v| v.as_u64())
            .filter(|n| (1..=9_007_199_254_740_991).contains(n)).unwrap_or(16_000);
        Ok(serde_json::json!({"path":config(&app)?,"contextChars":limit,"autoTranscripts":store.get("autoTranscripts")==Some(serde_json::json!(true))}))
    }).await
}

// None means local only. Zero preserves the original opt-in for all history.
pub fn chat_sync_since(app: &AppHandle) -> Result<Option<u64>, String> {
    let store = app.store("settings.json").map_err(|e| e.to_string())?;
    if store.get("autoTranscripts") != Some(serde_json::json!(true)) {
        return Ok(None);
    }
    Ok(Some(store.get("chatSyncSince").and_then(|v| v.as_u64()).unwrap_or(0)))
}

fn validate(root: &Path) -> Result<(), String> {
    let path = root
        .canonicalize()
        .map_err(|e| format!("App Config unavailable. {e}"))?;
    let home = app_settings::app_data_root()
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !root.is_absolute()
        || !path.is_dir()
        || path.parent().is_none()
        || (overlaps(&path, &home)
            && path != home.join("config")
            && !(cfg!(not(windows)) && home == path))
    {
        return Err("Choose a folder outside runtime storage.".into());
    }
    for name in [
        "ai",
        "ai/conversations",
        "ai/agents",
        "ai/deleted",
        "plugins",
        "skills",
        "ce-ade.css",
        "ce-ade.json",
    ] {
        if root.join(name).is_symlink() {
            return Err(format!("Unexpected link in {name}"));
        }
    }
    Ok(())
}

fn layout(root: &Path) -> Result<(), String> {
    for name in [
        "ai/conversations",
        "ai/agents",
        "ai/deleted",
        "plugins",
        "skills",
    ] {
        fs::create_dir_all(root.join(name)).map_err(|e| e.to_string())?;
    }
    app_settings::ensure_theme_css_file(&root.to_string_lossy())
}

pub fn switch(previous: &str, next: &str, existing: bool) -> Result<(), String> {
    let src = Path::new(previous);
    let dst = Path::new(next);
    if src == dst {
        return Ok(());
    }
    if ai_chat::has_active_turns() {
        return Err("Finish or cancel AI Chat before switching App Config.".into());
    }
    validate(dst)?;
    if dst
        .metadata()
        .map_err(|e| e.to_string())?
        .permissions()
        .readonly()
    {
        return Err("App Config is read-only".into());
    }
    if let Ok(old) = src.canonicalize() {
        let new = dst.canonicalize().map_err(|e| e.to_string())?;
        if old == new {
            return Ok(());
        }
        if overlaps(&old, &new) {
            return Err("Choose separate App Config folders".into());
        }
    }
    if !existing {
        if !src.is_dir() {
            return Err("Reconnect the previous App Config before copying.".into());
        }
        for name in ["ce-ade.css", "skills", "plugins", "ai"] {
            let file = src.join(name);
            if file.try_exists().map_err(|e| e.to_string())? {
                copy_tree(&file, &dst.join(name))?;
            }
        }
    }
    layout(dst)?;
    if existing && !crate::local_config::versioned(&dst.join("ce-ade.json"))? {
        separate(dst)?;
    }
    Ok(())
}

fn separate(root: &Path) -> Result<(), String> {
    let path = root.join("ce-ade.json");
    copy_tree(
        &path,
        &local()
            .join("backups")
            .join(digest(&fs::read(&path).map_err(|e| e.to_string())?)),
    )?;
    app_settings::prepare_config(&path)
}

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn marker() -> PathBuf {
    local().join("unified-v1")
}

#[derive(Default, serde::Serialize)]
pub struct MigrationStatus {
    pub message: String,
    token: Option<String>,
    both: bool,
}

pub(crate) fn merge(
    src: &Path,
    dst: &Path,
    decision: &str,
    review: &str,
) -> Result<Option<MigrationStatus>, String> {
    if src == dst || !src.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    if src.is_symlink() || dst.is_symlink() {
        return Err("Cannot migrate linked storage".into());
    }
    if src.is_dir() {
        for item in fs::read_dir(src).map_err(|e| e.to_string())? {
            let entry = item.map_err(|e| e.to_string())?;
            if entry.file_name() == ".git"
                || entry.file_name() == "registry.lock"
                || entry.path().extension().is_some_and(|x| x == "tmp")
            {
                continue;
            }
            if let Some(conflict) = merge(
                &entry.path(),
                &dst.join(entry.file_name()),
                decision,
                review,
            )? {
                return Ok(Some(conflict));
            }
        }
        return Ok(None);
    }
    if !src.is_file() {
        return Err("Unexpected migration source".into());
    }
    let incoming = fs::read(src).map_err(|e| e.to_string())?;
    let chat = dst.parent().is_some_and(|p| p.ends_with("conversations"))
        && dst.extension().is_some_and(|e| e == "json");
    if dst.extension().is_some_and(|e| e == "json")
        && dst
            .parent()
            .and_then(Path::parent)
            .is_some_and(|p| p.ends_with("ai/agents"))
    {
        serde_json::from_slice::<crate::agent_transcripts::Transcript>(&incoming)
            .map_err(|_| format!("Incomplete transcript {}", src.display()))?;
    }
    if chat {
        serde_json::from_slice::<ai_chat::AiChatConversation>(&incoming)
            .map_err(|_| format!("Incomplete conversation {}", src.display()))?;
    }
    if !dst.try_exists().map_err(|e| e.to_string())? {
        copy_tree(src, dst)?;
        return Ok(None);
    }
    let current = fs::read(dst).map_err(|e| e.to_string())?;
    if incoming == current {
        return Ok(None);
    }
    let token =
        digest(format!("{src:?}{dst:?}{}{}", digest(&incoming), digest(&current)).as_bytes());
    let record = local().join("migration").join(&token);
    if record.is_file() {
        return Ok(None);
    }
    if token != review || !matches!(decision, "keep" | "incoming" | "both") {
        return Ok(Some(MigrationStatus {
            message: format!(
                "Migration conflict. Incoming {} differs from destination {}.",
                src.display(),
                dst.display()
            ),
            token: Some(token),
            both: chat,
        }));
    }
    if decision == "incoming" {
        copy_tree(dst, &local().join("backups").join(&token))?;
        atomic_write(dst, &incoming)?;
    } else if decision == "both" && chat {
        let mut value: serde_json::Value =
            serde_json::from_slice(&incoming).map_err(|e| e.to_string())?;
        let id = &token[..16];
        value["id"] = serde_json::json!(id);
        let path = dst.with_file_name(format!("{id}.json"));
        let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
        if path.is_symlink() || (path.exists() && fs::read(&path).ok().as_ref() != Some(&bytes)) {
            return Err("Conflict copy already exists".into());
        }
        if !path.exists() {
            atomic_write(&path, &bytes)?;
        }
    } else if decision != "keep" {
        return Err("Unsupported conflict choice".into());
    }
    fs::create_dir_all(record.parent().unwrap()).map_err(|e| e.to_string())?;
    atomic_write(&record, b"resolved")?;
    Ok(None)
}

pub fn migrate(app: &AppHandle, decision: &str, review: &str) -> Result<MigrationStatus, String> {
    let root = config(app)?;
    validate(&root)?;
    let done = marker();
    if done.is_file() {
        return Ok(MigrationStatus::default());
    }
    let store = app.store("settings.json").map_err(|e| e.to_string())?;
    let key = "conversationFolder";
    let selected = store.get(key).and_then(|v| v.as_str().map(PathBuf::from));
    let old = app_settings::legacy_folder();
    let home = app_settings::app_data_root();
    let mut imports = Vec::new();
    if old != home {
        for name in ["profiles", "read", "pending", "indexes", "backups"] {
            imports.push((old.join("local").join(name), local().join(name)));
        }
        for name in ["state", "state-dev", "temp", "project-identities.json"] {
            imports.push((old.join(name), home.join(name)));
        }
    }
    if root != old && root != home {
        for name in ["state", "state-dev"] {
            imports.push((
                root.join(name).join("workspace-state.json"),
                home.join(name).join("workspace-state.json"),
            ));
        }
        imports.push((root.join("temp"), home.join("temp")));
    }
    for (src, dst) in imports.drain(..) {
        if let Some(conflict) = merge(&src, &dst, decision, review)? {
            return Ok(conflict);
        }
    }
    let mut histories = Vec::new();
    if let Some(path) = selected {
        if !path.is_dir() {
            return Err(format!("Reconnect {} and retry migration.", path.display()));
        }
        histories.push(path);
    } else if old.join("history").is_dir() {
        histories.push(old.join("history"));
    } else {
        histories.push(home.join("history"));
    }
    for path in histories {
        if path.join("ai").is_symlink() {
            return Err("Unexpected linked chat folder".into());
        }
        for name in ["conversations", "deleted", "agents"] {
            imports.push((
                path.join("ai").join(name),
                root.join("ai").join(name),
            ));
        }
        if path != old {
            imports.push((path.join("agents"), root.join("ai/agents")));
        }
        imports.push((
            ai_chat::queue_dir(&path.join("ai")),
            ai_chat::queue_dir(&root.join("ai")),
        ));
    }

    for (state, dir) in [("state", "plans"), ("state-dev", "plans-dev")] {
        imports.push((home.join(state).join("plans"), home.join("temp").join(dir)));
    }
    imports.push((root.join("temp/plans"), plans()));
    for (src, dst) in imports {
        if src.is_dir() && dst.is_dir() && src.canonicalize().ok() == dst.canonicalize().ok() {
            continue;
        }
        if src != dst && overlaps(&src, &dst) {
            return Err("Nested migration folders are unsafe".into());
        }
        if let Some(conflict) = merge(&src, &dst, decision, review)? {
            return Ok(conflict);
        }
    }
    for source in [old.join("local/plugins"), local().join("plugins")] {
        if let Some(issue) =
            crate::plugins::migrate_packages(&source, &root.join("plugins"), decision, review)?
        {
            return Ok(issue);
        }
        if old == home {
            break;
        }
    }
    layout(&root)?;
    let path = root.join("ce-ade.json");
    if path.is_file() && !crate::local_config::versioned(&path)? {
        separate(&root)?;
    }
    fs::create_dir_all(done.parent().unwrap()).map_err(|e| e.to_string())?;
    atomic_write(&done, b"complete")?;
    if store.get(key).is_some() {
        store.delete(key);
        store.save().map_err(|e| e.to_string())?;
    }
    Ok(MigrationStatus::default())
}

#[tauri::command]
pub async fn migration_status(
    app: AppHandle,
    choice: Option<String>,
    token: Option<String>,
) -> Result<MigrationStatus, String> {
    crate::blocking(move || {
        app_settings::with_settings_lock(|| {
            migrate(
                &app,
                &choice.unwrap_or_default(),
                &token.unwrap_or_default(),
            )
        })
    })
    .await
}
fn overlaps(a: &Path, b: &Path) -> bool {
    let key = |p: &Path| {
        let s = p.to_string_lossy();
        if cfg!(windows) {
            PathBuf::from(s.to_lowercase())
        } else {
            p.to_owned()
        }
    };
    key(a).starts_with(key(b)) || key(b).starts_with(key(a))
}

#[test]
fn storage_overlap_uses_path_components() {
    assert!(overlaps(Path::new("config"), Path::new("config/chats")));
    assert!(overlaps(Path::new("config"), Path::new("config")));
    assert!(!overlaps(Path::new("config"), Path::new("config-other")));
}

pub fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_symlink() || dst.is_symlink() {
        return Err("Cannot migrate linked files".into());
    }
    if src.is_dir() {
        fs::create_dir_all(dst).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
            let file = entry.map_err(|e| e.to_string())?;
            if file.file_name() == ".git"
                || file.file_name() == "registry.lock"
                || file.path().extension().is_some_and(|e| e == "tmp")
            {
                continue;
            }
            copy_tree(&file.path(), &dst.join(file.file_name()))?;
        }
    } else if src.is_file() {
        let bytes = fs::read(src).map_err(|e| e.to_string())?;
        if !dst.try_exists().map_err(|e| e.to_string())? {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            crate::fs_edit::atomic_write(dst, &bytes)?;
        }
        if fs::read(dst).map_err(|e| e.to_string())? != bytes {
            return Err(format!("Resolve existing file {}", dst.display()));
        }
    }
    Ok(())
}

pub fn local_copy(src: &Path, dst: &Path) -> Result<PathBuf, String> {
    if !dst.try_exists().map_err(|e| e.to_string())?
        && src.try_exists().map_err(|e| e.to_string())?
    {
        let stage = dst.with_extension("migrating");
        copy_tree(src, &stage)?;
        fs::rename(stage, dst).map_err(|e| e.to_string())?;
    }
    Ok(dst.to_owned())
}

pub fn storage_lock() -> Result<fs::File, String> {
    let dir = local();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("storage.lock"))
        .map_err(|e| e.to_string())?;
    file.lock().map_err(|e| e.to_string())?;
    Ok(file)
}

#[test]
fn migration_preserves_originals_and_conflicts() {
    let dir = std::env::temp_dir().join(format!("ce-ade-copy-{}", uuid::Uuid::new_v4()));
    let src = dir.join("src");
    let dst = dir.join("dst");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("chat.json"), "one").unwrap();
    copy_tree(&src, &dst).unwrap();
    copy_tree(&src, &dst).unwrap();
    fs::write(dst.join("chat.json"), "two").unwrap();
    assert!(copy_tree(&src, &dst).is_err());
    assert_eq!(fs::read_to_string(src.join("chat.json")).unwrap(), "one");
    assert_eq!(fs::read_to_string(dst.join("chat.json")).unwrap(), "two");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn exclusive_lock_blocks_a_second_writer() {
    let guard = storage_lock().unwrap();
    let contender = fs::File::open(local().join("storage.lock")).unwrap();
    assert!(contender.try_lock().is_err());
    drop(guard);
}

#[test]
fn migration_decisions_match_exact_files_and_back_up_destination() {
    let dir = std::env::temp_dir().join(format!("unified-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let src = dir.join("a");
    let dst = dir.join("b");
    fs::write(&src, "new").unwrap();
    fs::write(&dst, "original").unwrap();
    let key = merge(&src, &dst, "", "").unwrap().unwrap().token.unwrap();
    fs::write(&dst, "changed").unwrap();
    let fresh = merge(&src, &dst, "incoming", &key)
        .unwrap()
        .unwrap()
        .token
        .unwrap();
    assert_ne!(key, fresh);
    assert_eq!(fs::read(&dst).unwrap(), b"changed");
    assert!(merge(&src, &dst, "incoming", &fresh).unwrap().is_none());
    assert_eq!(
        fs::read(local().join("backups").join(&fresh)).unwrap(),
        b"changed"
    );
    assert_eq!(fs::read(&src).unwrap(), fs::read(&dst).unwrap());
    assert!(merge(&src, &dst, "", "").unwrap().is_none());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn safe_config_switch_leaves_git_and_runtime_alone() {
    let home = app_settings::app_data_root();
    fs::create_dir_all(&home).unwrap();
    let dir = std::env::temp_dir().join(format!("config-{}", uuid::Uuid::new_v4()));
    let src = dir.join("a");
    let dst = dir.join("b");
    fs::create_dir_all(src.join("skills")).unwrap();
    fs::write(src.join("skills/test.md"), "fixture").unwrap();
    fs::create_dir_all(dst.join(".git")).unwrap();
    fs::write(dst.join(".git/config"), "unchanged").unwrap();
    for path in [
        home.join("state"),
        home.join("state-dev"),
        home.join("local"),
        home.join("temp"),
    ] {
        fs::create_dir_all(&path).unwrap();
        assert!(validate(&path).is_err());
    }
    let original = fs::metadata(&dst).unwrap().permissions();
    let mut restricted = original.clone();
    restricted.set_readonly(true);
    fs::set_permissions(&dst, restricted).unwrap();
    let denied = switch(src.to_str().unwrap(), dst.to_str().unwrap(), false);
    fs::set_permissions(&dst, original).unwrap();
    assert!(denied.unwrap_err().contains("read-only"));
    assert!(!dst.join("skills").exists());
    switch(src.to_str().unwrap(), dst.to_str().unwrap(), false).unwrap();
    assert_eq!(fs::read(dst.join(".git/config")).unwrap(), b"unchanged");
    assert_eq!(fs::read(dst.join("skills/test.md")).unwrap(), b"fixture");
    assert!(!dst.join("state").exists() && !dst.join("temp").exists());
    fs::remove_dir_all(dir).unwrap();
}
