use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub struct Recent {
    queue: VecDeque<[u8; 32]>,
    seen: HashSet<[u8; 32]>,
}
impl Recent {
    pub fn accept(&mut self, id: &serde_json::Value) -> bool {
        if !id.is_string() && !id.is_number() {
            return false;
        }
        let key: [u8; 32] = Sha256::digest(id.to_string()).into();
        if !self.seen.insert(key) {
            return false;
        }
        self.queue.push_back(key);
        if self.queue.len() > 4096 {
            if let Some(old) = self.queue.pop_front() {
                self.seen.remove(&old);
            }
        }
        true
    }
}
pub fn begin(db: &Connection, id: &str, owner: &str, payload: &str) -> Result<(), String> {
    let count = db
        .execute(
            "UPDATE runs_v1 SET state='executing',updated=unixepoch()
        WHERE id=?1 AND owner=?2 AND state='pending' AND payload=?3
        AND NOT EXISTS(SELECT 1 FROM runs_v1 WHERE state='executing'
        AND json_extract(owner,'$[0]')=json_extract(?2,'$[0]') COLLATE NOCASE)",
            params![id, owner, payload],
        )
        .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err(
            "Stale approval or unresolved write. Use codemode_resume with list to review.".into(),
        );
    }
    Ok(())
}
pub fn acknowledge(db: &Connection, id: &str, project: &str, reviewer: &str) -> Result<(), String> {
    let count = db
        .execute(
            "UPDATE runs_v1 SET state='reviewed',updated=unixepoch(),
        payload=json_object('reviewer',?3,'operation',json_extract(payload,'$.pending.call.name'))
        WHERE id=?1 AND state='executing' AND json_extract(owner,'$[0]')=?2 COLLATE NOCASE",
            params![id, project, reviewer],
        )
        .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err("Review expired or belongs to another project".into());
    }
    Ok(())
}
#[test]
fn codemode_duplicate_window() {
    let mut r = Recent::default();
    for i in 0..5000 {
        assert!(r.accept(&i.into()));
        assert!(!r.accept(&i.into()));
    }
    assert_eq!(r.seen.len(), 4096);
}
#[test]
fn codemode_uncertain_write_requires_project_review() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE runs_v1(id TEXT PRIMARY KEY,owner TEXT,state TEXT,payload TEXT,updated INTEGER)").unwrap();
    let owner = r#"["p","agent","old"]"#;
    for id in ["a", "b"] {
        db.execute(
            "INSERT INTO runs_v1 VALUES(?,?,'pending','{}',0)",
            params![id, owner],
        )
        .unwrap();
    }
    begin(&db, "a", owner, "{}").unwrap();
    assert!(begin(&db, "a", owner, "{}").is_err());
    assert!(begin(&db, "b", owner, "{}").is_err());
    assert!(acknowledge(&db, "a", "other", "new").is_err());
    acknowledge(&db, "a", "p", "new").unwrap();
    assert!(acknowledge(&db, "a", "p", "new").is_err());
    begin(&db, "b", owner, "{}").unwrap();
}
