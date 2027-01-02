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
/// Import source only. New chat plans live in the checkout's .ce-ade/plans.
pub fn legacy_plans() -> PathBuf {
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

/// The App Config folder that holds `skills` and `plugins`.
const LIBRARY: &str = "skills-and-plugins";

/// Where `skills` or `plugins` lives. Older builds kept both directly in App Config. That folder stays
/// in use until `gather` has moved it, so a move that Windows refuses never hides the library.
pub(crate) fn library(root: &Path, name: &str) -> PathBuf {
    let current = root.join(LIBRARY).join(name);
    let earlier = root.join(name);
    if !current.exists() && earlier.is_dir() {
        earlier
    } else {
        current
    }
}

/// Moves `skills` and `plugins` from App Config itself into `skills-and-plugins`. This checks the folders
/// instead of a marker, because a synced computer on an older build can create the old ones again.
pub(crate) fn gather(root: &Path, decision: &str, review: &str) -> Result<Option<MigrationStatus>, String> {
    for name in ["skills", "plugins"] {
        let from = root.join(name);
        let to = root.join(LIBRARY).join(name);
        if from.is_dir() {
            fs::create_dir_all(root.join(LIBRARY)).map_err(|e| e.to_string())?;
            // This only succeeds on an empty folder, which must not turn a move into a merge.
            let _ = fs::remove_dir(&to);
            if !to.exists() {
                // A rename keeps Git history and dotfiles, which `merge` skips.
                fs::rename(&from, &to).map_err(|e| {
                    format!(
                        "Could not move {} to {}: {e}. Close anything using that folder, then retry migration.",
                        from.display(),
                        to.display()
                    )
                })?;
            }
        }
        // Another computer may have moved the synced folder, so this does not depend on the move above.
        if name == "plugins" && to.is_dir() {
            crate::local_config::follow(&from.join("registry.json"), &to.join("registry.json"))?;
        }
        if from.is_dir() && fs::remove_dir(&from).is_err() {
            let conflict = if name == "plugins" {
                crate::plugins::migrate_packages(&from, &to, decision, review)?
            } else {
                merge(&from, &to, decision, review)?
            };
            if conflict.is_some() {
                return Ok(conflict);
            }
            retire(&from)?;
        }
    }
    Ok(None)
}

/// Leaving a merged folder behind would bring deleted skills back on the next start.
fn retire(path: &Path) -> Result<(), String> {
    let removed = if cfg!(test) {
        fs::remove_dir_all(path).map_err(|e| e.to_string())
    } else {
        trash::delete(path).map_err(|e| e.to_string())
    };
    removed.map_err(|e| format!("Could not move {} to the Recycle Bin: {e}", path.display()))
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
            let _ = app.emit("agent-transcripts-changed", ());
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
        "ai/chats",
        "ai/agents",
        "plugins",
        "skills",
        LIBRARY,
        "skills-and-plugins/plugins",
        "skills-and-plugins/skills",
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
    for path in [
        root.join("ai/agents"),
        library(root, "plugins"),
        library(root, "skills"),
    ] {
        fs::create_dir_all(path).map_err(|e| e.to_string())?;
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
        if src.join("ai").is_symlink() { return Err("Unexpected linked chat folder".into()); }
    }
    // An unresolved conflict stays in place. The next load reports it.
    gather(dst, "", "")?;
    if !existing {
        for name in ["ce-ade.css", LIBRARY, "ai/chats", "ai/chat-mode-ai-chats", "ai/agents", "ai/receipts"] {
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
    if let Some(conflict) = gather(&root, decision, review)? {
        return Ok(conflict);
    }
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
        imports.push((path.join("ai/agents"), root.join("ai/agents")));
        if path != old {
            imports.push((path.join("agents"), root.join("ai/agents")));
        }
    }

    for (state, dir) in [("state", "plans"), ("state-dev", "plans-dev")] {
        imports.push((home.join(state).join("plans"), home.join("temp").join(dir)));
    }
    imports.push((root.join("temp/plans"), legacy_plans()));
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
            crate::plugins::migrate_packages(&source, &library(&root, "plugins"), decision, review)?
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
    fs::create_dir_all(src.join("skills-and-plugins/skills")).unwrap();
    fs::write(src.join("skills-and-plugins/skills/test.md"), "fixture").unwrap();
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
    assert!(!dst.join("skills-and-plugins").exists());
    switch(src.to_str().unwrap(), dst.to_str().unwrap(), false).unwrap();
    assert_eq!(fs::read(dst.join(".git/config")).unwrap(), b"unchanged");
    assert_eq!(
        fs::read(dst.join("skills-and-plugins/skills/test.md")).unwrap(),
        b"fixture"
    );
    assert!(dst.join("skills-and-plugins/plugins").is_dir());
    assert!(!dst.join("skills").exists() && !dst.join("plugins").exists());
    assert!(!dst.join("state").exists() && !dst.join("temp").exists());

    // Opening a config saved by an older build moves its folders too.
    let older = dir.join("older");
    fs::create_dir_all(older.join("skills")).unwrap();
    fs::write(older.join("skills/old.md"), "kept").unwrap();
    fs::write(older.join("ce-ade.json"), r#"{"storageVersion":1}"#).unwrap();
    switch(src.to_str().unwrap(), older.to_str().unwrap(), true).unwrap();
    assert_eq!(
        fs::read(older.join("skills-and-plugins/skills/old.md")).unwrap(),
        b"kept"
    );
    assert!(!older.join("skills").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn older_skill_and_plugin_folders_move_whole_and_only_once() {
    let dir = std::env::temp_dir().join(format!("gather-{}", uuid::Uuid::new_v4()));
    let skills = dir.join("skills-and-plugins/skills");
    let plugins = dir.join("skills-and-plugins/plugins");
    // A missing or offline folder is never created.
    assert!(gather(&dir, "", "").unwrap().is_none());
    assert!(!dir.exists());

    fs::create_dir_all(dir.join("skills/.git")).unwrap();
    fs::create_dir_all(dir.join("skills/tools/demo")).unwrap();
    fs::create_dir_all(dir.join("plugins")).unwrap();
    fs::write(dir.join("skills/.git/HEAD"), "ref: refs/heads/main").unwrap();
    fs::write(dir.join("skills/tools/demo/SKILL.md"), "demo").unwrap();
    fs::write(dir.join("skills/draft.tmp"), "draft").unwrap();
    assert_eq!(library(&dir, "skills"), dir.join("skills"));
    // An empty destination, such as one a sync client made first, does not block the move.
    fs::create_dir_all(&skills).unwrap();

    for _ in 0..2 {
        assert!(gather(&dir, "", "").unwrap().is_none());
        assert_eq!(library(&dir, "skills"), skills);
        assert_eq!(library(&dir, "plugins"), plugins);
        assert!(!dir.join("skills").exists() && !dir.join("plugins").exists());
        assert!(skills.join(".git/HEAD").is_file() && skills.join("draft.tmp").is_file());
        assert_eq!(fs::read(skills.join("tools/demo/SKILL.md")).unwrap(), b"demo");
        assert!(plugins.is_dir());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn folders_recreated_by_an_older_build_merge_without_overwriting() {
    let dir = std::env::temp_dir().join(format!("gather-{}", uuid::Uuid::new_v4()));
    let skills = dir.join("skills-and-plugins/skills");
    fs::create_dir_all(skills.join("a")).unwrap();
    fs::write(skills.join("a/SKILL.md"), "current").unwrap();
    // An older build starts an empty repository when its folder is missing.
    fs::create_dir_all(dir.join("skills/.git")).unwrap();
    assert!(gather(&dir, "", "").unwrap().is_none());
    assert!(!dir.join("skills").exists() && !skills.join(".git").exists());

    fs::create_dir_all(dir.join("skills/a")).unwrap();
    fs::create_dir_all(dir.join("skills/b")).unwrap();
    fs::write(dir.join("skills/a/SKILL.md"), "other computer").unwrap();
    fs::write(dir.join("skills/b/SKILL.md"), "new").unwrap();
    let token = gather(&dir, "", "").unwrap().unwrap().token.unwrap();
    // Until the user chooses, both versions stay and the current library is in use.
    assert_eq!(library(&dir, "skills"), skills);
    assert_eq!(fs::read(skills.join("a/SKILL.md")).unwrap(), b"current");
    assert_eq!(fs::read(dir.join("skills/a/SKILL.md")).unwrap(), b"other computer");

    assert!(gather(&dir, "incoming", &token).unwrap().is_none());
    assert!(!dir.join("skills").exists());
    assert_eq!(fs::read(skills.join("a/SKILL.md")).unwrap(), b"other computer");
    assert_eq!(fs::read(skills.join("b/SKILL.md")).unwrap(), b"new");
    assert_eq!(fs::read(local().join("backups").join(&token)).unwrap(), b"current");

    // A skill deleted after the merge stays deleted.
    fs::remove_dir_all(skills.join("b")).unwrap();
    assert!(gather(&dir, "", "").unwrap().is_none());
    assert!(!skills.join("b").exists());
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn a_blocked_move_keeps_the_old_folder_in_use() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = std::env::temp_dir().join(format!("gather-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(dir.join("skills/a")).unwrap();
    fs::write(dir.join("skills/a/SKILL.md"), "open").unwrap();
    let held = fs::File::options()
        .read(true)
        .share_mode(1)
        .open(dir.join("skills/a/SKILL.md"))
        .unwrap();
    assert!(gather(&dir, "", "").is_err());
    assert_eq!(library(&dir, "skills"), dir.join("skills"));
    layout(&dir).unwrap();
    assert!(!dir.join("skills-and-plugins/skills").exists());
    assert_eq!(fs::read(library(&dir, "skills").join("a/SKILL.md")).unwrap(), b"open");
    drop(held);
    assert!(gather(&dir, "", "").unwrap().is_none());
    assert_eq!(
        fs::read(dir.join("skills-and-plugins/skills/a/SKILL.md")).unwrap(),
        b"open"
    );
    assert!(!dir.join("skills").exists());
    fs::remove_dir_all(dir).unwrap();
}
