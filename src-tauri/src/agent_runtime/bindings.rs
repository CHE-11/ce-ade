//! A binding is authoritative. Never recreate a damaged store or infer thread
//! IDs from ACPX record names. Only confirmed terminal replies clear pending.
use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;

pub(super) struct Bindings(Connection);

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

// Keep the ordinary ACPX path free of schema creation and write locks.
pub(crate) fn check_acpx(
    path: &Path,
    record: Option<&str>,
    project: &str,
    session: &str,
) -> Result<(), String> {
    let unavailable = "Could not verify conversation ownership. No prompt was sent.";
    if !path.try_exists().map_err(|_| unavailable)? {
        return Ok(());
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| unavailable)?;
    db.busy_timeout(std::time::Duration::from_millis(100))
        .map_err(|_| unavailable)?;
    let bound: bool = if let Some(id) = record.filter(|id| !id.is_empty()) {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM codex_threads WHERE record=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(|_| unavailable)?
    } else {
        // ACPX omits --expect-record for both None and Some(""). Resolve
        // ownership by the saved project identity, including relinked roots.
        let mut query = db
            .prepare(
                "SELECT record, json_extract(owner,'$[0]') FROM codex_threads
             WHERE json_extract(owner,'$[2]') = ?1 OR json_extract(owner,'$[2]') IS NULL",
            )
            .map_err(|_| unavailable)?;
        let mut rows = query.query([session]).map_err(|_| unavailable)?;
        let mut found = false;
        while let Some(row) = rows.next().map_err(|_| unavailable)? {
            let id: String = row.get(0).map_err(|_| unavailable)?;
            let root: String = row.get(1).map_err(|_| unavailable)?;
            if crate::project_identity::session_owner(&id, &root, project) {
                found = true;
                break;
            }
        }
        found
    };
    if bound {
        return Err(
            "This conversation belongs to native Codex. Check its history before continuing."
                .into(),
        );
    }
    Ok(())
}

impl Bindings {
    pub(super) fn open(path: &Path) -> Result<Self, String> {
        let db = Connection::open(path).map_err(|_| "Cannot open native conversation records.")?;
        db.busy_timeout(std::time::Duration::from_millis(500))
            .and_then(|_| {
                db.execute_batch(
                    "PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS codex_threads (
                record TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL,
                thread TEXT UNIQUE NOT NULL, pending TEXT
            );
            CREATE TABLE IF NOT EXISTS codex_turns (
                turn TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS codex_text (
                record TEXT NOT NULL, seq INTEGER NOT NULL, turn TEXT UNIQUE NOT NULL,
                question TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY(record,seq)
            );
            CREATE TABLE IF NOT EXISTS codex_parts (
                turn TEXT PRIMARY KEY NOT NULL REFERENCES codex_text(turn) ON DELETE CASCADE,
                parts TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS codex_pending (
                turn TEXT PRIMARY KEY NOT NULL REFERENCES codex_turns(turn),
                provider_turn TEXT NOT NULL, question TEXT NOT NULL
            );",
                )
            })
            .map_err(|_| "Cannot initialize native conversation records.")?;
        Ok(Self(db))
    }

    pub(super) fn acknowledge(
        &self,
        record: &str,
        turn: &str,
        provider: &str,
        question: &str,
    ) -> Result<(), String> {
        let error = "Cannot record native acknowledgement. Do not replay this turn.";
        if self
            .0
            .execute(
                "INSERT INTO codex_pending(turn,provider_turn,question)
            SELECT pending,?3,?4 FROM codex_threads WHERE record=?1 AND pending=?2",
                params![record, turn, provider, question],
            )
            .map_err(|_| error)?
            != 1
        {
            return Err(error.into());
        }
        Ok(())
    }

    pub(super) fn recovery(
        &self,
        record: &str,
        owner: &str,
    ) -> Result<Option<(String, String, String, String)>, String> {
        self.0
            .query_row(
                "SELECT h.thread,h.pending,p.provider_turn,p.question FROM codex_threads h
            JOIN codex_pending p ON p.turn=h.pending WHERE h.record=? AND h.owner=?",
                params![record, owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|_| "Cannot verify interrupted turn.".into())
    }

    pub(super) fn lookup(&self, record: &str, owner: &str) -> Result<Option<String>, String> {
        let row = self
            .0
            .query_row(
                "SELECT owner,thread,pending FROM codex_threads WHERE record=?1",
                [record],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| "Cannot verify native conversation.")?;
        match row {
            None => Ok(None),
            Some((saved, _, _)) if saved != owner => {
                Err("Native conversation scope changed.".into())
            }
            Some((_, _, Some(_))) => {
                Err("Unconfirmed native turn. Check history before retrying.".into())
            }
            Some((_, thread, None)) => Ok(Some(thread)),
        }
    }

    pub(super) fn claim(
        &mut self,
        record: &str,
        owner: &str,
        thread: &str,
        turn: &str,
        new: bool,
    ) -> Result<(), String> {
        if [record, owner, thread, turn]
            .iter()
            .any(|s| s.trim().is_empty())
        {
            return Err("Missing native conversation identity.".into());
        }
        let conflict = "Native conversation changed or turn already submitted.";
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "Conversation records busy.")?;
        if new {
            tx.execute(
                "INSERT INTO codex_threads(record,owner,thread) VALUES(?,?,?)",
                params![record, owner, thread],
            )
            .map_err(|_| conflict)?;
        }
        tx.execute(
            "INSERT INTO codex_turns(turn,record) VALUES(?,?)",
            params![turn, record],
        )
        .map_err(|_| conflict)?;
        if tx.execute("UPDATE codex_threads SET pending=? WHERE record=? AND owner=? AND thread=? AND pending IS NULL",
            params![turn,record,owner,thread]).map_err(|_|conflict)? != 1 {
            return Err(conflict.into());
        }
        tx.commit()
            .map_err(|_| "Could not reserve native turn.".into())
    }

    #[cfg(test)]
    fn complete(
        &mut self,
        record: &str,
        turn: &str,
        question: &str,
        answer: &str,
    ) -> Result<(), String> {
        self.save(record, turn, question, answer, None)
    }

    pub(super) fn complete_rows(
        &mut self,
        record: &str,
        turn: &str,
        question: &str,
        rows: Vec<serde_json::Value>,
    ) -> Result<(), String> {
        if rows.len() == 1 && rows[0]["kind"] == "message" {
            return self.save(
                record,
                turn,
                question,
                rows[0]["text"].as_str().ok_or("Invalid native text.")?,
                None,
            );
        }
        let parts = serde_json::to_string(&rows).map_err(|_| "Cannot encode native history.")?;
        self.save(record, turn, question, "", Some(&parts))
    }

    fn save(
        &mut self,
        record: &str,
        turn: &str,
        question: &str,
        answer: &str,
        parts: Option<&str>,
    ) -> Result<(), String> {
        let error = "Cannot save native conversation. Check history before retrying.";
        let tx = self.0.transaction().map_err(|_| error)?;
        if tx
            .execute(
                "UPDATE codex_threads SET pending=NULL WHERE record=? AND pending=?",
                params![record, turn],
            )
            .map_err(|_| "Cannot confirm native completion.")?
            != 1
        {
            return Err("Native turn identity changed.".into());
        }
        tx.execute("DELETE FROM codex_pending WHERE turn=?", [turn])
            .map_err(|_| error)?;
        tx.execute(
            "INSERT INTO codex_text(record,seq,turn,question,answer)
            SELECT ?1,COALESCE(MAX(seq),-1)+1,?2,?3,?4 FROM codex_text WHERE record=?1",
            params![record, turn, question, answer],
        )
        .map_err(|_| error)?;
        if let Some(parts) = parts {
            tx.execute(
                "INSERT INTO codex_parts(turn,parts) VALUES(?,?)",
                params![turn, parts],
            )
            .map_err(|_| error)?;
        }
        tx.commit().map_err(|_| error.into())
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
    // Existing text-only databases can be opened read-only before the next write.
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
fn native_search_tracks_only_committed_visible_text() {
    use crate::agent_cache::{index, page};
    use serde_json::json;
    let dir = tempfile::tempdir_in(".").unwrap();
    let path = dir.path().join("native.sqlite");
    let owner = json!(["fixture", "codex", "main"]).to_string();
    let mut store = Bindings::open(&path).unwrap();
    store.claim("rec", &owner, "thread", "first", true).unwrap();
    store
        .complete_rows(
            "rec",
            "first",
            "question",
            vec![
                json!({"kind":"message","text":"visible answer"}),
                json!({"kind":"tool","output":"private output"}),
                json!({"kind":"thought","text":"private thought"}),
            ],
        )
        .unwrap();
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
        index::search(&db, "fixture", "codex", "visible", 0)
            .unwrap()
            .len(),
        1
    );
    assert!(
        index::search(&db, "fixture", "codex", "private", 0)
            .unwrap()
            .is_empty()
    );
    assert!(
        index::search(&db, "other", "codex", "visible", 0)
            .unwrap()
            .is_empty()
    );
    store
        .claim("rec", &owner, "thread", "second", false)
        .unwrap();
    assert_eq!(key.revision, revision());
    store.complete("rec", "second", "followup", "next").unwrap();
    assert_ne!(key.revision, revision());
    assert_eq!(source.messages("rec").unwrap().len(), 4);
}

#[test]
fn unpinned_requests_check_the_session_before_creation_or_retry() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let path = dir.path().join("bindings.sqlite");
    let mut db = Bindings::open(&path).unwrap();
    let owner =
        serde_json::json!(["fixture", "codex", "main", "read-project-ask", 1, "ask"]).to_string();
    db.claim("r", &owner, "thread", "t", true).unwrap();
    for record in [None, Some("")] {
        assert!(check_acpx(&path, record, "fixture", "main").is_err());
        check_acpx(&path, record, "other", "main").unwrap();
        check_acpx(&path, record, "fixture", "different").unwrap();
    }
    db.complete("r", "t", "question", "answer").unwrap();
    drop(db);
    let page = history(&path, "r", "fixture", "main", None, None)
        .unwrap()
        .unwrap();
    assert_eq!(page["entries"][1]["text"], "answer");
    assert!(history(&path, "r", "other", "main", None, None).is_err());
    assert!(check_acpx(&path, None, "fixture", "main").is_err());
}

#[test]
fn restart_preserves_uncertain_turn_and_rejects_replays() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let path = dir.path().join("bindings.sqlite");
    check_acpx(&path, Some("r"), "fixture", "main").unwrap();
    assert!(!path.exists());
    let mut db = Bindings::open(&path).unwrap();
    assert_eq!(db.lookup("r", "a").unwrap(), None);
    db.claim("r", "a", "thread", "t", true).unwrap();
    assert!(check_acpx(&path, Some("r"), "fixture", "main").is_err());
    check_acpx(&path, Some("other"), "fixture", "main").unwrap();
    let mut peer = Bindings::open(&path).unwrap();
    assert!(peer.claim("r", "a", "thread", "t2", false).is_err());
    drop(db);
    drop(peer);
    let mut db = Bindings::open(&path).unwrap();
    assert!(db.lookup("r", "a").is_err());
    assert!(db.complete("r", "t2", "", "").is_err());
    db.complete("r", "t", "question", "answer").unwrap();
    assert!(check_acpx(&path, Some("r"), "fixture", "main").is_err());
    assert_eq!(db.lookup("r", "a").unwrap().as_deref(), Some("thread"));
    assert!(db.lookup("r", "b").is_err());
    assert!(db.claim("r", "a", "thread", "t", false).is_err());
    assert!(db.claim("other", "b", "thread", "other", true).is_err());
    assert!(db.claim("r", "b", "thread", "t2", false).is_err());
    db.claim("r", "a", "thread", "t2", false).unwrap();
}
