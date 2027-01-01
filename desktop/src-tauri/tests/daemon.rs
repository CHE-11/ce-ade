//! Runs the real daemon with a scripted provider. Each test has a daemon of its own.
#![allow(dead_code)]
#[path = "../src/daemon/mod.rs"]
mod daemon;

use daemon::client::Client;
use daemon::{launch, transport};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(20);

struct Window {
    client: Client,
    events: Receiver<Value>,
}

fn open(home: &Path) -> Window {
    static ENV: std::sync::Once = std::sync::Once::new();
    // SAFETY: runs once, and nothing in these tests reads the environment at the same time.
    ENV.call_once(|| unsafe { std::env::set_var("CE_ADE_DAEMON_FAKE", "1500") });
    let (sender, events) = channel();
    let on_event = move |event: Option<Value>| { if let Some(event) = event { let _ = sender.send(event); } };
    let client = launch::ensure(home, Path::new(env!("CARGO_BIN_EXE_ce-ade")), on_event).unwrap();
    Window { client, events }
}

impl Window {
    fn call(&self, message: Value) -> Result<Value, String> {
        self.client.call(message, WAIT)
    }

    fn follow(&self, after: u64) -> Value {
        self.call(json!({"op": "subscribe", "epoch": self.client.hello().epoch, "after": after})).unwrap()
    }

    fn prompt(&self, home: &Path, chat: &str, turn: &str, script: &str) -> Result<Value, String> {
        self.call(json!({"op": "prompt", "spec": {"chat": chat, "turn": turn, "provider": "fake", "cwd": home, "text": script}}))
    }

    /// Reads events until one matches. Returns everything read.
    fn until(&self, matches: impl Fn(&Value) -> bool) -> Vec<Value> {
        let end = Instant::now() + Duration::from_secs(40);
        let mut seen = Vec::new();
        loop {
            match self.events.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(event) => {
                    seen.push(event);
                    if matches(seen.last().unwrap()) { return seen; }
                }
                Err(_) => panic!("The event never came. Seen: {seen:#?}"),
            }
        }
    }

    fn finish(&self, chat: &str) -> Vec<Value> {
        self.until(|event| event["event"] == "finished" && event["chat"] == chat)
    }
}

fn home() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().canonicalize().unwrap();
    let path = PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\"));
    (dir, path)
}

fn said(events: &[Value], chat: &str) -> String {
    events.iter().filter(|event| event["chat"] == chat && event["event"] == "update")
        .filter_map(|event| event["data"]["content"]["text"].as_str()).collect()
}

fn number(events: &[Value], word: &str) -> u32 {
    let text = events.iter().filter_map(|event| event["data"]["content"]["text"].as_str()).find_map(|text| text.strip_prefix(word));
    text.unwrap_or_else(|| panic!("no {word} in {events:#?}")).trim().parse().unwrap()
}

fn running(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let output = Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).output().unwrap();
        String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
    }
    #[cfg(unix)]
    {
        Command::new("kill").args(["-0", &pid.to_string()]).status().unwrap().success()
    }
}

fn gone(pid: u32) -> bool {
    let end = Instant::now() + Duration::from_secs(10);
    while running(pid) {
        if Instant::now() > end { return false; }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

fn kill(pid: u32, tree: bool) {
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command.args(["/F", "/PID", &pid.to_string()]);
        if tree { command.arg("/T"); }
        assert!(command.output().unwrap().status.success());
    }
    #[cfg(unix)]
    {
        let _ = tree;
        assert!(Command::new("kill").args(["-9", &pid.to_string()]).status().unwrap().success());
    }
}

#[test]
fn a_returning_window_continues_without_gaps_or_repeats() {
    let (_dir, home) = home();
    let first = open(&home);
    first.follow(0);
    first.prompt(&home, "a", "t1", "stream 300").unwrap();
    let mut seen = first.until(|event| event["data"]["content"]["text"] == "20 ");
    let daemon = first.client.hello().pid;
    drop(first);
    std::thread::sleep(Duration::from_millis(300));
    let second = open(&home);
    assert_eq!(second.client.hello().pid, daemon);
    second.follow(seen.last().unwrap()["seq"].as_u64().unwrap());
    seen.extend(second.finish("a"));
    let numbers: Vec<u64> = seen.iter().map(|event| event["seq"].as_u64().unwrap()).collect();
    assert_eq!(numbers, (1..=seen.len() as u64).collect::<Vec<_>>());
    assert_eq!(said(&seen, "a"), (0..300).map(|n| format!("{n} ")).collect::<String>());
    assert_eq!(seen.last().unwrap()["data"]["status"], "done");
    assert_eq!(std::fs::read_to_string(home.join("a.txt")).unwrap(), said(&seen, "a"));
}

/// Stands in for the window in the next test.
#[test]
#[ignore = "started by ending_the_windows_process_tree_leaves_the_turn_running"]
fn window_process() {
    let home = PathBuf::from(std::env::var("DAEMON_TEST_HOME").unwrap());
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "a", "t1", "pid\nstream 600\nsay end").unwrap();
    window.until(|event| event["data"]["content"]["text"] == "5 ");
    std::fs::write(home.join("ready"), "").unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

#[test]
fn ending_the_windows_process_tree_leaves_the_turn_running() {
    let (_dir, home) = home();
    let mut window = Command::new(std::env::current_exe().unwrap()).args(["--exact", "window_process", "--ignored"])
        .env("DAEMON_TEST_HOME", &home).spawn().unwrap();
    let end = Instant::now() + WAIT;
    while !home.join("ready").exists() {
        assert!(Instant::now() < end, "the window did not start");
        std::thread::sleep(Duration::from_millis(20));
    }
    kill(window.id(), true);
    let _ = window.wait();
    let window = open(&home);
    window.follow(0);
    let seen = window.finish("a");
    assert!(said(&seen, "a").ends_with("599 end"), "{}", said(&seen, "a"));
    assert_eq!(seen.last().unwrap()["data"]["status"], "done");
}

#[test]
fn an_approval_waits_for_the_window_and_runs_once() {
    let (_dir, home) = home();
    let first = open(&home);
    first.prompt(&home, "a", "t1", "ask build\nask build\nask deploy\nsay end").unwrap();
    drop(first);
    std::thread::sleep(Duration::from_millis(300));
    let window = open(&home);
    window.follow(0);
    let id = |events: Vec<Value>| events.last().unwrap()["data"]["id"].as_str().unwrap().to_owned();
    let answer = |id: &str, choice: &str| window.call(json!({"op": "permission", "turn": "t1", "request": id, "choice": choice}));
    let build = id(window.until(|event| event["event"] == "permission"));
    assert!(!home.join("ran.txt").exists());
    assert!(answer("permission-0-0", "once").is_err());
    assert!(answer(&build, "sudo").is_err());
    answer(&build, "alwaysProject").unwrap();
    assert!(answer(&build, "once").is_err());
    // The second build follows the saved choice, so the next request is the deployment.
    let deploy = window.until(|event| event["event"] == "permission");
    assert_eq!(deploy.last().unwrap()["data"]["call"]["title"], "deploy");
    answer(&id(deploy), "deny").unwrap();
    let seen = window.finish("a");
    assert!(said(&seen, "a").ends_with("deploy: falseend"));
    assert_eq!(std::fs::read_to_string(home.join("ran.txt")).unwrap(), "build\nbuild\n");
}

#[test]
fn two_observers_can_only_answer_a_replayed_request_once() {
    let (_dir, home) = home();
    let laptop = open(&home);
    laptop.follow(0);
    laptop.prompt(&home, "shared", "t1", "ask verify\nsay done").unwrap();
    let request = laptop.until(|e| e["event"] == "permission").pop().unwrap();
    let phone = open(&home);
    phone.follow(0);
    let replay = phone.until(|e| e["event"] == "permission").pop().unwrap();
    assert_eq!(request["data"]["id"], replay["data"]["id"]);
    let answer = json!({"op":"permission","turn":"t1","request":request["data"]["id"],"choice":"once"});
    let second = answer.clone();
    let other = std::thread::spawn(move || phone.call(second));
    let first = laptop.call(answer);
    assert_ne!(first.is_ok(), other.join().unwrap().is_ok());
    laptop.finish("shared");
    assert_eq!(std::fs::read_to_string(home.join("ran.txt")).unwrap(), "verify\n");
}

#[test]
fn killing_the_daemon_ends_its_agents_and_resends_nothing() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "a", "t1", "pid\nchild\nask build").unwrap();
    let seen = window.until(|event| event["event"] == "permission");
    let (provider, child) = (number(&seen, "pid "), number(&seen, "child "));
    assert!(running(provider) && running(child));
    let old = window.client.hello().clone();
    kill(old.pid, false);
    assert!(gone(provider), "the provider outlived the daemon");
    assert!(gone(child), "the provider's child outlived the daemon");
    assert!(window.call(json!({"op": "status"})).is_err());
    let next = open(&home);
    assert_ne!(next.client.hello().epoch, old.epoch);
    // Numbers from the old daemon are not used on the new one.
    next.call(json!({"op": "subscribe", "epoch": old.epoch, "after": 99})).unwrap();
    assert_eq!(next.call(json!({"op": "status"})).unwrap()["turns"], json!([]));
    assert!(next.events.recv_timeout(Duration::from_millis(500)).is_err());
    assert!(!home.join("ran.txt").exists());
}

#[test]
fn an_agent_cannot_control_the_daemon() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "a", "t1", &format!("intrude {}\nsay end", transport::address(&home, "control"))).unwrap();
    let text = said(&window.finish("a"), "a");
    assert_eq!(text, "{\"error\":\"Agents cannot control ce-ade.\"}end");
}

#[test]
fn an_agents_tool_can_only_ask_in_its_own_chat() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "a", "t1", "tool Which colour?").unwrap();
    window.prompt(&home, "b", "t2", "question Sure?").unwrap();
    let mut asked = std::collections::HashMap::new();
    let mut seen = window.until(|event| event["event"] == "question");
    seen.extend(window.until(|event| event["event"] == "question"));
    for event in seen.iter().filter(|event| event["event"] == "question") {
        asked.insert(event["chat"].as_str().unwrap().to_owned(), event["data"].clone());
    }
    assert_eq!(asked["a"]["body"]["questions"][0]["question"], "Which colour?");
    let answer = |turn: &str, chat: &str, answers: Value| window.call(json!({"op": "question", "turn": turn, "request": asked[chat]["id"], "answers": answers}));
    assert!(answer("t2", "a", json!(["Wrong chat"])).is_err());
    answer("t1", "a", json!(["Teal"])).unwrap();
    answer("t2", "b", Value::Null).unwrap();
    let mut done = window.until(|event| event["event"] == "finished");
    done.extend(window.until(|event| event["event"] == "finished"));
    assert_eq!(said(&done, "a"), "{\"id\":1,\"result\":{\"answers\":[\"Teal\"]}} {\"error\":\"Unknown request.\",\"id\":2}");
    assert_eq!(said(&done, "b"), "answer null");
    // A token that no chat has.
    let mut stream = transport::Stream::connect(&transport::address(&home, "tools")).unwrap();
    use std::io::{BufRead, Write};
    writeln!(stream, "{}", json!({"id": 1, "op": "question", "token": "guess", "body": {}})).unwrap();
    let mut line = String::new();
    std::io::BufReader::new(stream).read_line(&mut line).unwrap();
    assert!(line.contains("No active chat"), "{line}");
}

#[test]
fn one_failing_chat_leaves_the_others_alone() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "good", "g1", "turns\nstream 200").unwrap();
    for (chat, script) in [("crash", "say x\ncrash"), ("panic", "panic")] {
        window.prompt(&home, chat, chat, script).unwrap();
    }
    assert!(window.prompt(&home, "good", "g2", "say no").is_err());
    let mut seen = Vec::new();
    for _ in 0..3 {
        seen.extend(window.until(|event| event["event"] == "finished"));
    }
    let end = |chat: &str| seen.iter().find(|event| event["event"] == "finished" && event["chat"] == chat).unwrap()["data"].clone();
    assert_eq!(end("good")["status"], "done");
    assert!(said(&seen, "good").ends_with("199 "));
    assert_eq!(end("crash")["status"], "error");
    assert!(end("crash")["message"].as_str().unwrap().contains("fake provider crashed"), "{}", end("crash"));
    assert_eq!(end("panic")["status"], "error");
    // A message is never sent twice, and a chat that failed can go on.
    assert!(window.prompt(&home, "good", "g1", "say again").is_err());
    window.prompt(&home, "good", "g3", "turns").unwrap();
    assert_eq!(said(&window.finish("good"), "good"), "turn 2");
    window.prompt(&home, "crash", "c2", "turns").unwrap();
    assert_eq!(said(&window.finish("crash"), "crash"), "turn 1");
}

#[test]
fn stop_works_even_when_the_provider_does_not() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    window.prompt(&home, "a", "t1", "stream 5000").unwrap();
    window.prompt(&home, "b", "t2", "pid\nhang").unwrap();
    window.prompt(&home, "c", "t3", "ask build").unwrap();
    let mut seen = window.until(|event| event["event"] == "permission");
    if !seen.iter().any(|event| event["chat"] == "b" && event["event"] == "update") {
        seen.extend(window.until(|event| event["chat"] == "b" && event["event"] == "update"));
    }
    let stuck = number(&seen, "pid ");
    for turn in ["t1", "t2", "t3"] {
        assert_eq!(window.call(json!({"op": "cancel", "turn": turn})).unwrap()["stopped"], true);
    }
    let mut done = Vec::new();
    for _ in 0..3 {
        done.extend(window.until(|event| event["event"] == "finished"));
    }
    assert!(done.iter().filter(|event| event["event"] == "finished").all(|event| event["data"]["status"] == "cancelled"), "{done:#?}");
    assert!(done.iter().any(|event| event["event"] == "permissionCleared"));
    assert!(gone(stuck), "a stuck provider kept running");
    assert!(!home.join("ran.txt").exists());
}

#[test]
fn an_unused_daemon_leaves_and_a_busy_one_does_not() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    let pid = window.client.hello().pid;
    window.prompt(&home, "a", "t1", "ask build").unwrap();
    window.until(|event| event["event"] == "permission");
    assert!(window.call(json!({"op": "shutdown"})).is_err());
    drop(window);
    std::thread::sleep(Duration::from_secs(3));
    assert!(running(pid), "the daemon left while an agent was waiting");
    let window = open(&home);
    assert_eq!(window.client.hello().pid, pid);
    window.call(json!({"op": "cancel", "turn": "t1"})).unwrap();
    drop(window);
    assert!(gone(pid), "the daemon stayed without work");
    // The next window starts a new one, and "Stop and update" ends it.
    let window = open(&home);
    window.prompt(&home, "a", "t2", "stream 5000").unwrap();
    assert_eq!(window.call(json!({"op": "shutdown", "force": true})).unwrap()["stopping"], 1);
    assert!(gone(window.client.hello().pid));
}

#[test]
fn remote_host_keeps_chats_running_across_desktop_close() {
    let (_dir, home) = home();
    let host = open(&home);
    host.call(json!({"op": "host"})).unwrap();
    host.follow(0);
    let desktop = open(&home);
    assert_eq!(host.client.hello().epoch, desktop.client.hello().epoch);
    desktop.prompt(&home, "shared", "t1", "ask build").unwrap();
    host.until(|event| event["event"] == "permission");
    assert!(desktop.client.stop_on_close(WAIT).unwrap_err().contains("remote computers"));
    drop(desktop);
    host.call(json!({"op": "cancel", "turn": "t1"})).unwrap();
    host.finish("shared");
    host.prompt(&home, "shared", "t2", "say still running").unwrap();
    assert_eq!(said(&host.finish("shared"), "shared"), "still running");
    let pid = host.client.hello().pid;
    drop(host);
    assert!(gone(pid), "the last host connection should release the daemon");
}

#[test]
fn build_versions_ignore_executable_metadata_and_keep_prerelease_tags() {
    assert_eq!(launch::build_version("1.2.3-abc-123"), "1.2.3");
    assert_eq!(launch::build_version("1.2.3-beta-1-abc-123"), "1.2.3-beta-1");
}

#[test]
fn a_daemon_update_stops_only_the_confirmed_daemon_and_its_turns() {
    let (_dir, home) = home();
    let old = open(&home);
    old.follow(0);
    old.prompt(&home, "a", "t1", "ask build").unwrap();
    old.until(|event| event["event"] == "permission");
    old.prompt(&home, "b", "t2", "ask test").unwrap();
    old.until(|event| event["event"] == "permission");
    let epoch = &old.client.hello().epoch;
    assert!(old.client.stop(Some(""), WAIT).is_err());
    assert_eq!(old.call(json!({"op": "status"})).unwrap()["turns"].as_array().unwrap().len(), 2);
    old.client.stop(Some(epoch), WAIT).unwrap();
    assert!(!old.client.alive());
    let next = open(&home);
    assert_ne!(next.client.hello().epoch, *epoch);
    assert!(next.client.stop(Some(epoch), WAIT).is_err());
    assert_eq!(next.call(json!({"op": "status"})).unwrap()["turns"], json!([]));
    assert!(!home.join("ran.txt").exists());
    next.client.stop(None, WAIT).unwrap();
}

#[test]
fn windows_that_open_together_share_one_daemon() {
    let (_dir, home) = home();
    let opened: Vec<_> = (0..4).map(|_| {
        let home = home.clone();
        std::thread::spawn(move || open(&home))
    }).collect();
    let windows: Vec<Window> = opened.into_iter().map(|window| window.join().unwrap()).collect();
    let pids: std::collections::HashSet<u32> = windows.iter().map(|window| window.client.hello().pid).collect();
    assert_eq!(pids.len(), 1);
}

#[test]
fn a_temporary_chat_is_never_saved_and_never_starts_over() {
    let (_dir, home) = home();
    let window = open(&home);
    window.follow(0);
    let send = |chat: &str, turn: &str, unattended: bool, text: &str| window.call(json!({"op": "prompt", "spec": {
        "chat": chat, "turn": turn, "provider": "fake", "cwd": home, "text": text, "temporary": true, "unattended": unattended}}));
    for turn in ["s1", "s2"] {
        send("once-steps", turn, false, "say hello").unwrap();
        assert_eq!(window.finish("once-steps").last().unwrap()["data"]["status"], "done");
    }
    assert!(!home.join("once-steps.txt").exists(), "a temporary chat was saved");
    window.call(json!({"op": "close", "chat": "once-steps"})).unwrap();
    // An unattended one ends by itself. A second turn must not run without the first one's context.
    send("once-worker", "w1", true, "ask rm").unwrap();
    let events = window.finish("once-worker");
    assert!(events.iter().all(|event| event["event"] != "permission"), "{events:#?}");
    assert!(send("once-worker", "w2", true, "say hello").unwrap_err().contains("ended"));
    let status = window.call(json!({"op": "status"})).unwrap();
    assert_eq!((status["open"].as_array().unwrap().len(), status["turns"].as_array().unwrap().len()), (0, 0));
}
