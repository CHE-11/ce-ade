//! Run the connector suite independently of the desktop/WebView loader.
#![allow(dead_code)]
use serde_json::json;
#[path = "../src/agent_ignore.rs"]
mod agent_ignore;
#[allow(dead_code)]
#[path = "../src/ignore_files.rs"]
mod ignore_files;
// Exercise the production graph storage, parser, scheduler and query engine
// without starting a desktop watcher or accessing the app settings directory.
#[path = "../src/code_graph/mod.rs"]
mod code_graph;
#[test]
fn graph_unwatched_projects_are_waiting() {
    let status:code_graph::Status=code_graph::Service::default().status(std::path::Path::new("."));
    assert_eq!(status.state,"waiting");
    assert_eq!(status.generation,None);
}
mod index {
    use std::{path::Path,collections::BTreeSet};
    pub struct Inventory { pub ready:bool, pub truncated:bool }
    pub fn project_key(p:&Path)->String {p.to_string_lossy().into_owned()}
    pub fn index_status(_: &Path)->Inventory {Inventory{ready:false,truncated:false}}
    pub fn index_project(_: &tauri::AppHandle,_:&Path)->Result<(),()> {unreachable!()}
    pub fn graph_inventory(_: &Path,_:Option<&BTreeSet<String>>)->Option<Vec<String>> {unreachable!()}
}
mod app_settings {
    pub fn profile() -> &'static str { "ce-ade-codemode-test" }
    pub struct Settings {pub agents:Agents}
    pub struct Agents {pub code_graph:bool}
    pub fn app_settings(_: &tauri::AppHandle)->Result<Settings,()>{unreachable!()}
}
#[path = "../src/git/command.rs"]
pub mod command;
#[path = "../src/git/sync_token.rs"]
mod sync_token;
#[path = "../src/files.rs"]
mod files;
#[path = "../src/fs_edit.rs"]
mod fs_edit;
mod git {
    pub use super::command;
}
#[path = "../src/codemode/config.rs"]
mod config;
#[path = "../src/codemode/sessions.rs"]
mod sessions;
#[path = "../src/codemode/safety.rs"]
mod safety;
use config::Mode;
#[path = "../src/codemode/changes.rs"]
mod changes;
#[path = "../src/codemode/tests.rs"]
mod codemode;
#[path = "../src/codemode/project.rs"]
mod project;

#[path = "../src/codemode/executor.rs"]
mod executor;
#[test]
fn codemode_warm_worker_fresh_context() {
    let mut slot = None;
    let mut run =
        |code: &str| executor::execute_in(&mut slot, code, &|| Ok(()), |_| unreachable!());
    run("async()=>{globalThis.previous=123}").unwrap();
    let mut ms = Vec::new();
    for _ in 0..10 {
        let start = std::time::Instant::now();
        assert_eq!(run("async()=>typeof previous").unwrap(), json!("undefined"));
        ms.push(start.elapsed().as_micros());
    }
    ms.sort();
    eprintln!("Warm worker microseconds {ms:?}");
}
#[test]
fn codemode_worker_and_real_connector() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .canonicalize()
        .unwrap();
    let check = || Ok(());
    let result = executor::execute(
        r#"async () => {
          const list = await project.list("src/codemode");
          const paths = list.items.filter(x=>x.path.endsWith("worker.js")).map(x=>x.path);
          const files = await project.readMany(paths);
          return [files[0].lines.length>0, typeof process, typeof fetch, typeof require];
        }"#,
        &check,
        |v| project::call(Mode::ReadOnly, &root, v, &check),
    )
    .unwrap();
    assert_eq!(result, json!([true, "undefined", "undefined", "undefined"]));
    let start = std::time::Instant::now();
    let result = executor::execute(
        "async()=>{while(true){}}",
        &|| {
            if start.elapsed().as_millis() > 300 {
                Err("cancelled".into())
            } else {
                Ok(())
            }
        },
        |_| unreachable!(),
    );
    assert_eq!(result.unwrap_err(), "cancelled");
    assert!(start.elapsed().as_secs() < 5);
}
#[test]
fn codemode_worker_memory_and_aggregate_limits() {
    let mut slot = None;
    for code in [
        "async()=>new ArrayBuffer(128*1024*1024)",
        "async()=>project.read('x'.repeat(66000))",
        "async()=>{for(let n=0;n<10;n++) await project.list()}",
    ] {
        let result = executor::execute_in(&mut slot, code, &|| Ok(()), |_| Ok(json!("x".repeat(1024*1024))));
        assert!(result.is_err(), "{code}");
        assert!(slot.is_none());
    }
    assert_eq!(executor::execute_in(&mut slot, "async()=>42", &|| Ok(()), |_| unreachable!()).unwrap(), json!(42));
}
#[test]
fn codemode_worker_limits_and_timing() {
    let run = |code: &str| executor::execute(code, &|| Ok(()), |_| Ok(json!(true)));
    assert!(run("async()=> 'a'.repeat(70000)").is_err());
    assert!(run("async()=>{for(let i=0;i<101;i++)await project.list()}").is_err());
    let mut ms = Vec::new();
    for _ in 0..10 {
        let start = std::time::Instant::now();
        assert_eq!(run("async()=>42").unwrap(), json!(42));
        ms.push(start.elapsed().as_millis());
    }
    ms.sort();
    eprintln!("Worker elapsed milliseconds {ms:?}");
}
