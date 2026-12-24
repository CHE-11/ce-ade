use super::model::File;
use rusqlite::{Connection, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

pub(super) type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

const V2: &str = "
ALTER TABLE edges ADD COLUMN site_start INTEGER;
ALTER TABLE edges ADD COLUMN site_end INTEGER;
CREATE INDEX edge_spelling ON edges(spelling);
CREATE INDEX symbol_binding ON symbols(name);
CREATE TABLE candidates(edge INTEGER NOT NULL,path TEXT NOT NULL, PRIMARY KEY(edge,path));
CREATE INDEX candidate_path ON candidates(path);
CREATE TRIGGER remove_candidates AFTER DELETE ON edges BEGIN
    DELETE FROM candidates WHERE edge=OLD.rowid;
END;
PRAGMA user_version=2;";

pub(super) const SCHEMA: &str = "
CREATE TABLE state(generation INTEGER NOT NULL);
INSERT INTO state VALUES(0);
CREATE TABLE files(
    path TEXT PRIMARY KEY, hash BLOB NOT NULL, modified_ms INTEGER NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0), parser TEXT NOT NULL
);
CREATE TABLE symbols(
    path TEXT NOT NULL REFERENCES files ON DELETE CASCADE,
    id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
    start_byte INTEGER NOT NULL CHECK(start_byte >= 0),
    end_byte INTEGER NOT NULL CHECK(end_byte >= start_byte),
    signature TEXT NOT NULL, docs TEXT NOT NULL, PRIMARY KEY(path,id)
);
CREATE INDEX symbol_names ON symbols(name COLLATE NOCASE);
CREATE TABLE edges(
    src_path TEXT NOT NULL, src TEXT NOT NULL, relation TEXT NOT NULL,
    spelling TEXT NOT NULL, dst_path TEXT, dst TEXT,
    confidence TEXT NOT NULL CHECK(confidence IN ('exact','inferred','ambiguous','unresolved')),
    CHECK((dst_path IS NULL) = (dst IS NULL)),
    CHECK((dst IS NULL) = (confidence IN ('unresolved','ambiguous'))),
    FOREIGN KEY(src_path,src) REFERENCES symbols(path,id) ON DELETE CASCADE,
    FOREIGN KEY(dst_path,dst) REFERENCES symbols(path,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX outgoing ON edges(src_path,src);
PRAGMA user_version=1;
";

pub(super) fn cache_path(cache: &Path, project: &Path) -> Result<PathBuf> {
    let root = project.canonicalize()?;
    if !root.is_dir() {
        return Err("Invalid graph root".into());
    }
    let key = Sha256::digest(root.as_os_str().as_encoded_bytes());
    Ok(cache.join("code-graph").join(format!("{key:x}.sqlite")))
}

pub(super) struct Store {
    db: Connection,
}

impl Store {
    pub(super) fn open(app: &tauri::AppHandle, project: &Path) -> Result<Self> {
        let path = cache_path(&app.path().app_cache_dir()?, project)?;
        std::fs::create_dir_all(path.parent().unwrap())?;
        Self::recover(&path)
    }

    pub(super) fn recover(path: &Path) -> Result<Self> {
        match Self::connect(path) {
            Err(error)
                if matches!(
                    error
                        .downcast_ref::<rusqlite::Error>()
                        .and_then(|e| e.sqlite_error_code()),
                    Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
                ) =>
            {
                // Only the single desktop writer can call recovery. Keep all
                // evidence and move sidecars first so a retry cannot replay them.
                let backup = path.with_extension(format!("corrupt-{}", uuid::Uuid::new_v4()));
                for suffix in ["-wal", "-shm", "-journal", ""] {
                    let mut from = path.as_os_str().to_owned();
                    from.push(suffix);
                    let mut to = backup.as_os_str().to_owned();
                    to.push(suffix);
                    if Path::new(&from).try_exists()? {
                        std::fs::rename(from, to)?;
                    }
                }
                Self::connect(path)
            }
            result => result,
        }
    }

    pub(super) fn connect(path: &Path) -> Result<Self> {
        let mut db = Connection::open(path)?;
        db.busy_timeout(std::time::Duration::from_millis(500))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA cache_size=-4096;")?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version = tx.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?;
        match version {
            0 => tx.execute_batch(SCHEMA)?,
            1 | 2 => (),
            _ => return Err("Unsupported code graph schema".into()),
        }
        if version < 2 {
            tx.execute_batch(V2)?;
        }
        if !tx.query_row(
            "SELECT count(*)=1 AND min(generation)>=0 FROM state",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("Invalid graph state".into());
        }
        tx.prepare("SELECT files.hash,symbols.id,edges.site_end FROM files,symbols,edges LIMIT 0")?;
        // Most edges are syntax hints with no destination. Avoid indexing the
        // NULL pairs. Name lookups already have edge_spelling, only ALIAS
        // needs a separate scan by relation. Upgrade existing caches in place.
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS resolved_incoming ON edges(dst_path,dst)
                WHERE dst_path IS NOT NULL;
             CREATE INDEX IF NOT EXISTS alias_edges ON edges(relation) WHERE relation='ALIAS';
             CREATE INDEX IF NOT EXISTS symbol_id ON symbols(id);
             DROP INDEX IF EXISTS incoming;
             DROP INDEX IF EXISTS edge_kind;"
        )?;
        tx.commit()?;
        db.execute_batch("PRAGMA journal_mode=WAL;")?;
        Ok(Self { db })
    }

    pub(super) fn generation(&self) -> Result<i64> {
        Ok(self
            .db
            .query_row("SELECT generation FROM state", [], |r| r.get(0))?)
    }

    pub(super) fn reusable(&self, path: &str, hash: &[u8; 32], parser: &str) -> Result<bool> {
        Ok(self.db.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM files WHERE path=? AND hash=? AND parser=?)"
        )?.query_row(
            params![path, &hash[..], parser],
            |r| r.get(0),
        )?)
    }

    // Rebuilds and incremental changes share one commit boundary. A stale worker
    // cannot overwrite a newer generation even if it holds another connection.
    #[cfg(test)]
    pub(super) fn publish(
        &mut self,
        expected: i64,
        rebuild: bool,
        removed: &[&str],
        files: &[File<'_>],
        cancel: &AtomicBool,
    ) -> Result<i64> {
        let tx = self.db.unchecked_transaction()?;
        let generation = self.apply_batch(expected, rebuild, removed, files, cancel)?;
        tx.commit()?;
        Ok(generation)
    }

    pub(super) fn apply_batch(
        &self,
        expected: i64,
        rebuild: bool,
        removed: &[&str],
        files: &[File<'_>],
        cancel: &AtomicBool,
    ) -> Result<i64> {
        let check = || -> Result<()> {
            if cancel.load(Ordering::Acquire) {
                return Err("Graph update cancelled".into());
            }
            Ok(())
        };
        check()?;
        let tx = &self.db;
        debug_assert!(!tx.is_autocommit());
        if tx.execute(
            "UPDATE state SET generation=generation+1 WHERE generation=?",
            [expected],
        )? != 1
        {
            return Err("Stale graph generation".into());
        }
        if rebuild {
            tx.execute("DELETE FROM files", [])?;
        }
        for path in removed.iter().copied().chain(files.iter().map(|f| f.path)) {
            check()?;
            tx.execute("DELETE FROM files WHERE path=?", [path])?;
        }
        for f in files {
            check()?;
            tx.execute(
                "INSERT INTO files VALUES(?,?,?,?,?)",
                params![f.path, &f.hash[..], f.modified_ms, f.size, f.parser],
            )?;
            let mut insert = tx.prepare_cached("INSERT INTO symbols VALUES(?,?,?,?,?,?,?,?)")?;
            for s in f.symbols {
                check()?;
                if s.end_byte > f.size {
                    return Err("Invalid graph source range".into());
                }
                insert.execute(params![
                    f.path,
                    s.key,
                    s.name,
                    s.kind,
                    s.start_byte,
                    s.end_byte,
                    s.signature,
                    s.docs
                ])?;
            }
        }
        // Keep incoming edges for stable keys. Preserve the spelling if a
        // declaration disappears so the resolver can bind it again later.
        if !rebuild {
            let mut invalidate = tx.prepare(
                "UPDATE edges SET dst_path=NULL,dst=NULL,confidence='unresolved'
                 WHERE dst_path=? AND NOT EXISTS
                 (SELECT 1 FROM symbols WHERE path=edges.dst_path AND id=edges.dst)",
            )?;
            for path in removed.iter().copied().chain(files.iter().map(|f| f.path)) {
                check()?;
                invalidate.execute([path])?;
            }
        }
        for f in files {
            let mut insert = tx.prepare_cached("INSERT INTO edges VALUES(?,?,?,?,?,?,?,?,?)")?;
            for e in f.edges {
                check()?;
                let (path, id) = e.target.unzip();
                if e.site
                    .is_some_and(|(start, end)| start < 0 || start > end || end > f.size)
                {
                    return Err("Invalid reference range".into());
                }
                let (start, end) = e.site.unzip();
                insert.execute(params![
                    f.path,
                    e.source,
                    e.relation,
                    e.spelling,
                    path,
                    id,
                    e.confidence,
                    start,
                    end
                ])?;
                if e.relation == "IMPORTS" && e.source == "@file" {
                    super::resolver::register(&tx, tx.last_insert_rowid(), f.path, e.spelling)?;
                }
            }
        }
        for path in removed.iter().copied().chain(files.iter().map(|f| f.path)) {
            check()?;
            super::resolver::resolve(&tx, path)?;
        }
        check()?;
        Ok(expected + 1)
    }

    pub(super) fn connection(&self) -> &Connection {
        &self.db
    }
}
