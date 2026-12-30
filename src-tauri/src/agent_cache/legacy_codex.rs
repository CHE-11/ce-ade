//! Read-only support for saved Codex transcripts from the retired desktop adapter.
use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;

// Reuse one read-only connection for a whole indexing batch. A native record
// is append-only, so its latest committed sequence and turn identify the snapshot.
pub(crate) struct SearchSource(Option<Connection>);

impl SearchSource {
    pub(crate) fn open(path: Option<&Path>) -> Option<Self> {
        let Some(path) = path else {
            return Some(Self(None));
        };
        if !path.try_exists().ok()? {
            return Some(Self(None));
        }
        let db =
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        db.busy_timeout(std::time::Duration::from_millis(100))
            .ok()?;
        Some(Self(Some(db)))
    }

    pub(crate) fn revision(
        &self,
        project: &str,
        name: &str,
        record: &str,
        base: String,
    ) -> Option<String> {
        let Some(db) = &self.0 else { return Some(base) };
        let row=db.prepare_cached("SELECT h.owner,t.seq,t.turn FROM codex_threads h
            LEFT JOIN codex_text t ON t.record=h.record WHERE h.record=? ORDER BY t.seq DESC LIMIT 1").ok()?
            .query_row([record],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<i64>>(1)?,r.get::<_,Option<String>>(2)?))).optional().ok()?;
        let Some((owner, seq, turn)) = row else {
            return Some(base);
        };
        let owner: serde_json::Value = serde_json::from_str(&owner).ok()?;
        if owner[0] != project || owner[1] != "codex" || owner[2] != name {
            return None;
        }
        Some(format!("native:{}", serde_json::json!([base, seq, turn])))
    }

    pub(crate) fn messages(&self, record: &str) -> Option<Vec<serde_json::Value>> {
        let db = self.0.as_ref()?;
        let mixed = db.table_exists(None, "codex_parts").ok()?;
        // Extract just text from mixed turns. Command lines, output and
        // reasoning must never enter the search projection or its previews.
        let mut stmt = db
            .prepare_cached(if mixed {
                "SELECT t.question,t.answer,
             (SELECT json_group_array(json_extract(j.value,'$.text')) FROM json_each(p.parts) j
              WHERE json_extract(j.value,'$.kind')='message' AND json_type(j.value,'$.text')='text')
             FROM codex_text t LEFT JOIN codex_parts p USING(turn) WHERE t.record=? ORDER BY t.seq"
            } else {
                "SELECT question,answer,'[]' FROM codex_text WHERE record=? ORDER BY seq"
            })
            .ok()?;
        let mut rows = stmt.query([record]).ok()?;
        let mut entries = Vec::new();
        let mut bytes = 0usize;
        while let Some(row) = rows.next().ok()? {
            let parts: Vec<String> = serde_json::from_str(&row.get::<_, String>(2).ok()?).ok()?;
            for (kind, text) in [
                ("user", row.get::<_, String>(0).ok()?),
                ("message", row.get::<_, String>(1).ok()?),
            ]
            .into_iter()
            .chain(parts.into_iter().map(|s| ("message", s)))
            {
                if text.is_empty() {
                    continue;
                }
                bytes = bytes.checked_add(text.len())?;
                if bytes > 32 * 1024 * 1024 || entries.len() >= 100_000 {
                    return None;
                }
                entries.push(serde_json::json!({"kind":kind,"text":text}));
            }
        }
        Some(entries)
    }
}

pub(crate) fn history(
    path: &Path,
    record: &str,
    project: &str,
    name: &str,
    cursor: Option<&serde_json::Value>,
    limit: Option<u32>,
) -> Result<Option<serde_json::Value>, String> {
    read(path, record, project, name, cursor, limit, None)
}

pub(crate) fn detail(
    path: &Path,
    record: &str,
    project: &str,
    name: &str,
    pointer: &serde_json::Value,
) -> Result<Option<serde_json::Value>, String> {
    read(path, record, project, name, None, None, Some(pointer))
}

fn read(
    path: &Path,
    record: &str,
    project: &str,
    name: &str,
    cursor: Option<&serde_json::Value>,
    limit: Option<u32>,
    detail: Option<&serde_json::Value>,
) -> Result<Option<serde_json::Value>, String> {
    use serde_json::json;
    let err = "Cannot verify native history.";
    if !path.try_exists().map_err(|_| err)? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| err)?;
    db.busy_timeout(std::time::Duration::from_millis(100))
        .map_err(|_| err)?;
    let tx = db.unchecked_transaction().map_err(|_| err)?;
    let Some(owner) = tx
        .query_row(
            "SELECT owner FROM codex_threads WHERE record=?",
            [record],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|_| err)?
    else {
        return Ok(None);
    };
    let owner: serde_json::Value = serde_json::from_str(&owner).map_err(|_| err)?;
    if owner[0] != project || owner[1] != "codex" || owner[2] != name {
        return Err(err.into());
    }
    let count: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(seq),-1)+1 FROM codex_text WHERE record=?",
            [record],
            |r| r.get(0),
        )
        .map_err(|_| err)?;
    let count = usize::try_from(count).map_err(|_| err)?;
    // Older databases contain only text.
    let has_parts: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_parts')",
            [],
            |r| r.get(0),
        )
        .map_err(|_| err)?;
    let mut stmt = tx
        .prepare(if has_parts {"SELECT turn,question,answer,parts FROM codex_text LEFT JOIN codex_parts USING(turn) WHERE record=? AND seq=?"}
            else {"SELECT turn,question,answer,NULL FROM codex_text WHERE record=? AND seq=?"})
        .map_err(|_| err)?;
    let mut failed = false;
    let mut rows = |seq: usize| match stmt.query_row(params![record, seq as i64], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
        ))
    }) {
        Ok((id, q, a, parts)) => {
            let mut entries =
                vec![json!({"kind":"user","id":format!("native-user-{id}"),"text":q})];
            if let Some(parts) = parts {
                match serde_json::from_str::<Vec<serde_json::Value>>(&parts) {
                    Ok(parts) => entries.extend(parts),
                    Err(_) => failed = true,
                }
            } else if !a.is_empty() {
                entries
                    .push(json!({"kind":"message","id":format!("native-message-{id}"),"text":a}));
            }
            entries
        }
        Err(_) => {
            failed = true;
            vec![]
        }
    };
    let mut value = if let Some(pointer) = detail {
        let number = |k: &str| {
            pointer[k]
                .as_u64()
                .and_then(|v| usize::try_from(v).ok())
                .ok_or(err)
        };
        let seq = number("message")?;
        if seq >= count || pointer["recordId"] != record {
            return Err(err.into());
        }
        let entry = rows(seq).into_iter().nth(number("part")?).ok_or(err)?;
        if entry["kind"] != "tool" || entry["status"] != "completed" || entry["id"] != pointer["id"]
        {
            return Err(err.into());
        }
        json!({"entries":[entry]})
    } else if let Some(limit) = limit {
        let limit = limit.clamp(1, 500) as usize;
        let mut entries: Vec<_> = (count.saturating_sub(limit)..count)
            .flat_map(&mut rows)
            .collect();
        entries.drain(..entries.len().saturating_sub(limit));
        json!({"entries":entries})
    } else {
        crate::agent_cache::paging::window(count, cursor, rows)?
    };
    if let Some(entries) = value["entries"].as_array_mut() {
        for entry in entries {
            if let Some(pointer) = entry.get_mut("deferred") {
                pointer["recordId"] = json!(record);
            }
        }
    }
    if failed {
        Err(err.into())
    } else {
        Ok(Some(value))
    }
}

#[test]
fn legacy_history_checks_ownership_and_indexes_only_visible_text() {
    use crate::agent_cache::{index, page};
    use serde_json::json;
    let dir = tempfile::tempdir_in(".").unwrap();
    let path = dir.path().join("native.sqlite");
    let owner = json!(["fixture", "codex", "main"]).to_string();
    let store = Connection::open(&path).unwrap();
    store
        .execute_batch(
            "
        CREATE TABLE codex_threads(record TEXT PRIMARY KEY, owner TEXT);
        CREATE TABLE codex_text(record TEXT, seq INTEGER, turn TEXT, question TEXT, answer TEXT);
        INSERT INTO codex_text VALUES ('rec', 0, 'first', 'question', 'visible answer');
    ",
        )
        .unwrap();
    store
        .execute("INSERT INTO codex_threads VALUES ('rec', ?)", [owner])
        .unwrap();
    let transcript = history(&path, "rec", "fixture", "main", None, None)
        .unwrap()
        .unwrap();
    assert_eq!(transcript["entries"][1]["text"], "visible answer");
    assert!(history(&path, "rec", "other", "main", None, None).is_err());
    assert!(
        history(&path, "unknown", "fixture", "main", None, None)
            .unwrap()
            .is_none()
    );

    store
        .execute_batch(
            "
        CREATE TABLE codex_parts(turn TEXT PRIMARY KEY, parts TEXT);
        UPDATE codex_text SET answer = '';
    ",
        )
        .unwrap();
    let parts = json!([
        {"kind":"message","text":"visible answer"},
        {"kind":"tool","id":"tool","status":"completed","output":"private output"},
        {"kind":"thought","text":"private thought"}
    ]);
    store
        .execute(
            "INSERT INTO codex_parts VALUES ('first', ?)",
            [parts.to_string()],
        )
        .unwrap();
    let pointer = json!({"recordId":"rec","message":0,"part":2,"id":"tool"});
    let tool = detail(&path, "rec", "fixture", "main", &pointer)
        .unwrap()
        .unwrap();
    assert_eq!(tool["entries"][0]["output"], "private output");
    assert!(detail(&path, "rec", "other", "main", &pointer).is_err());

    let source = SearchSource::open(Some(&path)).unwrap();
    let revision = || {
        source
            .revision("fixture", "main", "rec", "base".into())
            .unwrap()
    };
    let mut key = page(&path, "fixture", "codex", "main", "rec", 40).unwrap();
    key.revision = revision();
    assert!(
        source
            .revision("other", "main", "rec", "base".into())
            .is_none()
    );
    let mut db = Connection::open_in_memory().unwrap();
    let tx = db.transaction().unwrap();
    index::migrate(&tx).unwrap();
    tx.commit().unwrap();
    let header = index::Header {
        key: key.clone(),
        project: "fixture".into(),
        agent: "codex".into(),
        name: "main".into(),
        record: "rec".into(),
        title: "chat".into(),
        closed: false,
        activity: "1".into(),
    };
    index::headers(&mut db, &[header]).unwrap();
    let rows = source.messages("rec").unwrap();
    assert_eq!(rows.len(), 2);
    index::replace(&mut db, &key, &rows).unwrap();
    assert_eq!(
        index::search(&db, "fixture", "codex", "visible", 0, false)
            .unwrap()
            .len(),
        1
    );
    assert!(
        index::search(&db, "fixture", "codex", "private", 0, false)
            .unwrap()
            .is_empty()
    );
    assert!(
        index::search(&db, "other", "codex", "visible", 0, false)
            .unwrap()
            .is_empty()
    );
    store
        .execute(
            "INSERT INTO codex_text VALUES ('rec', 1, 'second', 'followup', 'next')",
            [],
        )
        .unwrap();
    assert_ne!(key.revision, revision());
    assert_eq!(source.messages("rec").unwrap().len(), 4);
}
