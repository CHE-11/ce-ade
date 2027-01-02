use super::*;
use crate::agent_cache::{self as cache, Page, index};
use crate::agent_cache::legacy_codex::{self, SearchSource};
use std::sync::mpsc::{SyncSender, sync_channel};

fn enabled() -> bool {
    CACHE_CHAT_PAGES.load(Ordering::Relaxed)
}

fn legacy_codex_path(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(if cfg!(debug_assertions) {
        "native-threads-dev.sqlite"
    } else {
        "native-threads.sqlite"
    }))
}

pub(crate) fn legacy_codex_page(
    app: &AppHandle,
    project: &str,
    name: &str,
    id: &str,
    cursor: Option<&Value>,
    limit: Option<u32>,
) -> Result<Option<Value>, String> {
    let path = legacy_codex_path(app)?;
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    selected_record_path(project, "codex", name, id)?;
    legacy_codex::history(&path, id, project, name, cursor, limit)
}

fn source_path(app: &AppHandle, agent: &str) -> Result<Option<PathBuf>, String> {
    (agent == "codex")
        .then(|| legacy_codex_path(app))
        .transpose()
}

fn search_key(
    source: &SearchSource,
    path: &Path,
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
) -> Option<Page> {
    let mut key = cache::page(path, project, agent, name, id, 40)?;
    key.revision = source.revision(project, name, id, key.revision)?;
    Some(key)
}

fn checked(
    source: &SearchSource,
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
) -> Option<(PathBuf, Page)> {
    if !enabled() {
        return None;
    }
    let path = selected_record_path(project, agent, name, id).ok()?;
    let key = search_key(source, &path, project, agent, name, id)?;
    Some((path, key))
}

fn parts(messages: &[Value], project: &str, index: usize) -> Vec<Value> {
    let mut rows = Vec::new();
    append_saved_message(&mut rows, &messages[index], project, index);
    rows
}

fn normalized(record: &Value, project: &str) -> Option<Vec<Value>> {
    let mut rows = Vec::new();
    for (i, message) in record["messages"].as_array()?.iter().enumerate() {
        append_saved_message(&mut rows, message, project, i);
    }
    expand_synced_history(record, &mut rows);
    Some(rows)
}

pub fn page(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
    cursor: Option<&Value>,
    known: Option<&str>,
) -> Result<Value, String> {
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    let path = selected_record_path(project, agent, name, id)?;
    let root = page_root(app);
    let revision = || cache::page(&path, project, agent, name, id, 40);
    let key = revision();
    // Names this exact first page, so a window that still shows it skips the copy.
    let shown = key.as_ref().filter(|_| cursor.is_none()).map(|key| format!("page:{id}:{}", key.revision));
    if known.is_some() && shown.as_deref() == known {
        return Ok(json!({ "unchanged": true }));
    }
    if enabled()
        && cursor.is_none()
        && let (Some(dir), Some(key)) = (&root, &key)
        && let Some(mut value) = cache::read(dir.clone(), key)
        && value.get("older").is_some()
        && revision().as_ref() == Some(key)
    {
        value["cacheHit"] = json!(true);
        value["revision"] = json!(shown);
        return Ok(value);
    }
    let record = read_display_record(&path)?;
    let Some(messages) = record["messages"].as_array() else {
        if cursor.is_some() {
            return Err("Older messages are no longer available.".into());
        }
        return session_history(project, agent, name, 40, Some(id), None);
    };
    let mut value = if name.starts_with("synced-") {
        let rows = normalized(&record, project).unwrap_or_default();
        cache::paging::window(rows.len(), cursor, |i| vec![rows[i].clone()])?
    } else {
        cache::paging::window(messages.len(), cursor, |i| parts(messages, project, i))?
    };
    if let Some(rows) = value["entries"].as_array_mut() {
        for row in rows {
            if let Some(pointer) = row.get_mut("deferred") {
                pointer["recordId"] = json!(id);
            }
        }
    }
    if enabled()
        && cursor.is_none()
        && root.is_some()
        && let Some(key) = key
        && revision().as_ref() == Some(&key)
    {
        cache::enqueue_in(root.unwrap(), key, &value);
    }
    if shown.is_some() {
        value["revision"] = json!(shown);
    }
    Ok(value)
}

pub fn detail(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
    cursor: &Value,
) -> Result<Value, String> {
    let stale = "Tool details have changed. Reopen this chat to refresh.";
    validate_token(agent, "agent")?;
    validate_token(name, "session name")?;
    if !crate::app_settings::agent_enabled(&crate::app_settings::app_settings(app)?.agents, agent) {
        return Err(stale.into());
    }
    let id = cursor["recordId"].as_str().ok_or(stale)?;
    let path = selected_record_path(project, agent, name, id)?;
    if agent == "codex"
        && let Some(value) = legacy_codex::detail(
            &legacy_codex_path(app)?,
            id,
            project,
            name,
            cursor,
        )?
    {
        return Ok(value);
    }
    let number = |key: &str| {
        cursor[key]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .ok_or(stale)
    };
    let index = number("message")?;
    let part = number("part")?;
    let record = read_display_record(&path)?;
    let entry = if name.starts_with("synced-") {
        if part != 0 {
            return Err(stale.into());
        }
        normalized(&record, project).and_then(|rows| rows.into_iter().nth(index))
    } else {
        let messages = record["messages"].as_array().ok_or(stale)?;
        if index >= messages.len() {
            return Err(stale.into());
        }
        parts(messages, project, index).into_iter().nth(part)
    }
    .ok_or(stale)?;
    if entry["kind"] != "tool" || entry["id"] != cursor["id"] || entry["status"] != "completed" {
        return Err(stale.into());
    }
    Ok(json!({"entries":[entry]}))
}

fn listed(
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
    configured: Option<&str>,
) -> Option<AgentSession> {
    if !enabled()
        || name == "ce-ade-git"
        || name.starts_with("ce-ade-swarm-")
        || name.starts_with("ce-ade-cheap-")
    {
        return None;
    }
    let path = session_file(agent, id).ok()?;
    let header = read_session_header(&path)?;
    if header.record_id != id
        || header.name != name
        || !matches_owner(&header, project, agent, configured)
    {
        return None;
    }
    let request_summary = read_session_summary(path.parent()?, id).or(header.request_summary);
    Some(AgentSession {
        orchestration: None,
        orchestrator_id: header.orchestrator_id,
        record_id: header.record_id,
        name: header.name,
        cwd: header.cwd,
        closed: header.closed || path.with_extension("ce-ade-closed").exists(),
        last_used_at: header
            .last_used_at
            .or(header.updated_at)
            .or_else(|| header.created_at.clone()),
        created_at: header.created_at,
        title: session_title(&path, header.title, request_summary.is_some()),
        request_summary,
        empty: header.empty,
    })
}

pub fn recent(
    app: &AppHandle,
    project: String,
    agent: String,
) -> Result<Vec<AgentSession>, String> {
    validate_token(&agent, "agent")?;
    if !enabled()
        || !crate::app_settings::agent_enabled(
            &crate::app_settings::app_settings(app)?.agents,
            &agent,
        )
    {
        return Ok(vec![]);
    }
    let Some(root) = page_root(app) else {
        return Ok(vec![]);
    };
    let cwd = record_project(&project, &agent)?;
    let configured = configured_agent_command(&agent);
    let provider = agent.clone();
    let ids =
        cache::query(root, move |db| index::recent(db, &project, &provider)).unwrap_or_default();
    let mut seen = HashSet::new();
    Ok(ids
        .into_iter()
        .filter_map(|(id, name)| listed(&cwd, &agent, &name, &id, configured.as_deref()))
        .filter(|s| seen.insert(s.name.clone()))
        .collect())
}

struct Batch {
    native_path: Option<PathBuf>,
    root: PathBuf,
    project: String,
    agent: String,
    sessions: Vec<AgentSession>,
    completed: Option<(String, String)>,
}

// Only copy metadata from the UI thread. Decode each source on the importer.
pub fn schedule(app: &AppHandle, root: PathBuf, project: &str, agent: &str, list: &[AgentSession]) {
    if !enabled() || list.is_empty() {
        return;
    }
    let Ok(native_path) = source_path(app, agent) else {
        return;
    };
    submit(Batch {
        native_path,
        root,
        project: project.into(),
        agent: agent.into(),
        sessions: list.iter().take(4096).cloned().collect(),
        completed: None,
    });
}

pub fn completed(
    app: &AppHandle,
    project: String,
    agent: String,
    name: String,
    result: &TurnResult,
) {
    if !enabled() || !matches!(result.status, TurnStatus::Done | TurnStatus::Cancelled) {
        return;
    }
    if let (Some(root), Some(id)) = (page_root(app), result.record_id.clone()) {
        let Ok(native_path) = source_path(app, &agent) else {
            return;
        };
        submit(Batch {
            native_path,
            root,
            project,
            agent,
            sessions: vec![],
            completed: Some((name, id)),
        });
    }
}

fn submit(batch: Batch) {
    static JOBS: OnceLock<SyncSender<Batch>> = OnceLock::new();
    let sender = JOBS.get_or_init(|| {
        let (tx, rx) = sync_channel::<Batch>(12);
        let _ = std::thread::Builder::new()
            .name("history-import".into())
            .spawn(move || {
                for batch in rx {
                    reconcile(batch);
                }
            });
        tx
    });
    let _ = sender.try_send(batch);
}

fn reconcile(batch: Batch) {
    let Batch {
        native_path,
        root,
        project,
        agent,
        mut sessions,
        completed,
    } = batch;
    if let Some((name, id)) = completed {
        let Ok(cwd) = record_project(&project, &agent) else {
            return;
        };
        let Some(s) = listed(
            &cwd,
            &agent,
            &name,
            &id,
            configured_agent_command(&agent).as_deref(),
        ) else {
            return;
        };
        sessions.push(s);
    }
    let Some(source) = SearchSource::open(native_path.as_deref()) else {
        return;
    };
    let mut changed = Vec::new();
    for chunk in sessions.chunks(64) {
        if !enabled() {
            return;
        }
        let mut headers = Vec::new();
        for s in chunk {
            let Ok(path) = session_file(&agent, &s.record_id) else {
                continue;
            };
            let Some(key) = search_key(&source, &path, &project, &agent, &s.name, &s.record_id)
            else {
                continue;
            };
            headers.push(index::Header {
                key,
                project: project.clone(),
                agent: agent.clone(),
                name: s.name.clone(),
                record: s.record_id.clone(),
                title: s.title.clone().unwrap_or_else(|| s.name.clone()),
                activity: s.last_used_at.clone().unwrap_or_default(),
                closed: s.closed,
            });
        }
        let Some(missing) = cache::query(root.clone(), move |db| {
            let ids = index::headers(db, &headers)?;
            Ok(ids
                .into_iter()
                .map(|i| headers[i].clone())
                .collect::<Vec<_>>())
        }) else {
            return;
        };
        changed.extend(missing);
    }
    let mut indexed = false;
    for h in changed {
        if !enabled() {
            return;
        }
        let Some((path, key)) = checked(&source, &project, &agent, &h.name, &h.record) else {
            continue;
        };
        if key != h.key {
            continue;
        }
        let rows = if key.revision.starts_with("native:") {
            source.messages(&h.record)
        } else {
            snapshot_rows(&path, &h)
        };
        let Some(rows) = rows else {
            continue;
        };
        let db_path = native_path.clone();
        indexed |= cache::query(root.clone(), move |db| {
            // Work can queue behind a search while the provider rewrites the source.
            if !enabled()
                || SearchSource::open(db_path.as_deref())
                    .and_then(|s| search_key(&s, &path, &h.project, &h.agent, &h.name, &h.record))
                    .as_ref()
                    != Some(&key)
            {
                return Ok(false);
            }
            index::replace(db, &key, &rows)?;
            Ok(true)
        })
        .unwrap_or(false);
        std::thread::sleep(Duration::from_millis(8));
    }
    if indexed && let Some(app) = emitter() {
        let _ = app.emit("agent-history-indexed", project);
    }
}

fn current_revision(path: &Path, h: &index::Header) -> bool {
    cache::page(path, &h.project, &h.agent, &h.name, &h.record, 40).as_ref() == Some(&h.key)
}

fn snapshot_rows(path: &Path, h: &index::Header) -> Option<Vec<Value>> {
    if path.metadata().ok()?.len() > 32 * 1024 * 1024 || !current_revision(path, h) {
        return None;
    }
    let record = read_display_record(path).ok()?;
    let rows = normalized(&record, &h.project)?;
    current_revision(path, h).then_some(rows)
}

#[test]
fn reconstructs_external_updates_and_rejects_partial_or_obsolete_records() {
    let path = Path::new("target").join(format!("history-{}.json", uuid::Uuid::new_v4()));
    let source = |text: &str| {
        json!({"messages":[
            {"User":{"id":"u1","content":[{"Text":"Question"}]}},
            {"Agent":{"content":[{"Text":text}]}}
        ]})
        .to_string()
    };
    let header = || index::Header {
        key: cache::page(&path, "fixture", "codex", "chat", "one", 40).unwrap(),
        project: "fixture".into(),
        agent: "codex".into(),
        name: "chat".into(),
        record: "one".into(),
        title: "Test".into(),
        closed: false,
        activity: "1".into(),
    };
    fs::write(&path, source("first")).unwrap();
    let original = header();
    let rows = snapshot_rows(&path, &original).unwrap();
    assert_eq!(rows[1]["text"], "first");
    fs::write(&path, r#"{"messages":["#).unwrap();
    assert!(!current_revision(&path, &original));
    assert!(snapshot_rows(&path, &header()).is_none());
    let updated = source("the second response");
    fs::write(&path, &updated).unwrap();
    assert!(snapshot_rows(&path, &original).is_none());
    let fresh = header();
    let rebuilt = snapshot_rows(&path, &fresh).unwrap();
    assert_eq!(rows[0], rebuilt[0]);
    assert_eq!(rebuilt[1]["text"], "the second response");
    assert_eq!(rebuilt, snapshot_rows(&path, &fresh).unwrap());
    assert_eq!(fs::read_to_string(&path).unwrap(), updated);
    fs::remove_file(path).unwrap();
}

pub fn search(
    app: &AppHandle,
    project: String,
    agent: String,
    text: String,
    offset: u32,
    oldest: bool,
) -> Result<Value, String> {
    validate_token(&agent, "agent")?;
    if !enabled()
        || !crate::app_settings::agent_enabled(
            &crate::app_settings::app_settings(app)?.agents,
            &agent,
        )
    {
        return Ok(json!({"hits":[],"more":false}));
    }
    let dir = page_root(app).ok_or("History cache is unavailable.")?;
    let (p, a) = (project.clone(), agent.clone());
    let hits = cache::query(dir, move |db| index::search(db, &p, &a, &text, offset, oldest))
        .ok_or("Message search is unavailable. Retry after indexing.")?;
    let more = hits.len() > 50;
    let source = SearchSource::open(source_path(app, &agent)?.as_deref())
        .ok_or("Cannot verify search results.")?;
    let mut visible = Vec::new();
    for (key, mut hit) in hits.into_iter().take(50) {
        let Some((_, current)) = checked(
            &source,
            &project,
            &agent,
            hit["name"].as_str().unwrap_or_default(),
            hit["recordId"].as_str().unwrap_or_default(),
        ) else {
            continue;
        };
        if key == current {
            hit["revision"] = Value::String(key.revision);
            visible.push(hit);
        }
    }
    Ok(json!({"hits":visible,"more":more}))
}

pub fn context(
    app: &AppHandle,
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
    seq: u32,
    revision: &str,
) -> Result<Vec<Value>, String> {
    let stale = "This search result has changed. Refresh chat history.";
    validate_token(agent, "agent")?;
    if !crate::app_settings::agent_enabled(&crate::app_settings::app_settings(app)?.agents, agent) {
        return Err(stale.into());
    }
    let source = SearchSource::open(source_path(app, agent)?.as_deref()).ok_or(stale)?;
    let (_, key) = checked(&source, project, agent, name, id).ok_or(stale)?;
    if key.revision != revision {
        return Err(stale.into());
    }
    let snapshot = key.clone();
    let rows = cache::query(page_root(app).ok_or(stale)?, move |db| {
        index::context(db, &snapshot, seq)
    })
    .ok_or(stale)?;
    if !rows.iter().any(|row| row["seq"] == seq)
        || checked(&source, project, agent, name, id).is_none_or(|(_, current)| current != key)
    {
        return Err(stale.into());
    }
    Ok(rows)
}
