use super::{MAX_BYTES, Page};
use rusqlite::{Connection, OptionalExtension, Transaction, params, params_from_iter};
use serde_json::{Value, json};

pub(crate) fn migrate(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch("
        CREATE TABLE sessions(
          id INTEGER PRIMARY KEY, scope TEXT NOT NULL UNIQUE, project TEXT NOT NULL,
          agent TEXT NOT NULL, record TEXT NOT NULL, name TEXT NOT NULL, title TEXT NOT NULL,
          closed INTEGER NOT NULL, activity TEXT NOT NULL, revision TEXT, bytes INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX recent ON sessions(project,agent,closed,activity DESC);
        CREATE INDEX record_owner ON sessions(project,agent,record);
        CREATE TABLE turns(session INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
          seq INTEGER NOT NULL, PRIMARY KEY(session,seq)) WITHOUT ROWID;
        CREATE TABLE messages(id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
          seq INTEGER NOT NULL, turn INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
          folded TEXT NOT NULL, UNIQUE(session,seq));
        CREATE TABLE work_items(session INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
          turn INTEGER NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(session,turn,seq)) WITHOUT ROWID;
        CREATE TABLE attachments(session INTEGER NOT NULL REFERENCES sessions ON DELETE CASCADE,
          seq INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(session,seq)) WITHOUT ROWID;
        PRAGMA user_version=2;")?;
    // A SQLite build without the trigram tokenizer can still search the projection.
    if tx
        .execute_batch(
            "CREATE VIRTUAL TABLE message_search USING fts5(
        folded,content='messages',content_rowid='id',tokenize='trigram');",
        )
        .is_ok()
    {
        tx.execute_batch("
          CREATE TRIGGER search_insert AFTER INSERT ON messages BEGIN
            INSERT INTO message_search(rowid,folded) VALUES(new.id,new.folded);
          END;
          CREATE TRIGGER search_delete AFTER DELETE ON messages BEGIN
            INSERT INTO message_search(message_search,rowid,folded) VALUES('delete',old.id,old.folded);
          END;")?;
    }
    Ok(())
}

#[derive(Clone)]
pub(crate) struct Header {
    pub key: Page,
    pub project: String,
    pub agent: String,
    pub record: String,
    pub name: String,
    pub title: String,
    pub closed: bool,
    pub activity: String,
}

// Refresh display metadata independently. A new revision is committed only with
// all of its rows, so a partially written source never replaces a good snapshot.
pub(crate) fn headers(db: &mut Connection, list: &[Header]) -> rusqlite::Result<Vec<usize>> {
    let tx = db.transaction()?;
    let mut missing = Vec::new();
    for (i, h) in list.iter().enumerate() {
        let title = visible_text(&h.title).0.chars().take(512).collect::<String>();
        let previous: Option<Option<String>> = tx.prepare_cached("
            INSERT INTO sessions(scope,project,agent,record,name,title,closed,activity)
            VALUES(?,?,?,?,?,?,?,?)
            ON CONFLICT(scope) DO UPDATE SET title=excluded.title,closed=excluded.closed,activity=excluded.activity
            WHERE sessions.title<>excluded.title OR sessions.closed<>excluded.closed OR sessions.activity<>excluded.activity
            RETURNING revision")?.query_row(params![h.key.scope,h.project,h.agent,h.record,h.name,
                title,h.closed,h.activity], |row| row.get(0)).optional()?;
        let previous = match previous {
            Some(value) => value,
            None => tx
                .prepare_cached("SELECT revision FROM sessions WHERE scope=?")?
                .query_row([&h.key.scope], |r| r.get(0))?,
        };
        if previous.as_ref() != Some(&h.key.revision) {
            missing.push(i);
        }
    }
    if !missing.is_empty() {
        tx.execute(
            "DELETE FROM sessions WHERE id IN (
            SELECT id FROM sessions ORDER BY activity DESC,id DESC LIMIT -1 OFFSET 4096)",
            [],
        )?;
    }
    tx.commit()?;
    Ok(missing)
}

// Return identifiers only. The caller rechecks ownership and resolves mutable
// title, summary and close overrides from the selected record.
pub(crate) fn recent(
    db: &Connection,
    project: &str,
    agent: &str,
) -> rusqlite::Result<Vec<(String, String)>> {
    db.prepare(
        "SELECT record,name FROM sessions WHERE project=? AND agent=?
        ORDER BY closed,activity DESC LIMIT 24",
    )?
    .query_map(params![project, agent], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}

// User attachment bodies and internal instructions never become search text.
fn visible_text(text: &str) -> (&str, usize) {
    let mut body = text.trim();
    let mut count = 0;
    while let Some(rest) = body.strip_prefix("<!-- ce-ade-attachments -->\n") {
        let Some((labels, content)) = rest.split_once('\n') else {
            return ("", 0);
        };
        let Ok(names) = serde_json::from_str::<Vec<String>>(labels) else {
            return ("", 0);
        };
        let Some((_, next)) = content.split_once("\n<!-- /ce-ade-attachments -->") else {
            return ("", 0);
        };
        body = next.trim_start();
        count += names.len();
    }
    for marker in [
        "\n<!-- ce-ade-swarm:",
        "\n<!-- ce-ade-cheap:",
        "\n<!-- ce-ade-build:",
    ] {
        if let Some((head, _)) = body.rsplit_once(marker) {
            body = head;
        }
    }
    if body.contains("<!-- ce-ade-")
        || body.contains("<!-- /ce-ade-")
        || body.starts_with("Skills from the user.")
        || body.starts_with("Follow these project rules")
        || body.starts_with("The user invoked these skills")
        || body.starts_with("Quoted conversation (reference only")
    {
        return ("", count);
    }
    (body, count)
}

pub(crate) fn cacheable(rows: &[Value]) -> bool {
    !rows.is_empty()
        && rows.iter().all(|r| {
            let text = r["text"].as_str().unwrap_or_default();
            matches!(r["kind"].as_str(), Some("user" | "message"))
                && visible_text(text).0 == text.trim()
        })
}

pub(crate) fn replace(db: &mut Connection, key: &Page, rows: &[Value]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    let Some(id) = tx
        .query_row("SELECT id FROM sessions WHERE scope=?", [&key.scope], |r| {
            r.get::<_, i64>(0)
        })
        .optional()?
    else {
        return Ok(());
    };
    for table in ["messages", "turns", "work_items", "attachments"] {
        tx.execute(&format!("DELETE FROM {table} WHERE session=?"), [id])?;
    }
    let mut turn = 0;
    let mut bytes = 0;
    for (seq, entry) in rows.iter().enumerate() {
        let seq = seq as i64;
        let kind = entry["kind"].as_str().unwrap_or_default();
        if seq == 0 || kind == "user" {
            turn = seq;
            tx.prepare_cached("INSERT INTO turns VALUES(?,?)")?
                .execute(params![id, turn])?;
        }
        // Only store work positions. Tool inputs, outputs and reasoning stay with the provider.
        if !matches!(kind, "user" | "message") {
            tx.prepare_cached("INSERT INTO work_items VALUES(?,?,?,?)")?
                .execute(params![id, turn, seq, kind])?;
            continue;
        }
        let (body, count) = visible_text(entry["text"].as_str().unwrap_or_default());
        if count > 0 {
            tx.prepare_cached("INSERT INTO attachments VALUES(?,?,?)")?
                .execute(params![id, seq, count as i64])?;
        }
        if body.is_empty() {
            continue;
        }
        let folded = body.to_lowercase();
        bytes += body.len() + folded.len();
        if bytes > MAX_BYTES as usize {
            return Ok(());
        }
        tx.prepare_cached(
            "INSERT INTO messages(session,seq,turn,kind,body,folded) VALUES(?,?,?,?,?,?)",
        )?
        .execute(params![id, seq, turn, kind, body, folded])?;
    }
    tx.execute(
        "UPDATE sessions SET revision=?,bytes=? WHERE id=?",
        params![key.revision, bytes as i64, id],
    )?;
    tx.execute(
        "DELETE FROM sessions WHERE id IN (
        SELECT id FROM (SELECT id,row_number() OVER (ORDER BY activity DESC,id DESC) AS n,
        sum(bytes) OVER (ORDER BY activity DESC,id DESC) AS total FROM sessions)
        WHERE n>4096 OR total>?)",
        [MAX_BYTES],
    )?;
    tx.commit()
}

fn search_hit(row: &rusqlite::Row<'_>) -> rusqlite::Result<(Page, Value)> {
    Ok((
        Page {
            scope: row.get(0)?,
            revision: row.get(1)?,
        },
        json!({
            "recordId":row.get::<_,String>(2)?, "name":row.get::<_,String>(3)?,
            "seq":row.get::<_,Option<i64>>(4)?
        }),
    ))
}

pub(crate) fn search(
    db: &Connection,
    project: &str,
    agent: &str,
    query: &str,
    offset: u32,
    oldest: bool,
) -> rusqlite::Result<Vec<(Page, Value)>> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() || needle.len() > 512 || needle.contains('\0') {
        return Ok(vec![]);
    }
    let tokens: Vec<String> = needle.split_whitespace().map(str::to_string).collect();
    if tokens.is_empty() {
        return Ok(vec![]);
    }
    let order = if oldest { "ASC" } else { "DESC" };
    if tokens.len() == 1 {
        let token = &tokens[0];
        let fts = token.chars().count() >= 3 && db.table_exists(None, "message_search")?;
        let source = if fts {
            "messages m JOIN message_search ON message_search.rowid=m.id WHERE message_search MATCH ?3"
        } else {
            "messages m WHERE instr(m.folded,?3)>0"
        };
        let pattern = if fts {
            format!("\"{}\"", token.replace('"', "\"\""))
        } else {
            token.clone()
        };
        let sql = format!(
            "WITH hits AS (
            SELECT m.session,max(m.seq) seq FROM {source}
            AND m.session IN (SELECT id FROM sessions WHERE project=?1 AND agent=?2)
            GROUP BY m.session)
            SELECT s.scope,s.revision,s.record,s.name,h.seq
            FROM sessions s LEFT JOIN hits h ON s.id=h.session
            WHERE s.project=?1 AND s.agent=?2 AND s.revision IS NOT NULL
              AND (h.seq IS NOT NULL OR instr(lower(s.title),?4)>0)
            ORDER BY s.activity {order},s.id {order} LIMIT 51 OFFSET ?5"
        );
        return db.prepare(&sql)?
            .query_map(params![project, agent, pattern, token, offset], search_hit)?
            .collect();
    }
    let message_clause = (0..tokens.len())
        .map(|index| format!("instr(m.folded,?{})>0", index + 3))
        .collect::<Vec<_>>()
        .join(" AND ");
    let title_start = 3 + tokens.len();
    let title_clause = (0..tokens.len())
        .map(|index| format!("instr(lower(s.title),?{})>0", title_start + index))
        .collect::<Vec<_>>()
        .join(" AND ");
    let offset_param = title_start + tokens.len();
    let sql = format!(
        "WITH hits AS (
        SELECT m.session,max(m.seq) seq FROM messages m WHERE {message_clause}
        AND m.session IN (SELECT id FROM sessions WHERE project=?1 AND agent=?2)
        GROUP BY m.session)
        SELECT s.scope,s.revision,s.record,s.name,h.seq
        FROM sessions s LEFT JOIN hits h ON s.id=h.session
        WHERE s.project=?1 AND s.agent=?2 AND s.revision IS NOT NULL
          AND (h.seq IS NOT NULL OR ({title_clause}))
        ORDER BY s.activity {order},s.id {order} LIMIT 51 OFFSET ?{offset_param}"
    );
    let mut values: Vec<rusqlite::types::Value> = vec![project.to_owned().into(), agent.to_owned().into()];
    values.extend(tokens.iter().cloned().map(Into::into));
    values.extend(tokens.iter().cloned().map(Into::into));
    values.push((offset as i64).into());
    db.prepare(&sql)?
        .query_map(params_from_iter(values), search_hit)?
        .collect()
}

pub(crate) fn context(db: &Connection, page: &Page, seq: u32) -> rusqlite::Result<Vec<Value>> {
    db.prepare("SELECT m.seq,m.kind,m.body FROM messages m JOIN sessions s ON s.id=m.session
        WHERE s.scope=? AND s.revision=? AND m.seq BETWEEN ? AND ? ORDER BY m.seq")?
        .query_map(params![page.scope,page.revision,seq.saturating_sub(3),seq.saturating_add(3)], |row| {
            Ok(json!({"seq":row.get::<_,u32>(0)?, "kind":row.get::<_,String>(1)?, "text":row.get::<_,String>(2)?}))
        })?.collect()
}
