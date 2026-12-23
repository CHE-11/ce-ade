use super::model::{Edge, File, Symbol};
use super::storage::{Store, cache_path};
use std::path::Path;
use std::sync::atomic::AtomicBool;

const SYMBOLS: &[Symbol<'static>] = &[Symbol {
    key: "mod::run",
    name: "run",
    kind: "function",
    start_byte: 0,
    end_byte: 8,
    signature: "fn run()",
    docs: "",
}];

fn file(path: &'static str) -> File<'static> {
    File {
        path,
        hash: [42; 32],
        modified_ms: 123,
        size: 12,
        parser: "rust-v1",
        symbols: SYMBOLS,
        edges: &[],
    }
}

fn link(db: &Store) -> (String, Option<String>) {
    db.connection()
        .query_row("SELECT confidence,dst_path FROM edges", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap()
}

#[test]
fn incremental_imports_survive_reopen_deletion_and_ambiguity() {
    use super::indexer::reconcile;
    let root = Path::new("target").join(format!("inventory-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let cache = root.join("cache.sqlite");
    let cancel = AtomicBool::new(false);
    let mut db = Store::connect(&cache).unwrap();
    let source = "import { run } from './β';";
    std::fs::write(root.join("a.ts"), source).unwrap();
    std::fs::write(root.join("β.ts"), "export function run() {}").unwrap();
    let both = vec!["a.ts".to_owned(), "β.ts".to_owned()];
    assert_eq!(
        reconcile(&mut db, &root, both.clone(), None, &cancel).unwrap(),
        1
    );
    assert_eq!(link(&db), ("inferred".into(), Some("β.ts".into())));
    drop(db);
    let mut db = Store::connect(&cache).unwrap();
    assert_eq!(
        reconcile(&mut db, &root, both.clone(), None, &cancel).unwrap(),
        1
    );
    let changed = ["β.ts".to_owned()].into();
    std::fs::write(root.join("β.ts"), "export function run() { return 2 }").unwrap();
    assert_eq!(
        reconcile(&mut db, &root, both.clone(), Some(&changed), &cancel).unwrap(),
        2
    );
    assert_eq!(
        reconcile(&mut db, &root, both.clone(), Some(&changed), &cancel).unwrap(),
        2
    );
    std::fs::write(root.join("β.js"), "").unwrap();
    let mut three = both.clone();
    three.push("β.js".into());
    reconcile(&mut db, &root, three, None, &cancel).unwrap();
    assert_eq!(link(&db).0, "ambiguous");
    reconcile(&mut db, &root, vec!["a.ts".into()], None, &cancel).unwrap();
    assert_eq!(link(&db).0, "unresolved");
    reconcile(&mut db, &root, both, None, &cancel).unwrap();
    assert_eq!(link(&db).0, "inferred");
    drop(db);
    for name in ["a.ts", "β.ts", "β.js", "cache.sqlite"] {
        std::fs::remove_file(root.join(name)).unwrap();
    }
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn canonical_cache_keys_isolate_worktrees() {
    let dir = Path::new(".");
    let key = cache_path(dir, dir).unwrap();
    assert_eq!(key, cache_path(dir, Path::new("./src/..")).unwrap());
    assert_ne!(key, cache_path(dir, Path::new("src")).unwrap());
}

#[test]
fn migrate_v1_preserves_generation_and_rejects_future_schema() {
    let path = Path::new("target").join(format!("migration-{}.sqlite", uuid::Uuid::new_v4()));
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(super::storage::SCHEMA).unwrap();
    db.execute_batch("UPDATE state SET generation=23").unwrap();
    drop(db);
    let store = Store::recover(&path).unwrap();
    assert_eq!(store.generation().unwrap(), 23);
    store
        .connection()
        .prepare("SELECT site_start,site_end FROM edges")
        .unwrap();
    store
        .connection()
        .execute_batch("PRAGMA user_version=99")
        .unwrap();
    drop(store);
    let before = std::fs::read(&path).unwrap();
    assert!(Store::recover(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn quarantine_corrupt_cache_once_and_reopen() {
    let dir = Path::new("target").join(format!("recovery-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("cache.sqlite");
    let corrupt = [17u8; 1024];
    std::fs::write(&path, corrupt).unwrap();
    for _ in 0..2 {
        assert_eq!(Store::recover(&path).unwrap().generation().unwrap(), 0);
    }
    let entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|f| f.unwrap().path())
        .collect();
    assert_eq!(entries.len(), 2);
    for entry in entries {
        if entry != path {
            assert_eq!(std::fs::read(&entry).unwrap(), corrupt);
        }
        std::fs::remove_file(entry).unwrap();
    }
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn reopen_reuse_invalidate_and_rebuild() {
    let path = std::env::current_dir()
        .unwrap()
        .join(format!("target/code-graph-{}.sqlite", uuid::Uuid::new_v4()));
    let cancel = AtomicBool::new(false);
    let mut a = file("a.rs");
    a.edges = &[Edge {
        site: Some((3, 6)),
        source: "mod::run",
        relation: "CALLS",
        spelling: "run",
        target: Some(("β.rs", "mod::run")),
        confidence: "exact",
    }];
    let mut db = Store::connect(&path).unwrap();
    db.publish(0, false, &[], &[a, file("β.rs")], &cancel)
        .unwrap();
    drop(db);
    let mut db = Store::connect(&path).unwrap();
    assert_eq!(db.generation().unwrap(), 1);
    assert!(db.reusable("a.rs", &[42; 32], "rust-v1").unwrap());
    assert!(!db.reusable("a.rs", &[41; 32], "rust-v1").unwrap());
    assert!(!db.reusable("a.rs", &[42; 32], "rust-v2").unwrap());
    assert_eq!(link(&db), ("exact".into(), Some("β.rs".into())));
    db.publish(1, false, &[], &[file("β.rs")], &cancel).unwrap();
    assert_eq!(link(&db).0, "exact");
    db.publish(2, false, &["β.rs"], &[], &cancel).unwrap();
    assert_eq!(link(&db), ("unresolved".into(), None));
    db.publish(3, true, &[], &[file("c.rs")], &cancel).unwrap();
    assert!(!db.reusable("a.rs", &[42; 32], "rust-v1").unwrap());
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn failed_rebuild_cancel_and_stale_writer_preserve_snapshot() {
    let mut db = Store::connect(Path::new(":memory:")).unwrap();
    let active = AtomicBool::new(false);
    db.publish(0, false, &[], &[file("a")], &active).unwrap();
    let mut invalid = file("b");
    invalid.size = 1;
    assert!(db.publish(1, true, &[], &[invalid], &active).is_err());
    assert!(db.publish(0, true, &[], &[], &active).is_err());
    assert!(
        db.publish(1, true, &[], &[], &AtomicBool::new(true))
            .is_err()
    );
    assert_eq!(db.generation().unwrap(), 1);
    assert!(db.reusable("a", &[42; 32], "rust-v1").unwrap());
}
