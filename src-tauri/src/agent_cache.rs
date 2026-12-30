//! Disposable display pages. The caller must validate ownership before every lookup.
#[path = "agent_cache/index.rs"]
pub(crate) mod index;
#[path = "agent_cache/legacy_codex.rs"]
pub(crate) mod legacy_codex;
#[path = "agent_cache/paging.rs"]
pub(crate) mod paging;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        mpsc::{self, SyncSender},
    },
    time::{Duration, UNIX_EPOCH},
};

const MAX_PAGE: usize = 1_048_576;
const MAX_BYTES: i64 = 64 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub struct Page {
    scope: String,
    pub(crate) revision: String,
}

fn stamp(path: &Path) -> Option<(u64, u128)> {
    let meta = path.metadata().ok()?;
    Some((
        meta.len(),
        meta.modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos(),
    ))
}

pub fn page(
    path: &Path,
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
    limit: u32,
) -> Option<Page> {
    let sidecar = path.with_extension("ce-ade-requests");
    let recovery = if sidecar.try_exists().ok()? {
        Some(stamp(&sidecar)?)
    } else {
        None
    };
    Some(Page {
        scope: serde_json::to_string(&(project, agent, name, id, limit)).ok()?,
        revision: serde_json::to_string(&(stamp(path)?, recovery)).ok()?,
    })
}

enum Job {
    Query(Box<dyn FnOnce(&mut Connection) -> rusqlite::Result<()> + Send>),
    Read(Page, SyncSender<Option<Vec<u8>>>),
    Write(Page, Vec<u8>),
    Forget(String),
}

fn initialize(db: &mut Connection) -> rusqlite::Result<()> {
    db.busy_timeout(Duration::from_millis(20))?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA wal_autocheckpoint=512;
        PRAGMA journal_size_limit=8388608;",
    )?;
    let tx = db.transaction()?;
    let version = tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?;
    match version {
        0 => tx.execute_batch(
            "CREATE TABLE pages (
            seq INTEGER PRIMARY KEY, scope TEXT UNIQUE NOT NULL,
            revision TEXT NOT NULL, body BLOB NOT NULL
        );
        PRAGMA user_version=1;",
        )?,
        1 | 2 => (),
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    if version < 2 {
        // Older display pages could include attachment bodies. Regenerate from the source.
        tx.execute("DELETE FROM pages", [])?;
        index::migrate(&tx)?;
    }
    tx.commit()
}

fn lookup(db: &Connection, key: &Page) -> rusqlite::Result<Option<Vec<u8>>> {
    db.query_row(
        "SELECT body FROM pages WHERE scope=? AND revision=? AND length(body)<=?",
        params![key.scope, key.revision, MAX_PAGE as i64],
        |row| row.get(0),
    )
    .optional()
}

fn save(db: &mut Connection, key: &Page, bytes: &[u8]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO pages(scope, revision, body) VALUES(?,?,?)",
        params![key.scope, key.revision, bytes],
    )?;
    tx.execute(
        "DELETE FROM pages WHERE seq IN (
        SELECT seq FROM (SELECT seq, row_number() OVER (ORDER BY seq DESC) AS n,
        sum(length(body)) OVER (ORDER BY seq DESC) AS total FROM pages)
        WHERE n > 512 OR total > ?)",
        [MAX_BYTES],
    )?;
    tx.commit()
}

fn forget_scope(db: &mut Connection, scope: &str) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute("DELETE FROM pages WHERE scope=?", [scope])?;
    tx.execute("DELETE FROM sessions WHERE scope=?", [scope])?;
    tx.commit()
}

fn open_cache(root: &Path) -> rusqlite::Result<Connection> {
    let open = |name: &str| {
        let mut db = Connection::open(root.join(name))?;
        initialize(&mut db)?;
        Ok(db)
    };
    // Never overwrite an unfamiliar schema, a live writer or the damaged file.
    // A fresh derived index is safe only for SQLite's explicit corruption codes.
    match open("history.sqlite3") {
        Err(rusqlite::Error::SqliteFailure(err, _))
            if matches!(
                err.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            ) =>
        {
            open("history-rebuilt.sqlite3")
        }
        other => other,
    }
}

fn worker(root: PathBuf, jobs: mpsc::Receiver<Job>) {
    let mut connection = None;
    for job in jobs {
        if connection.is_none() {
            if std::fs::create_dir_all(&root).is_err() {
                continue;
            }
            let Ok(db) = open_cache(&root) else { continue };
            connection = Some(db);
        }
        let Some(db) = &mut connection else { continue };
        let result = match job {
            Job::Query(run) => run(db),
            Job::Read(key, reply) => lookup(db, &key).map(|value| {
                let _ = reply.try_send(value);
            }),
            Job::Write(key, bytes) => save(db, &key, &bytes),
            Job::Forget(scope) => forget_scope(db, &scope),
        };
        // A failed operation is a cache miss. Never replay a write whose
        // commit status is unknown. Reinitialize on the next independent job.
        if !db.is_autocommit() || result.is_err_and(|error| !matches!(
            error.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
        )) {
            connection = None;
        }
    }
}

pub(crate) fn query<T: Send + 'static>(
    root: PathBuf,
    run: impl FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
) -> Option<T> {
    let (tx, rx) = mpsc::sync_channel(1);
    sender(root)
        .try_send(Job::Query(Box::new(move |db| {
            let value = run(db)?;
            let _ = tx.try_send(value);
            Ok(())
        })))
        .ok()?;
    rx.recv_timeout(Duration::from_secs(3)).ok()
}

// One profile per process. An unavailable or congested worker is always a miss.
static CACHE: OnceLock<SyncSender<Job>> = OnceLock::new();

fn sender(root: PathBuf) -> &'static SyncSender<Job> {
    CACHE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(8);
        let _ = std::thread::Builder::new()
            .name("agent-pages".into())
            .spawn(move || {
                worker(root, rx);
            });
        tx
    })
}

pub fn forget(root: PathBuf, project: &str, agent: &str, name: &str, id: &str) {
    if CACHE.get().is_none() && !root.join("history.sqlite3").is_file() {
        return;
    }
    if let Ok(scope) = serde_json::to_string(&(project, agent, name, id, 40u32)) {
        // Only explicit history edits run here, on a blocking worker.
        let _ = sender(root).send(Job::Forget(scope));
    }
}

pub fn read(root: PathBuf, key: &Page) -> Option<Value> {
    let jobs = sender(root);
    let (tx, rx) = mpsc::sync_channel(1);
    jobs.try_send(Job::Read(key.clone(), tx)).ok()?;
    let bytes = rx.recv_timeout(Duration::from_millis(12)).ok()??;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    index::cacheable(value.get("entries")?.as_array()?).then_some(value)
}

pub fn enqueue_in(root: PathBuf, key: Page, value: &Value) {
    // Do not duplicate tool payloads, reasoning, or provider metadata on disk.
    let Some(rows) = value["entries"].as_array() else {
        return;
    };
    if !index::cacheable(rows) {
        return;
    }
    if let Ok(bytes) = serde_json::to_vec(value)
        && bytes.len() <= MAX_PAGE
    {
        let _ = sender(root).try_send(Job::Write(key, bytes));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(project: &str) -> index::Header {
        index::Header {
            key: Page {
                scope: project.into(),
                revision: "1".into(),
            },
            project: project.into(),
            agent: "codex".into(),
            record: "a".into(),
            name: "chat".into(),
            title: "test title".into(),
            closed: false,
            activity: "1".into(),
        }
    }

    #[test]
    fn filtered_index_reconciles_and_forgets_only_its_owner() {
        use serde_json::json;
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        let mut a = header("a");
        let b = header("b");
        assert_eq!(
            index::headers(&mut db, &[a.clone(), b.clone()]).unwrap(),
            vec![0, 1]
        );
        let rows = [
            json!({"kind":"user","text":"<!-- ce-ade-attachments -->\n[\"secret\"]\nprivate\n<!-- /ce-ade-attachments -->\n\nShow arrows"}),
            json!({"kind":"thought","text":"private"}),
            json!({"kind":"tool","output":"private"}),
            json!({"kind":"message","text":"arrows: バナナ"}),
            json!({"kind":"user","text":"<!-- ce-ade-security -->\nprivate"}),
        ];
        assert!(!index::cacheable(&rows));
        for h in [&a, &b] {
            index::replace(&mut db, &h.key, &rows).unwrap();
            assert!(
                index::headers(&mut db, std::slice::from_ref(h))
                    .unwrap()
                    .is_empty()
            );
            for term in ["private", "secret", "security"] {
                assert!(
                    index::search(&db, &h.project, "codex", term, 0, false)
                        .unwrap()
                        .is_empty()
                );
            }
            assert!(
                index::search(&db, &h.project, "other", "arrows", 0, false)
                    .unwrap()
                    .is_empty()
            );
            for term in ["ARROWS", "バナナ", "ow", "title"] {
                assert_eq!(
                    index::search(&db, &h.project, "codex", term, 0, false)
                        .unwrap()
                        .len(),
                    1
                );
            }
            let context = index::context(&db, &h.key, 3).unwrap();
            assert_eq!(context.len(), 2);
            assert_eq!(context[0]["text"], "Show arrows");
        }
        a.key.revision = "2".into();
        assert_eq!(index::headers(&mut db, &[a.clone()]).unwrap(), vec![0]);
        assert!(index::context(&db, &a.key, 3).unwrap().is_empty());
        index::replace(&mut db, &a.key, &[json!({"kind":"user","text":"updated"})]).unwrap();
        assert!(
            index::search(&db, "a", "codex", "arrows", 0, false)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            index::search(&db, "a", "codex", "updated", 0, false)
                .unwrap()
                .len(),
            1
        );
        forget_scope(&mut db, &a.key.scope).unwrap();
        assert!(
            index::search(&db, "a", "codex", "updated", 0, false)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            index::search(&db, "b", "codex", "arrows", 0, false).unwrap().len(),
            1
        );
    }

    #[test]
    fn worker_recovers_after_an_interrupted_write_without_replaying_it() {
        let root = Path::new(file!()).parent().unwrap().join("../target")
            .join(format!("history-worker-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let (tx, rx) = mpsc::sync_channel(8);
        let path = root.clone();
        let handle = std::thread::spawn(move || worker(path, rx));
        let key = header("a").key;
        tx.send(Job::Write(key.clone(), b"original".to_vec())).unwrap();
        tx.send(Job::Query(Box::new(|db| {
            db.execute_batch("BEGIN IMMEDIATE; DELETE FROM pages;")?;
            Err(rusqlite::Error::InvalidQuery)
        }))).unwrap();
        for expected in ["original", "next"] {
            let (reply, result) = mpsc::sync_channel(1);
            tx.send(Job::Read(key.clone(), reply)).unwrap();
            assert_eq!(result.recv_timeout(Duration::from_secs(5)).unwrap().unwrap(), expected.as_bytes());
            if expected == "original" {
                tx.send(Job::Write(key.clone(), b"next".to_vec())).unwrap();
            }
        }
        drop(tx);
        handle.join().unwrap();
        std::fs::remove_file(root.join("history.sqlite3")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn corrupt_cache_can_be_rebuilt_without_touching_its_source() {
        let dir = Path::new(file!())
            .parent()
            .unwrap()
            .join("../target")
            .join(format!("corrupt-history-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let original = dir.join("history.sqlite3");
        std::fs::write(&original, b"damaged sqlite file").unwrap();
        let source = dir.join("fixture.json");
        let rows = serde_json::json!([{"kind":"message","text":"locate me"}]);
        std::fs::write(&source, rows.to_string()).unwrap();
        let mut h = header("fixture");
        let revision = || page(&source, "fixture", "codex", "chat", "a", 40).unwrap();
        h.key = revision();
        let mut db = open_cache(&dir).unwrap();
        assert_eq!(index::headers(&mut db, &[h.clone()]).unwrap(), vec![0]);
        index::replace(&mut db, &h.key, rows.as_array().unwrap()).unwrap();
        drop(db);
        let mut db = open_cache(&dir).unwrap();
        assert!(index::headers(&mut db, &[h.clone()]).unwrap().is_empty());
        assert_eq!(
            index::search(&db, "fixture", "codex", "locate", 0, false)
                .unwrap()
                .len(),
            1
        );
        let sidecar = source.with_extension("ce-ade-requests");
        std::fs::write(&sidecar, "recovered").unwrap();
        assert!(revision() != h.key);
        assert_eq!(std::fs::read_to_string(&source).unwrap(), rows.to_string());
        assert_eq!(std::fs::read(&original).unwrap(), b"damaged sqlite file");
        drop(db);
        for path in [
            original,
            source,
            sidecar,
            dir.join("history-rebuilt.sqlite3"),
        ] {
            std::fs::remove_file(path).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn search_without_fts_keeps_scope_and_page_boundaries() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        db.execute_batch(
            "DROP TRIGGER IF EXISTS search_insert; DROP TRIGGER IF EXISTS search_delete;
            DROP TABLE IF EXISTS message_search;",
        )
        .unwrap();
        for n in 0..53 {
            let mut h = header(if n == 0 { "b" } else { "a" });
            h.key.scope = n.to_string();
            h.record = n.to_string();
            index::headers(&mut db, &[h.clone()]).unwrap();
            index::replace(
                &mut db,
                &h.key,
                &[serde_json::json!({"kind":"message","text":"Quick brown fox"})],
            )
            .unwrap();
        }
        let first = index::search(&db, "a", "codex", "BROWN", 0, false).unwrap();
        let last = index::search(&db, "a", "codex", "BROWN", 50, false).unwrap();
        assert_eq!((first.len(), last.len()), (51, 2));
        assert_eq!(first[50].1, last[0].1);
        assert_eq!(last[1].1["recordId"], "1");
    }

    #[test]
    fn search_matches_reordered_tokens_and_can_sort_oldest_first() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        for (scope, activity, text) in [
            ("older", "2026-01-01T00:00:00Z", "Quick brown fox"),
            ("newer", "2026-12-01T00:00:00Z", "A fox that is brown"),
        ] {
            let mut h = header("a");
            h.key.scope = scope.into();
            h.record = scope.into();
            h.name = scope.into();
            h.activity = activity.into();
            index::headers(&mut db, &[h.clone()]).unwrap();
            index::replace(
                &mut db,
                &h.key,
                &[serde_json::json!({"kind":"message","text":text})],
            )
            .unwrap();
        }
        let newest = index::search(&db, "a", "codex", "fox brown", 0, false).unwrap();
        let oldest = index::search(&db, "a", "codex", "fox brown", 0, true).unwrap();
        assert_eq!(
            newest.iter().map(|hit| hit.1["recordId"].as_str().unwrap()).collect::<Vec<_>>(),
            ["newer", "older"]
        );
        assert_eq!(
            oldest.iter().map(|hit| hit.1["recordId"].as_str().unwrap()).collect::<Vec<_>>(),
            ["older", "newer"]
        );
        assert!(index::search(&db, "a", "codex", "fox zebra", 0, false).unwrap().is_empty());
    }

    #[test]
    fn migrates_v1_on_disk_and_recovers_after_a_writer_rollback() {
        let dir = std::path::Path::new(file!())
            .parent()
            .unwrap()
            .join("../target");
        let path = dir.join(format!("cache-test-{}.sqlite", std::process::id()));
        let mut db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE pages(seq INTEGER PRIMARY KEY,scope TEXT UNIQUE,revision TEXT,body BLOB);
            INSERT INTO pages VALUES(1,'old','1',X'00');PRAGMA user_version=1;",
        )
        .unwrap();
        initialize(&mut db).unwrap();
        let mut second = Connection::open(&path).unwrap();
        initialize(&mut second).unwrap();
        let h = header("a");
        assert!(
            lookup(
                &db,
                &Page {
                    scope: "old".into(),
                    revision: "1".into()
                }
            )
            .unwrap()
            .is_none()
        );
        save(&mut db, &h.key, b"original").unwrap();
        let tx = db.transaction().unwrap();
        tx.execute("DELETE FROM pages", []).unwrap();
        assert_eq!(lookup(&second, &h.key).unwrap().unwrap(), b"original");
        assert!(save(&mut second, &h.key, b"busy").is_err());
        tx.rollback().unwrap();
        save(&mut second, &h.key, b"recovered").unwrap();
        assert_eq!(lookup(&db, &h.key).unwrap().unwrap(), b"recovered");
        drop(second);
        drop(db);
        std::fs::remove_file(path).unwrap();
    }

    /// Compare JSON decoding with a warm SQLite lookup using the same synthetic
    /// display rows. Excludes disk, IPC, provider startup and React rendering.
    #[test]
    #[ignore = "manual history benchmark"]
    fn benchmark_history() {
        use std::time::Instant;
        for size in [100, 1_000, 10_000] {
            let rows: Vec<_> = (0..size)
                .map(|i| {
                    serde_json::json!({
                        "id": i, "kind": if i % 2 == 0 { "user" } else { "message" },
                        "text": "Synthetic message. ".repeat(12)
                    })
                })
                .collect();
            let source = serde_json::to_vec(&rows).unwrap();
            let expected = &rows[size - 40..];
            let page = serde_json::to_vec(expected).unwrap();
            let key = Page {
                scope: size.to_string(),
                revision: "1".into(),
            };
            let mut measurements = [Vec::new(), Vec::new(), Vec::new()];
            for _ in 0..11 {
                let start = Instant::now();
                let decoded: Vec<Value> = serde_json::from_slice(&source).unwrap();
                let tail = decoded[size - 40..].to_vec();
                drop(decoded);
                measurements[0].push(start.elapsed().as_micros());
                assert_eq!(tail, expected);
                let start = Instant::now();
                let mut db = Connection::open_in_memory().unwrap();
                initialize(&mut db).unwrap();
                save(&mut db, &key, &page).unwrap();
                measurements[1].push(start.elapsed().as_micros());
                let start = Instant::now();
                let data = lookup(&db, &key).unwrap().unwrap();
                let hit: Vec<Value> = serde_json::from_slice(&data).unwrap();
                measurements[2].push(start.elapsed().as_micros());
                assert_eq!(hit, expected);
            }
            for (label, mut times) in ["decode", "init+insert", "lookup+decode"]
                .into_iter()
                .zip(measurements)
            {
                times.sort_unstable();
                println!(
                    "{size} rows, {label} min/median/max (us) {}/{}/{}",
                    times[0], times[5], times[10]
                );
            }
        }
    }

    #[test]
    fn large_index_reads_are_scoped_bounded_and_repeatable() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        let mut list = Vec::new();
        for i in 0..1000 {
            let mut h = header(if i == 999 { "elsewhere" } else { "here" });
            h.key.scope = format!("s{i}");
            h.record = format!("r{i}");
            h.activity = format!("{i:04}");
            h.closed = i % 3 == 0;
            list.push(h);
        }
        index::headers(&mut db, &list).unwrap();
        let recent = index::recent(&db, "here", "codex").unwrap();
        assert_eq!(recent.len(), 24);
        assert_eq!(recent[0].0, "r998");
        assert!(index::recent(&db, "here", "claude").unwrap().is_empty());
        let plan: String = db
            .query_row(
                "EXPLAIN QUERY PLAN SELECT record,name FROM sessions WHERE project=? AND agent=?
            ORDER BY closed,activity DESC LIMIT 24",
                ["here", "codex"],
                |row| row.get(3),
            )
            .unwrap();
        assert!(plan.contains("USING INDEX recent"), "{plan}");
        let key = &list[998].key;
        let rows: Vec<_> = (0..10_000)
            .map(|seq| {
                serde_json::json!({
                    "kind":match seq%4 {0=>"user",1=>"tool",2=>"thought",_=>"message"},
                    "text":format!("answer number {seq}")
                })
            })
            .collect();
        for _ in 0..2 {
            index::replace(&mut db, key, &rows).unwrap();
            let hits = index::search(&db, "here", "codex", "number 9999", 0, false).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].1["seq"], 9999);
            assert_eq!(
                index::context(&db, key, 9999).unwrap().last().unwrap()["text"],
                "answer number 9999"
            );
            assert!(
                index::search(&db, "here", "codex", "number 9998", 0, false)
                    .unwrap()
                    .is_empty()
            );
            assert!(
                index::search(&db, "elsewhere", "codex", "number 9999", 0, false)
                    .unwrap()
                    .is_empty()
            );
            let changes = db.total_changes();
            assert!(index::headers(&mut db, &list[998..999]).unwrap().is_empty());
            assert_eq!(changes, db.total_changes());
            forget_scope(&mut db, &key.scope).unwrap();
            assert_eq!(index::headers(&mut db, &list[998..999]).unwrap(), vec![0]);
        }
    }

    #[test]
    fn future_schema_is_left_alone() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA user_version=3").unwrap();
        assert!(initialize(&mut db).is_err());
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            3
        );
    }

    #[test]
    fn bounded_pages_and_indexed_reads() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        for n in 0..520 {
            save(
                &mut db,
                &Page {
                    scope: n.to_string(),
                    revision: "r".into(),
                },
                b"body",
            )
            .unwrap();
        }
        assert_eq!(
            db.query_row("SELECT count(*) FROM pages", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            512
        );
        let plan: String = db
            .query_row(
                "EXPLAIN QUERY PLAN SELECT body FROM pages WHERE scope=? AND revision=?",
                ["scope", "version"],
                |row| row.get(3),
            )
            .unwrap();
        assert!(plan.contains("SEARCH pages USING INDEX"), "{plan}");
        assert!(
            lookup(
                &db,
                &Page {
                    scope: "0".into(),
                    revision: "r".into()
                }
            )
            .unwrap()
            .is_none()
        );
        assert!(
            lookup(
                &db,
                &Page {
                    scope: "519".into(),
                    revision: "r".into()
                }
            )
            .unwrap()
            .is_some()
        );
    }

    #[test]
    fn bundled_sqlite_has_full_text_search() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE VIRTUAL TABLE probe USING fts5(body)")
            .unwrap();
    }

    #[test]
    fn pages_require_exact_owner_and_current_revision() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&mut db).unwrap();
        initialize(&mut db).unwrap();
        let mut key = Page {
            scope: "first".into(),
            revision: "one".into(),
        };
        save(&mut db, &key, b"first").unwrap();
        assert_eq!(lookup(&db, &key).unwrap().unwrap(), b"first");
        key.scope = "second".into();
        assert!(lookup(&db, &key).unwrap().is_none());
        key.scope = "first".into();
        key.revision = "two".into();
        assert!(lookup(&db, &key).unwrap().is_none());
        save(&mut db, &key, b"next").unwrap();
        key.revision = "one".into();
        assert!(lookup(&db, &key).unwrap().is_none());
    }
}
