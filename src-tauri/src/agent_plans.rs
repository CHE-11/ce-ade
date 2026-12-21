//! Persistent per-chat plan storage inside `local temporary storage` with automatic cleanup.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

const ACTIVE_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const COMPLETED_ONLY_TTL_MS: u64 = 14 * 24 * 60 * 60 * 1000;
const STALE_TMP_MS: u64 = 60 * 60 * 1000;
const MAX_PLAN_FILES: usize = 200;
const MAX_COMPLETED: usize = 10;
const CLEANUP_INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;

static LAST_CLEANUP_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlan {
    pub turn_id: String,
    pub markdown: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlanRecord {
    pub project: String,
    pub project_key: String,
    pub agent: String,
    pub session: String,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<StoredPlan>,
    #[serde(default)]
    pub completed: Vec<StoredPlan>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn modified_ms(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let elapsed = modified.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

fn fnv1a_64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn safe_slug(raw: &str, max_len: usize) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= max_len {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "chat".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn plans_dir(_app: &AppHandle) -> Result<PathBuf,String> {
    Ok(crate::app_storage::plans())
}

fn project_dir(root: &Path, project: &str) -> PathBuf {
    let proj_hash = fnv1a_64(&crate::project_ade::project_key(project));
    root.join(format!("{proj_hash:016x}"))
}

fn plan_file_path(root: &Path, project: &str, agent: &str, session: &str) -> PathBuf {
    let chat_hash = fnv1a_64(&format!("{}\0{}", agent.to_ascii_lowercase(), session));
    let file_name = format!(
        "{}__{}_{chat_hash:016x}.json",
        safe_slug(agent, 24),
        safe_slug(session, 40)
    );
    project_dir(root, project).join(file_name)
}

fn prune_empty_dir(dir: &Path) {
    if let Ok(mut entries) = fs::read_dir(dir) {
        if entries.next().is_none() {
            let _ = fs::remove_dir(dir);
        }
    }
}

pub fn list_in_dir(root: &Path, project: &str) -> Result<Vec<StoredPlanRecord>, String> {
    let folder = project_dir(root, project);
    if !folder.is_dir() {
        return Ok(Vec::new());
    }
    let expected_key = crate::project_ade::project_key(project);
    let mut records = Vec::new();
    let entries = fs::read_dir(&folder).map_err(|error| error.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(record) = serde_json::from_slice::<StoredPlanRecord>(&bytes) else {
            continue;
        };
        if record.project_key != expected_key {
            continue;
        }
        if record.active.is_none() && record.completed.is_empty() {
            continue;
        }
        records.push(record);
    }
    records.sort_by(|left, right| right.updated_at_ms.cmp(&left.updated_at_ms));
    Ok(records)
}

pub fn save_in_dir(
    root: &Path,
    project: &str,
    agent: &str,
    session: &str,
    active: Option<StoredPlan>,
    mut completed: Vec<StoredPlan>,
    timestamp_ms: u64,
) -> Result<(), String> {
    completed.truncate(MAX_COMPLETED);
    let path = plan_file_path(root, project, agent, session);
    if active.is_none() && completed.is_empty() {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        if let Some(parent) = path.parent() {
            prune_empty_dir(parent);
        }
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let record = StoredPlanRecord {
        project: project.to_string(),
        project_key: crate::project_ade::project_key(project),
        agent: agent.to_string(),
        session: session.to_string(),
        updated_at_ms: timestamp_ms,
        active,
        completed,
    };
    let bytes = serde_json::to_vec_pretty(&record).map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(&path, &bytes)
}

pub fn delete_in_dir(root: &Path, project: &str, agent: &str, session: &str) -> Result<(), String> {
    let path = plan_file_path(root, project, agent, session);
    if path.exists() {
        fs::remove_file(&path).map_err(|error| error.to_string())?;
    }
    if let Some(parent) = path.parent() {
        prune_empty_dir(parent);
    }
    Ok(())
}

pub fn cleanup_in_dir(root: &Path, current_ms: u64) {
    let Ok(project_entries) = fs::read_dir(root) else {
        return;
    };
    let mut survivors: Vec<(PathBuf, u64)> = Vec::new();
    for dir_entry in project_entries.flatten() {
        let dir_path = dir_entry.path();
        if !dir_path.is_dir() {
            let ext = dir_path.extension().and_then(|value| value.to_str());
            if ext == Some("tmp") {
                let age = modified_ms(&dir_path)
                    .map(|ts| current_ms.saturating_sub(ts))
                    .unwrap_or(u64::MAX);
                if age > STALE_TMP_MS {
                    let _ = fs::remove_file(&dir_path);
                }
            }
            continue;
        }
        let Ok(file_entries) = fs::read_dir(&dir_path) else {
            continue;
        };
        for file_entry in file_entries.flatten() {
            let path = file_entry.path();
            if path.is_dir() {
                continue;
            }
            let ext = path.extension().and_then(|value| value.to_str());
            if ext == Some("tmp") {
                let age = modified_ms(&path)
                    .map(|ts| current_ms.saturating_sub(ts))
                    .unwrap_or(u64::MAX);
                if age > STALE_TMP_MS {
                    let _ = fs::remove_file(&path);
                }
                continue;
            }
            if ext != Some("json") {
                continue;
            }
            let parsed = fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<StoredPlanRecord>(&bytes).ok());
            let Some(record) = parsed else {
                let age = modified_ms(&path)
                    .map(|ts| current_ms.saturating_sub(ts))
                    .unwrap_or(u64::MAX);
                if age > STALE_TMP_MS {
                    let _ = fs::remove_file(&path);
                }
                continue;
            };
            if record.active.is_none() && record.completed.is_empty() {
                let _ = fs::remove_file(&path);
                continue;
            }
            let effective_ts = if record.updated_at_ms > 0 {
                record.updated_at_ms
            } else {
                modified_ms(&path).unwrap_or(0)
            };
            let age = current_ms.saturating_sub(effective_ts);
            let ttl = if record.active.is_some() {
                ACTIVE_TTL_MS
            } else {
                COMPLETED_ONLY_TTL_MS
            };
            if age > ttl {
                let _ = fs::remove_file(&path);
                continue;
            }
            survivors.push((path, effective_ts));
        }
        prune_empty_dir(&dir_path);
    }

    if survivors.len() > MAX_PLAN_FILES {
        survivors.sort_by_key(|(_, ts)| *ts);
        let excess = survivors.len() - MAX_PLAN_FILES;
        for (path, _) in survivors.into_iter().take(excess) {
            let _ = fs::remove_file(&path);
            if let Some(parent) = path.parent() {
                prune_empty_dir(parent);
            }
        }
    }
}

pub fn cleanup(app: &AppHandle) {
    let Ok(root) = plans_dir(app) else {
        return;
    };
    let current = now_ms();
    LAST_CLEANUP_MS.store(current, Ordering::Relaxed);
    cleanup_in_dir(&root, current);
}

fn maybe_cleanup(app: &AppHandle) {
    let current = now_ms();
    let last = LAST_CLEANUP_MS.load(Ordering::Relaxed);
    if last != 0 && current.saturating_sub(last) < CLEANUP_INTERVAL_MS {
        return;
    }
    if LAST_CLEANUP_MS
        .compare_exchange(last, current, Ordering::Relaxed, Ordering::Relaxed)
        .is_ok()
    {
        let app = app.clone();
        std::thread::spawn(move || {
            if let Ok(root) = plans_dir(&app) {
                cleanup_in_dir(&root, current);
            }
        });
    }
}

pub fn migrate(root: &Path, previous: &str, id: &str) -> Result<(), String> {
    for record in list_in_dir(root, previous)? {
        let target = plan_file_path(root, id, &record.agent, &record.session);
        if target.exists() {
            let bytes = fs::read(&target).map_err(|e| e.to_string())?;
            let saved: StoredPlanRecord = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            if saved.agent != record.agent || saved.session != record.session || saved.project_key != id {
                return Err("The destination plan belongs to a different session.".into());
            }
            if saved.active != record.active || saved.completed != record.completed {
                // Leave the legacy file recoverable if a newer plan already exists.
                continue;
            }
        } else {
            save_in_dir(root, id, &record.agent, &record.session, record.active, record.completed, record.updated_at_ms)?;
        }
        delete_in_dir(root, previous, &record.agent, &record.session)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_plans_list(
    runtime: Option<crate::agents::runtime::RuntimeId>,
    app: AppHandle,
    project: String,
) -> Result<Vec<StoredPlanRecord>, String> {
    crate::agents::runtime::authorize_session(runtime)?;
    maybe_cleanup(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let root = plans_dir(&app)?;
        list_in_dir(&root, &crate::project_identity::owner(&project))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn agent_plan_save(
    runtime: Option<crate::agents::runtime::RuntimeId>,
    app: AppHandle,
    project: String,
    agent: String,
    session: String,
    active: Option<StoredPlan>,
    completed: Vec<StoredPlan>,
) -> Result<(), String> {
    crate::agents::runtime::authorize_session(runtime)?;
    maybe_cleanup(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let root = plans_dir(&app)?;
        save_in_dir(&root, &crate::project_identity::owner(&project), &agent, &session, active, completed, now_ms())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn agent_plan_delete(
    runtime: Option<crate::agents::runtime::RuntimeId>,
    app: AppHandle,
    project: String,
    agent: String,
    session: String,
) -> Result<(), String> {
    crate::agents::runtime::authorize_session(runtime)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = plans_dir(&app)?;
        delete_in_dir(&root, &crate::project_identity::owner(&project), &agent, &session)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-plans-test-{label}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn plan(id: &str, md: &str) -> StoredPlan {
        StoredPlan {
            turn_id: id.into(),
            markdown: md.into(),
        }
    }

    #[test]
    fn project_migration_is_repeatable() {
        let root = temp_root("identity");
        let id = "83b3eb22-3710-489c-a0c8-6d36b491f7c3";
        save_in_dir(&root, "old", "codex", "one", Some(plan("t1", "saved")), vec![], 7).unwrap();
        migrate(&root, "old", id).unwrap();
        migrate(&root, "old", id).unwrap();
        let records = list_in_dir(&root, id).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].active.as_ref().unwrap().markdown, "saved");
        assert!(list_in_dir(&root, "old").unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn saves_lists_and_deletes_plans_per_project_and_session() {
        let root = temp_root("roundtrip");
        let now = 1_000_000_000_000u64;
        save_in_dir(
            &root,
            "C:\\Repo\\One",
            "codex",
            "main",
            Some(plan("t1", "# Plan: One\n- [ ] Step 1")),
            vec![],
            now,
        )
        .unwrap();
        save_in_dir(
            &root,
            "C:\\Repo\\One",
            "claude",
            "chat-2",
            None,
            vec![plan("t2", "# Plan: Two\n- [x] Done")],
            now + 10,
        )
        .unwrap();
        save_in_dir(
            &root,
            "C:\\Repo\\Two",
            "codex",
            "main",
            Some(plan("t3", "# Plan: Other project")),
            vec![],
            now + 20,
        )
        .unwrap();

        let one = list_in_dir(&root, "C:\\Repo\\One").unwrap();
        assert_eq!(one.len(), 2);
        assert_eq!(one[0].session, "chat-2");
        assert_eq!(one[1].session, "main");
        assert_eq!(
            one[1].active.as_ref().map(|item| item.markdown.as_str()),
            Some("# Plan: One\n- [ ] Step 1")
        );

        let two = list_in_dir(&root, "C:\\Repo\\Two").unwrap();
        assert_eq!(two.len(), 1);
        assert_eq!(two[0].active.as_ref().unwrap().turn_id, "t3");

        delete_in_dir(&root, "C:\\Repo\\One", "codex", "main").unwrap();
        assert_eq!(list_in_dir(&root, "C:\\Repo\\One").unwrap().len(), 1);

        // Saving empty active + empty completed deletes the file and cleans empty project dirs.
        save_in_dir(&root, "C:\\Repo\\One", "claude", "chat-2", None, vec![], now + 30).unwrap();
        assert!(list_in_dir(&root, "C:\\Repo\\One").unwrap().is_empty());
        assert!(!project_dir(&root, "C:\\Repo\\One").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cleanup_removes_expired_and_excess_plans_while_keeping_fresh_ones() {
        let root = temp_root("cleanup");
        let now = 2_000_000_000_000u64;

        // Fresh active plan (1 day old) -> kept.
        save_in_dir(
            &root,
            "/repo/fresh",
            "codex",
            "main",
            Some(plan("t1", "# Plan: Fresh")),
            vec![],
            now - (24 * 60 * 60 * 1000),
        )
        .unwrap();

        // Active plan older than 30 days -> removed.
        save_in_dir(
            &root,
            "/repo/expired-active",
            "codex",
            "main",
            Some(plan("t2", "# Plan: Stale active")),
            vec![],
            now - ACTIVE_TTL_MS - 1000,
        )
        .unwrap();

        // Completed-only plan older than 14 days -> removed.
        save_in_dir(
            &root,
            "/repo/expired-completed",
            "codex",
            "main",
            None,
            vec![plan("t3", "# Plan: Old completed")],
            now - COMPLETED_ONLY_TTL_MS - 1000,
        )
        .unwrap();

        // Completed-only plan 10 days old -> kept.
        save_in_dir(
            &root,
            "/repo/fresh-completed",
            "codex",
            "main",
            None,
            vec![plan("t4", "# Plan: Recent completed")],
            now - (10 * 24 * 60 * 60 * 1000),
        )
        .unwrap();

        // Empty stray directory -> removed.
        let empty_dir = root.join("0000000000000000");
        fs::create_dir_all(&empty_dir).unwrap();

        cleanup_in_dir(&root, now);

        assert_eq!(list_in_dir(&root, "/repo/fresh").unwrap().len(), 1);
        assert_eq!(list_in_dir(&root, "/repo/fresh-completed").unwrap().len(), 1);
        assert!(list_in_dir(&root, "/repo/expired-active").unwrap().is_empty());
        assert!(list_in_dir(&root, "/repo/expired-completed").unwrap().is_empty());
        assert!(!empty_dir.exists());

        // Count cap test (> MAX_PLAN_FILES).
        for idx in 0..(MAX_PLAN_FILES + 5) {
            save_in_dir(
                &root,
                "/repo/bulk",
                "codex",
                &format!("chat-{idx}"),
                Some(plan(&format!("t-{idx}"), "# Plan")),
                vec![],
                now - ((MAX_PLAN_FILES + 10 - idx) as u64) * 1000,
            )
            .unwrap();
        }
        cleanup_in_dir(&root, now);
        // Total surviving files across all projects must be <= MAX_PLAN_FILES.
        let total: usize = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .map(|entry| fs::read_dir(entry.path()).unwrap().flatten().count())
            .sum();
        assert_eq!(total, MAX_PLAN_FILES);

        let _ = fs::remove_dir_all(&root);
    }
}
