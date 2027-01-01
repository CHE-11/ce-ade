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
        .query_row("SELECT confidence,dst_path FROM edges WHERE relation IN ('IMPORTS','CALLS') ORDER BY relation='IMPORTS' DESC", [], |r| {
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

#[test]
fn declarations_and_calls_have_scopes_and_real_sites() {
    for ext in ["js", "jsx", "ts", "tsx", "mjs", "mts", "cjs", "cts"] {
        let text = "// function ghost() {}\nconst s = 'class Fake {}';\nimport {\n run as start\n} from './worker';\nexport class A { go(){start()} } class B { go(){} }";
        let parsed = super::parser::parse(&format!("file.{ext}"), text).unwrap();
        assert!(
            !parsed
                .symbols
                .iter()
                .any(|s| matches!(s.name.as_str(), "ghost" | "Fake"))
        );
        let methods: Vec<_> = parsed.symbols.iter().filter(|s| s.name == "go").collect();
        assert_eq!(methods.len(), 2);
        assert_ne!(methods[0].key, methods[1].key);
        assert!(parsed.edges.iter().any(|e| e.relation == "CALLS"
            && e.source == methods[0].key
            && e.spelling == "run"
            && &text[e.start..e.end] == "start"));
    }
    let p = super::parser::parse(
        "lib.rs",
        "pub struct AppSettings; impl AppSettings { pub fn watch_project() { run();",
    )
    .unwrap();
    assert!(
        p.symbols
            .iter()
            .any(|s| s.key.contains("impl:AppSettings") && s.name == "watch_project")
    );
}

#[test]
fn bounded_queries_recheck_access_and_content() {
    let dir = Path::new("target").join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let a = "import {run as start} from '@/b.js';\nfunction main(){start()}\nfunction invoke(obj){obj.start();obj.stop()}";
    let b = "import './a';\nexport function run(){}\nclass A { start(){} stop(){} } class B { stop(){} }";
    for (name, data) in [
        ("src/a.ts", a),
        ("src/b.ts", b),
        ("src/barrel.ts", "export {run as execute} from './b';"),
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}"#,
        ),
    ] {
        std::fs::write(dir.join(name), data).unwrap();
    }
    let mut db = Store::connect(Path::new(":memory:")).unwrap();
    super::indexer::reconcile(
        &mut db,
        &dir,
        vec!["src/a.ts".into(), "src/b.ts".into(), "src/barrel.ts".into()],
        None,
        &AtomicBool::new(false),
    )
    .unwrap();
    use super::panel::{Request, execute};
    let panel = |r: Request| execute(db.connection(), &r, |p| {
        std::fs::read_to_string(dir.join(p)).map_err(|e| e.to_string())
    }).unwrap();
    let request = Request { op:"search".into(), term:"run".into(), ..Default::default() };
    let items = panel(Request { op:"search".into(), term:"run".into(), kind:"function".into(), ..Default::default() });
    let run = &items["items"][0];
    assert_eq!(run["path"], "src/b.ts");
    assert_eq!(run["line"], 2);
    let located = panel(Request {
        op: "location".into(), path: "src/b.ts".into(),
        id: run["id"].as_str().unwrap().into(), ..Default::default()
    });
    assert_eq!(&located["items"][0], run);
    let ambiguous = panel(Request {
        op: "search".into(), term: "stop".into(), kind: "method".into(), ..Default::default()
    });
    let methods = ambiguous["items"].as_array().unwrap();
    assert_eq!(methods.len(), 2);
    assert_ne!(methods[0]["id"], methods[1]["id"]);
    // A declaration has a known owner even when receiver calls remain ambiguous.
    for method in methods {
        let owners = panel(Request {
            op: "links".into(), path: "src/b.ts".into(),
            id: method["id"].as_str().unwrap().into(),
            direction: "in".into(), relation: "DECLARES".into(), ..Default::default()
        });
        assert_eq!(owners["links"].as_array().unwrap().len(), 1);
        let edge = &owners["links"][0];
        assert_eq!(&edge["target"], method);
        assert_eq!(edge["confidence"], "exact");
        assert_eq!(edge["column"], method["column"]);
        assert_eq!(edge["source"]["kind"], "class");
    }
    let calls = panel(Request {
        op:"links".into(), path:"src/b.ts".into(), id:methods[0]["id"].as_str().unwrap().into(),
        direction:"in".into(), relation:"CALLS".into(), ..Default::default()
    });
    let dynamic = &calls["links"][0];
    assert_eq!(dynamic["confidence"], "ambiguous");
    assert!(dynamic["target"].is_null());
    assert_eq!(dynamic["candidates"].as_array().unwrap().len(), 2);
    let incoming = panel(Request {
        op:"links".into(), path:"src/b.ts".into(), id:run["id"].as_str().unwrap().into(),
        direction:"in".into(), relation:"CALLS".into(), ..Default::default()
    });
    assert_eq!(incoming["links"][0]["source"]["name"], "main");
    let outgoing = panel(Request { op:"links".into(), path:"src/a.ts".into(),
        id:"@file".into(), relation:"IMPORTS".into(), ..Default::default() });
    assert_eq!(outgoing["links"][0]["target"]["path"], "src/b.ts");
    let stats = panel(Request { op:"statistics".into(), ..Default::default() });
    assert!(stats["stats"]["Kinds"]["function"].as_i64().unwrap() >= 2);
    let denied = execute(db.connection(), &request, |_| Err("restricted".into())).unwrap();
    assert_eq!(denied["stale"], true);
    assert_eq!(denied["items"].as_array().unwrap().len(), 0);
    let search = |op, key| {
        super::query::search(db.connection(), op, key, 24, 3, &|| Ok(()), |p| {
            std::fs::read_to_string(dir.join(p)).map_err(|e| e.to_string())
        })
        .unwrap()
    };
    assert_eq!(
        search("dependencies", "src/a.ts")["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let dependents=search("dependents","src/b.ts");
    for expected in ["src/a.ts","src/barrel.ts"] {
        assert!(dependents["items"].as_array().unwrap().iter().any(|item|item["path"]==expected));
    }
    assert_eq!(search("callers", "run")["items"][0]["line"], 2);
    assert_eq!(search("callers", "run")["items"].as_array().unwrap().len(), 1);
    let dynamic = search("callers", "start");
    assert_eq!(dynamic["items"][0]["name"], "invoke");
    assert_eq!(dynamic["items"][0]["confidence"], "unresolved");
    assert!(dynamic["items"][0]["target"].is_null());
    let duplicate = search("callers", "stop");
    assert_eq!(duplicate["items"][0]["confidence"], "ambiguous");
    assert!(duplicate["items"][0]["target"].is_null());
    assert_eq!(
        search("callers", "run")["items"][0]["confidence"],
        "inferred"
    );
    assert_eq!(search("definition", "run")["items"][0]["name"], "run");
    assert_eq!(search("definition", "execute")["items"][0]["name"], "run");
    assert_eq!(search("callees", "main")["items"][0]["spelling"], "run");
    let hidden = super::query::search(db.connection(), "context", "run", 8, 1, &|| Ok(()), |_| {
        Err("restricted".into())
    })
    .unwrap();
    assert_eq!(hidden["items"], serde_json::json!([]));
    std::fs::write(dir.join("src/b.ts"), "").unwrap();
    assert_eq!(search("definition", "run")["stale"], true);
    std::fs::create_dir_all(dir.join(".ce-ade/ignore")).unwrap();
    std::fs::write(dir.join(crate::agent_ignore::RULES), "src/a.ts\n").unwrap();
    std::fs::rename(dir.join("src/b.ts"), dir.join("src/moved.ts")).unwrap();
    super::indexer::reconcile(
        &mut db,
        &dir,
        vec!["src/a.ts".into(), "src/moved.ts".into()],
        None,
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(
        db.connection()
            .query_row("SELECT path FROM files", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "src/moved.ts"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn interrupted_batches_never_publish_to_concurrent_reader() {
    let path = Path::new("target").join(format!("{}.sqlite", uuid::Uuid::new_v4()));
    let db = Store::connect(&path).unwrap();
    let other = Store::connect(&path).unwrap();
    let cancel = AtomicBool::new(false);
    let tx = db.connection().unchecked_transaction().unwrap();
    db.apply_batch(0, false, &[], &[file("first")], &cancel)
        .unwrap();
    assert_eq!(other.generation().unwrap(), 0);
    cancel.store(true, std::sync::atomic::Ordering::Release);
    assert!(
        db.apply_batch(1, false, &[], &[file("second")], &cancel)
            .is_err()
    );
    drop(tx);
    assert_eq!(db.generation().unwrap(), 0);
    drop(other);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn repository_declarations_are_reachable() {
    for (path, name) in [
        ("agents.rs", "mcp_args"),
        ("watcher.rs", "watch_project"),
        ("app_settings.rs", "AppSettings"),
    ] {
        let text = std::fs::read_to_string(Path::new("src").join(path)).unwrap();
        let parsed = super::parser::parse(path, &text).unwrap();
        assert!(
            parsed.symbols.iter().any(|s| s.name == name),
            "{name} missing from {} symbols",
            parsed.symbols.len()
        );
    }
}

#[test]
#[ignore = "explicit scripted performance comparison"]
fn graph_benchmark() {
    use serde_json::{Value, json};
    use std::{
        io::Write,
        process::{Command, Stdio},
        time::Instant,
    };
    let root = Path::new("../..").canonicalize().unwrap();
    let node = |mode: &str| {
        let mut cmd = Command::new("node");
        cmd.current_dir(&root)
            .args(["scripts/code-graph-benchmark.mjs", mode]);
        cmd
    };
    let inventory = node("--inventory").output().unwrap();
    assert!(
        inventory.status.success(),
        "{}",
        String::from_utf8_lossy(&inventory.stderr)
    );
    let inventory: Value = serde_json::from_slice(&inventory.stdout).unwrap();
    let paths: Vec<String> = serde_json::from_value(inventory["files"].clone()).unwrap();
    let path = Path::new("target").join(format!("benchmark-{}.sqlite", uuid::Uuid::new_v4()));
    let mut db = Store::connect(&path).unwrap();
    let cancel = AtomicBool::new(false);
    for mode in ["initial", "warm", "unchanged event"] {
        let start = Instant::now();
        let changed = (mode == "unchanged event").then(|| [paths[0].clone()].into());
        let selected = if changed.is_some() {
            vec![paths[0].clone()]
        } else {
            paths.clone()
        };
        super::indexer::reconcile(&mut db, &root, selected, changed.as_ref(), &cancel).unwrap();
        eprintln!("{mode} {:?}", start.elapsed());
    }
    let mut replies = json!({});
    for (id, requests) in [
        ("definition", vec![("definition", "indexProject")]),
        (
            "ipc",
            vec![
                ("context", "indexProject"),
                ("context", "index_project"),
                ("references", "index_project"),
            ],
        ),
        ("callers", vec![("callers", "apply_watcher_changes")]),
        (
            "types",
            vec![("definition", "IndexStatus"), ("references", "IndexStatus")],
        ),
        (
            "permissions",
            vec![
                ("definition", "agent_permissions"),
                ("references", "agent_permissions"),
                ("definition", "auto_decision"),
            ],
        ),
        ("mcp", vec![("definition", "mcp_args")]),
        (
            "tests",
            vec![
                ("symbols", "cancelled_index_walk*"),
                ("symbols", "invalidation_*"),
                ("symbols", "non_structural_*"),
                ("symbols", "the_walk_*"),
                ("symbols", "project_index_*"),
            ],
        ),
    ] {
        let start = Instant::now();
        let results: Vec<_> = requests
            .into_iter()
            .map(|(op, key)| {
                super::query::search(db.connection(), op, key, 64, 1, &|| Ok(()), |p| {
                    if !paths.iter().any(|v| v == p) {
                        return Err("Outside inventory".into());
                    }
                    std::fs::read_to_string(root.join(p)).map_err(|e| e.to_string())
                })
                .unwrap()
            })
            .collect();
        eprintln!("{id} query {:?}", start.elapsed());
        replies[id] = json!(results);
    }
    drop(db);
    eprintln!("Database {} bytes", path.metadata().unwrap().len());
    std::fs::remove_file(path).unwrap();
    let mut child = node("--graph")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(
            json!({"digest":inventory["digest"],"replies":replies})
                .to_string()
                .as_bytes(),
        )
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    eprintln!("digest {}", report["digest"]);
    for task in report["results"].as_array().unwrap() {
        eprintln!("{task}");
    }
    assert!(
        report["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|task| task["graph"]["complete"] == true)
    );
}
