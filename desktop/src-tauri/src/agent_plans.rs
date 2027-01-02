//! Project-local chat plans. Only our named, versioned Markdown documents are managed;
//! everything else in .ce-ade/plans belongs to the project.

use crate::{fs_edit::atomic_write, project_ade::project_key, skills::split_front_matter};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

mod source;

const SCHEMA: &str = "ce-ade-plan/v1";
const COMPLETED_MS: u64 = 14 * 24 * 60 * 60 * 1000;
// Serialize migrations, read/replace and archival across WebViews, off the UI thread.
static STORAGE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlan {
    pub turn_id: String,
    pub markdown: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_path: Option<String>,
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

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Active,
    Completed,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    schema: String,
    agent: String,
    session_id: String,
    turn_id: String,
    status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    linked_path: Option<String>,
    created_at: String,
    updated_at: String,
}

struct Document {
    path: PathBuf,
    header: Header,
    updated_ms: u64,
    markdown: String,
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

fn chat_prefix(agent: &str, session: &str) -> String {
    format!("ce-ade-{}-{}-", safe_slug(agent, 16), safe_slug(session, 24))
}

fn filename(agent: &str, session: &str, turn: &str) -> String {
    let hash = fnv1a_64(&format!("{agent}\0{session}\0{turn}"));
    format!("{}{hash:016x}.md", chat_prefix(agent, session))
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions and other reparse points need not report is_symlink().
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn folder(project: &Path, archive: bool, create: bool) -> Result<PathBuf, String> {
    if !project.is_absolute() || !project.is_dir() {
        return Err("Project folder is unavailable. Reconnect the project and retry.".into());
    }
    let mut path = project.to_owned();
    for part in [".ce-ade", "plans"].into_iter().chain(archive.then_some("archive")) {
        path.push(part);
        match path.symlink_metadata() {
            Ok(meta) if meta.is_dir() && !linked(&meta) => (),
            Ok(_) => return Err(format!("Not a regular plan directory: {}", path.display())),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if create {
                    fs::create_dir(&path).map_err(|e| e.to_string())?;
                }
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(path)
}

// Both the marker and the derived name must match. A copied example, unknown version,
// invalid date or renamed plan is never a cleanup candidate.
fn read_document(path: &Path, archived: bool) -> Option<Document> {
    let name = path.file_name()?.to_str()?;
    if !name.starts_with("ce-ade-") || !name.ends_with(".md") {
        return None;
    }
    let meta = path.symlink_metadata().ok()?;
    if linked(&meta) || !meta.is_file() {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let (yaml, body) = split_front_matter(&text);
    let header: Header = serde_yaml::from_str(yaml?).ok()?;
    let expected = filename(&header.agent, &header.session_id, &header.turn_id);
    if header.schema != SCHEMA || [&header.agent, &header.session_id, &header.turn_id]
        .iter().any(|id| id.is_empty() || id.contains('\0')) {
        return None;
    }
    if name != expected {
        let suffix = name.strip_prefix(expected.trim_end_matches(".md"))?.strip_prefix('-')?;
        if !archived || Uuid::parse_str(suffix.strip_suffix(".md")?).is_err() {
            return None;
        }
    }
    header.created_at.parse::<Timestamp>().ok()?;
    let updated_ms = header.updated_at.parse::<Timestamp>().ok()?.as_millisecond().try_into().ok()?;
    Some(Document { path: path.to_owned(), header, updated_ms, markdown: body.to_owned() })
}

fn documents(project: &Path, archived: bool) -> Result<Vec<Document>, String> {
    matching_documents(project, archived, "ce-ade-")
}

fn matching_documents(project: &Path, archived: bool, prefix: &str) -> Result<Vec<Document>, String> {
    let dir = folder(project, archived, false)?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut docs = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_name().to_string_lossy().starts_with(prefix) {
            continue;
        }
        if let Some(doc) = read_document(&entry.path(), archived) {
            docs.push(doc);
        }
    }
    Ok(docs)
}

fn archive_path(project: &Path, name: &str) -> Result<PathBuf, String> {
    let dir = folder(project, true, true)?;
    let target = dir.join(name);
    match target.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(target),
        Err(e) => Err(e.to_string()),
        Ok(_) => Ok(dir.join(format!("{}-{}.md", name.trim_end_matches(".md"), Uuid::new_v4()))),
    }
}

fn archive(project: &Path, doc: &Document) -> Result<(), String> {
    let name = doc.path.file_name().and_then(|s| s.to_str()).ok_or("Invalid plan filename")?;
    fs::rename(&doc.path, archive_path(project, name)?).map_err(|e| e.to_string())
}

fn archive_chat(project: &Path, agent: &str, session: &str, active_only: bool) -> Result<(), String> {
    for doc in matching_documents(project, false, &chat_prefix(agent, session))? {
        if doc.header.agent == agent && doc.header.session_id == session
            && (!active_only || doc.header.status == Status::Active) {
            archive(project, &doc)?;
        }
    }
    Ok(())
}

fn write_document(project: &Path, mut header: Header, markdown: &str, importing: bool) -> Result<(), String> {
    let name = filename(&header.agent, &header.session_id, &header.turn_id);
    let mut path = folder(project, false, true)?.join(&name);
    match path.symlink_metadata() {
        Ok(_) => {
            let old = read_document(&path, false).ok_or_else(|| format!("Refusing to overwrite {name}. Check its YAML or rename it."))?;
            if old.header.agent != header.agent || old.header.session_id != header.session_id || old.header.turn_id != header.turn_id {
                return Err("The destination plan belongs to another chat.".into());
            }
            if old.header.linked_path != header.linked_path && !importing {
                return Err("The plan link changed on disk. Reload before saving.".into());
            }
            if old.header.linked_path == header.linked_path && old.header.status == header.status && old.markdown == markdown {
                return Ok(());
            }
            if importing {
                // A project document wins over a different device's temporary copy.
                path = archive_path(project, &name)?;
            } else {
                header.created_at = old.header.created_at;
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if importing && header.status == Status::Active {
                let prefix = chat_prefix(&header.agent, &header.session_id);
                let drafts = matching_documents(project, false, &prefix)?;
                if drafts.iter().any(|doc| doc.header.agent == header.agent
                    && doc.header.session_id == header.session_id && doc.header.status == Status::Active) {
                    path = archive_path(project, &name)?;
                }
            }
        }
        Err(e) => return Err(e.to_string()),
    }
    let yaml = serde_yaml::to_string(&header).map_err(|e| e.to_string())?;
    atomic_write(&path, format!("---\n{yaml}---\n{markdown}").as_bytes())
}

fn save(project: &Path, record: &StoredPlanRecord, importing: bool) -> Result<(), String> {
    let date = Timestamp::from_millisecond(record.updated_at_ms.try_into().map_err(|_| "Invalid plan date")?)
        .map_err(|e| e.to_string())?.to_string();
    let plans = record.active.iter().map(|p| (p, Status::Active))
        .chain(record.completed.iter().map(|p| (p, Status::Completed)));
    for (plan, status) in plans {
        if [&record.agent, &record.session, &plan.turn_id].iter().any(|id| id.is_empty() || id.contains('\0')) {
            return Err("Invalid chat or plan ID.".into());
        }
        if status == Status::Completed && record.active.as_ref().is_some_and(|a| a.turn_id == plan.turn_id) {
            continue; // Older clients retained a completed copy while reopening a plan.
        }
        let header = Header {
            schema: SCHEMA.into(), agent: record.agent.clone(), session_id: record.session.clone(),
            turn_id: plan.turn_id.clone(), status, created_at: date.clone(), updated_at: date.clone(),
            linked_path: plan.linked_path.clone(),
        };
        // A link is a reference, not a second copy of a potentially sensitive file.
        let body = if let Some(path) = &plan.linked_path {
            if source::relative_path(project, path)? != *path { return Err("Expected a project-relative plan path.".into()); }
            ""
        } else { &plan.markdown };
        write_document(project, header, body, importing)?;
    }
    Ok(())
}

fn list(project: &str, now: u64) -> Result<Vec<StoredPlanRecord>, String> {
    let root = Path::new(project);
    let mut docs = documents(root, false)?;
    docs.sort_by_key(|doc| std::cmp::Reverse(doc.updated_ms));
    let mut chats = HashMap::new();
    let mut records = Vec::new();
    for doc in docs {
        if doc.header.status == Status::Completed && now.saturating_sub(doc.updated_ms) > COMPLETED_MS {
            // A locked archive must not hide a readable plan.
            match archive(root, &doc) {
                Ok(()) => continue,
                Err(e) => eprintln!("Could not archive completed plan: {e}"),
            }
        }
        let header = doc.header;
        let index = *chats.entry((header.agent.clone(), header.session_id.clone())).or_insert_with(|| {
            records.push(StoredPlanRecord {
                project: project.into(), project_key: crate::project_identity::owner(project),
                agent: header.agent, session: header.session_id, updated_at_ms: doc.updated_ms,
                ..Default::default()
            });
            records.len() - 1
        });
        // An unavailable source stays attached and can still be cleared. Dispatch rechecks the file.
        let markdown = match &header.linked_path {
            Some(path) => source::source(root, path, None).map(|s| s.markdown).unwrap_or_default(),
            None => doc.markdown,
        };
        let plan = StoredPlan { turn_id: header.turn_id, markdown, linked_path: header.linked_path };
        let record = &mut records[index];
        match header.status {
            Status::Active if record.active.is_none() => record.active = Some(plan),
            Status::Active => (), // Preserve an older conflicting draft on disk.
            Status::Completed => record.completed.push(plan),
        }
    }
    Ok(records)
}

// The old store used a hashed project ID or checkout path and one JSON file per chat.
// Retire the source only after every plan is durable. Never expire unvisited projects.
fn import_legacy(root: &Path, project: &Path, source: &str) -> Result<(), String> {
    let key = project_key(source);
    let dir = root.join(format!("{:016x}", fnv1a_64(&key)));
    if !dir.is_dir() || dir.is_symlink() || root.is_symlink() {
        return Ok(());
    }
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().is_none_or(|x| x != "json") || path.is_symlink() || !path.is_file() {
            continue;
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        let Ok(record) = serde_json::from_slice::<StoredPlanRecord>(&bytes) else { continue };
        if record.project_key != key || (record.active.is_none() && record.completed.is_empty()) {
            continue;
        }
        save(project, &record, true)?;
        fs::rename(&path, path.with_extension(format!("json.{}.migrated", Uuid::new_v4())))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn migrate(project: &str, sources: &[&str]) -> Result<(), String> {
    let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
    let root = crate::app_storage::legacy_plans();
    for source in sources {
        import_legacy(&root, Path::new(project), source)?;
    }
    Ok(())
}

fn migrate_current(project: &str) -> Result<(), String> {
    match crate::project_identity::registered_id(project) {
        Some(id) => migrate(project, &[&id, project]),
        None => migrate(project, &[project]),
    }
}

#[tauri::command]
pub async fn agent_plans_list(project: String) -> Result<Vec<StoredPlanRecord>, String> {
    crate::spawn_git(move || {
        migrate_current(&project)?;
        let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
        list(&project, Timestamp::now().as_millisecond() as u64)
    }).await?
}

#[tauri::command]
pub async fn agent_plan_source(project: String, path: String) -> Result<source::PlanSource, String> {
    crate::spawn_git(move || {
        let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
        source::source(Path::new(&project), &path, None)
    }).await?
}

#[tauri::command]
pub async fn agent_plan_save(
    project: String,
    agent: String,
    session: String,
    active: Option<StoredPlan>,
    completed: Vec<StoredPlan>,
    importing: bool,
    expected_body: Option<String>,
) -> Result<(), String> {
    crate::spawn_git(move || {
        let discard = active.is_none() && completed.is_empty();
        if discard || importing {
            migrate_current(&project)?;
        }
        let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
        let root = Path::new(&project);
        if let Some(expected) = expected_body {
            let plan = active.as_ref().or_else(|| completed.first()).ok_or("Missing linked plan.")?;
            source::update_link(root, &agent, &session, plan, &expected)?;
        }
        if discard && !importing {
            return archive_chat(root, &agent, &session, true);
        }
        save(root, &StoredPlanRecord {
            agent, session, active, completed, updated_at_ms: Timestamp::now().as_millisecond() as u64,
            ..Default::default()
        }, importing)
    }).await?
}

#[tauri::command]
pub async fn agent_plan_archive(project: String, agent: String, session: String) -> Result<(), String> {
    crate::spawn_git(move || {
        // A chat may be closed from the projects tree before its plans have loaded.
        migrate_current(&project)?;
        let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
        archive_chat(Path::new(&project), &agent, &session, false)
    }).await?
}

#[tauri::command]
pub async fn agent_plans_open_folder(project: String, archive: bool) -> Result<(), String> {
    crate::spawn_git(move || {
        let dir = folder(Path::new(&project), archive, true)?;
        crate::files::open_folder(&dir)
    }).await?
}

#[tauri::command]
pub async fn agent_plans_clear_archive(project: String) -> Result<usize, String> {
    crate::spawn_git(move || {
        let _guard = STORAGE.lock().unwrap_or_else(|e| e.into_inner());
        let docs = documents(Path::new(&project), true)?;
        if !docs.is_empty() {
            trash::delete_all(docs.iter().map(|doc| &doc.path)).map_err(|e| e.to_string())?;
        }
        Ok(docs.len())
    }).await?
}

#[cfg(test)]
mod tests;
