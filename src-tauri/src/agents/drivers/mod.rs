//! One driver per provider protocol. Each turns the provider's messages into the ACP updates that
//! the chat already shows, and its approval requests into the tool calls that `access` checks.
//!
//! A request that a driver cannot fully read must stay unclear. `access` refuses what it does not
//! know, so a driver never guesses a smaller operation from a larger one.
use crate::daemon::process::Process;
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

pub(super) mod acp;
mod antigravity;
pub(super) mod claude;
pub(super) mod codex;
pub(crate) mod grok;
pub(super) mod pi;

/// Tool output beyond this is not shown or saved.
const OUTPUT_LIMIT: usize = 64 * 1024;
const REQUEST_WAIT: Duration = Duration::from_secs(60);

/// The connection to a provider. Tests replace the process with a recorded conversation.
pub(super) trait Wire: Send {
    fn send(&self, message: &Value) -> Result<(), String>;
    fn receive(&mut self, wait: Duration) -> Result<Option<Value>, String>;
    fn alive(&mut self) -> bool;
}

impl Wire for Process {
    fn send(&self, message: &Value) -> Result<(), String> {
        Process::send(self, message)
    }
    fn receive(&mut self, wait: Duration) -> Result<Option<Value>, String> {
        Process::receive(self, wait)
    }
    fn alive(&mut self) -> bool {
        Process::alive(self)
    }
}

/// A file that exists only while the process that reads it runs. MCP settings can contain keys.
pub(super) struct Secret(pub PathBuf);

impl Secret {
    fn write(folder: &Path, name: &str, extension: &str, text: &str) -> Result<Self, String> {
        let failed = |error: std::io::Error| format!("Could not prepare the agent's tools: {error}");
        std::fs::create_dir_all(folder).map_err(failed)?;
        let file = Self(folder.join(format!("{name}-{}.{extension}", uuid::Uuid::new_v4())));
        std::fs::write(&file.0, text).map_err(failed)?;
        Ok(file)
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// JSON-RPC where both sides send requests. Codex leaves out the version field.
pub(super) struct Rpc<W> {
    pub wire: W,
    version: bool,
    next: u64,
    /// Arrived while `call` waited for its own reply.
    early: VecDeque<Value>,
}

impl<W: Wire> Rpc<W> {
    pub fn new(wire: W, version: bool) -> Self {
        Self { wire, version, next: 0, early: VecDeque::new() }
    }

    fn write(&self, mut message: Value) -> Result<(), String> {
        if self.version {
            message["jsonrpc"] = json!("2.0");
        }
        self.wire.send(&message)
    }

    /// Sends a request and returns its ID.
    pub fn begin(&mut self, method: &str, params: Value) -> Result<u64, String> {
        self.next += 1;
        self.write(json!({"id": self.next, "method": method, "params": params}))?;
        Ok(self.next)
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write(json!({"method": method, "params": params}))
    }

    pub fn reply(&self, id: &Value, result: Value) -> Result<(), String> {
        self.write(json!({"id": id, "result": result}))
    }

    pub fn refuse(&self, id: &Value) -> Result<(), String> {
        self.write(json!({"id": id, "error": {"code": -32601, "message": "ce-ade does not support this request."}}))
    }

    pub fn receive(&mut self, wait: Duration) -> Result<Option<Value>, String> {
        match self.early.pop_front() {
            Some(message) => Ok(Some(message)),
            None => self.wire.receive(wait),
        }
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.begin(method, params)?;
        let end = Instant::now() + REQUEST_WAIT;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!("The agent did not answer {method} in time."));
            }
            let Some(mut message) = self.wire.receive(left)? else { continue };
            // Both sides number their own requests. Only a message without a method is a reply.
            if message.get("method").is_some() || message["id"] != id {
                self.early.push_back(message);
                continue;
            }
            return match message.get("error").filter(|error| !error.is_null()) {
                Some(error) => Err(error_text(error)),
                None => Ok(message["result"].take()),
            };
        }
    }
}

/// What went wrong. Some agents say it only in `data`.
pub(super) fn error_text(error: &Value) -> String {
    let message = error["message"].as_str().map_or_else(|| error.to_string(), str::to_owned);
    let more = [&error["data"], &error["data"]["message"], &error["data"]["details"]].into_iter().find_map(Value::as_str);
    more.map_or(message.clone(), |more| format!("{message}: {more}"))
}

/// A string for each JSON-RPC ID, so the number 1 and the text "1" stay different.
pub(super) fn id_key(id: &Value) -> String {
    id.to_string()
}

/// Settings of an agent that started ce-ade must not reach the agents that ce-ade starts.
pub(super) fn clean_env(command: &mut Command) {
    const PREFIXES: [&str; 6] = [
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_SESSION",
        "CLAUDE_CODE_SSE",
        "CLAUDE_CODE_CHILD",
        "CLAUDE_AGENT_SDK",
        "CE_ADE_",
    ];
    for (name, _) in std::env::vars_os() {
        let upper = name.to_string_lossy().to_ascii_uppercase();
        if matches!(
            upper.as_str(),
            "CLAUDECODE"
                | "ELECTRON_RUN_AS_NODE"
                | "OPENCODE_CONFIG_CONTENT"
                | "OPENCODE_SERVER_PASSWORD"
                | "OPENCODE_SERVER_USERNAME"
        ) || PREFIXES.iter().any(|prefix| upper.starts_with(prefix))
        {
            command.env_remove(&name);
        }
    }
}

/// `program` in the chat's folder, with the arguments passed separately.
pub(super) fn launch(program: Option<PathBuf>, name: &str, args: &[&str], cwd: &str) -> Result<Command, String> {
    let program = program.ok_or_else(|| format!("ce-ade could not find {name}. Install it, then try again."))?;
    let mut command = crate::agent_cli::cli_command(&program, args);
    command.current_dir(cwd);
    // A provider's own tools, such as `node`, can sit beside it and nowhere on PATH.
    if let Some(folder) = program.parent().filter(|folder| folder.is_absolute()) {
        let path = std::env::var_os("PATH").unwrap_or_default();
        if let Ok(path) = std::env::join_paths(std::iter::once(folder.to_path_buf()).chain(std::env::split_paths(&path))) {
            command.env("PATH", path);
        }
    }
    clean_env(&mut command);
    Ok(command)
}

pub(super) fn say(kind: &str, text: &str) -> Value {
    json!({"sessionUpdate": kind, "content": {"type": "text", "text": text}})
}

pub(super) fn clip(text: &str) -> String {
    if text.len() <= OUTPUT_LIMIT {
        return text.to_owned();
    }
    let end = (0..=OUTPUT_LIMIT).rev().find(|end| text.is_char_boundary(*end)).unwrap_or(0);
    format!("{}\n…", &text[..end])
}

/// MCP content blocks as plain text. Anything else as JSON.
pub(super) fn plain(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Array(blocks) if !blocks.is_empty() && blocks.iter().all(|block| block["text"].is_string()) =>
            blocks.iter().filter_map(|block| block["text"].as_str()).collect::<Vec<_>>().join("\n"),
        Value::Object(map) if map.get("content").is_some_and(Value::is_array) => plain(&map["content"]),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}

/// Keep image blocks out of the clipped text, including text that follows a screenshot.
pub(super) fn tool_content(result: &Value) -> Option<Value> {
    let blocks = result["content"].as_array().or_else(|| result.as_array());
    let Some(blocks) = blocks.filter(|blocks| blocks.iter().any(super::tool_images::is_image)) else {
        return content(Vec::new(), &plain(result));
    };
    let mut images = Vec::new();
    let mut text = Vec::new();
    for block in blocks {
        if super::tool_images::is_image(block) {
            images.push(json!({"type": "content", "content": block}));
        } else {
            text.push(plain(block.get("text").unwrap_or(block)));
        }
    }
    content(images, &text.join("\n"))
}

/// Tool content for the chat: the diffs, then the output.
pub(super) fn content(diffs: Vec<Value>, output: &str) -> Option<Value> {
    let mut blocks = diffs;
    if !output.is_empty() {
        blocks.push(json!({"type": "content", "content": {"type": "text", "text": clip(output)}}));
    }
    (!blocks.is_empty()).then(|| Value::Array(blocks))
}

pub(super) fn diff(path: &str, old: &str, new: &str) -> Value {
    json!({"type": "diff", "path": path, "oldText": old, "newText": new})
}

/// The two sides of a unified diff for one file. A new file can come as plain text without hunks.
pub(super) fn diff_sides(text: &str) -> Option<(String, String)> {
    let (mut old, mut new, mut hunks) = (Vec::new(), Vec::new(), 0);
    for line in text.lines() {
        if line.starts_with("@@") {
            // Unchanged lines between two hunks are not in the diff.
            if hunks > 0 {
                old.push("…");
                new.push("…");
            }
            hunks += 1;
        } else if hunks > 0 {
            match line.as_bytes().first() {
                Some(b'-') => old.push(&line[1..]),
                Some(b'+') => new.push(&line[1..]),
                Some(b' ') => { old.push(&line[1..]); new.push(&line[1..]); }
                _ => {}
            }
        }
    }
    (hunks > 0).then(|| (old.join("\n"), new.join("\n")))
}

/// The one file these names mean. A list, which `access` refuses, when they mean several or none.
pub(super) fn one_path<'a>(names: impl IntoIterator<Item = &'a str>, cwd: &str) -> Value {
    let mut paths: Vec<String> = Vec::new();
    for name in names {
        if name.is_empty() {
            return json!([]);
        }
        let path = Path::new(cwd).join(name).display().to_string();
        let same = |known: &String| if cfg!(windows) { known.replace('/', "\\").eq_ignore_ascii_case(&path.replace('/', "\\")) } else { *known == path };
        if !paths.iter().any(same) {
            paths.push(path);
        }
    }
    if paths.len() == 1 { json!(paths[0]) } else { json!(paths) }
}

/// ACP's `[{name, value}]` as an object.
pub(super) fn pairs(list: &Value) -> Map<String, Value> {
    list.as_array().into_iter().flatten()
        .filter_map(|pair| Some((pair["name"].as_str()?.to_owned(), pair["value"].clone()))).collect()
}

/// `base` with `more` on top. A name in both comes from `more`, so a model's argument cannot replace it.
pub(super) fn with(base: &Value, more: Value) -> Value {
    let mut all = base.as_object().cloned().unwrap_or_default();
    all.extend(more.as_object().cloned().unwrap_or_default());
    Value::Object(all)
}

#[cfg(test)]
pub(super) mod script {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A recorded conversation. Each entry answers the next request that the driver sends.
    #[derive(Clone, Default)]
    pub struct Script {
        pub sent: Arc<Mutex<Vec<Value>>>,
        pub inbox: Arc<Mutex<VecDeque<Value>>>,
        pub replies: Arc<Mutex<VecDeque<Value>>>,
    }

    impl Script {
        /// `replies` are results for the driver's own requests, in order. `{"rpcError": ...}` is a refusal.
        pub fn new(replies: impl IntoIterator<Item = Value>) -> Self {
            Self { replies: Arc::new(Mutex::new(replies.into_iter().collect())), ..Default::default() }
        }
        pub fn push(&self, messages: impl IntoIterator<Item = Value>) {
            self.inbox.lock().unwrap().extend(messages);
        }
        pub fn last(&self) -> Value {
            self.sent.lock().unwrap().last().cloned().unwrap()
        }
    }

    impl Wire for Script {
        fn send(&self, message: &Value) -> Result<(), String> {
            self.sent.lock().unwrap().push(message.clone());
            if message.get("method").is_some() && message.get("id").is_some()
                && let Some(result) = self.replies.lock().unwrap().pop_front()
            {
                let key = if result["rpcError"].is_object() { "error" } else { "result" };
                let body = if key == "error" { result["rpcError"].clone() } else { result };
                self.push([json!({"id": message["id"], key: body})]);
            }
            Ok(())
        }
        fn receive(&mut self, _wait: Duration) -> Result<Option<Value>, String> {
            Ok(self.inbox.lock().unwrap().pop_front())
        }
        fn alive(&mut self) -> bool {
            true
        }
    }
}

#[test]
fn unclear_paths_stay_a_list() {
    let cwd = if cfg!(windows) { "C:\\repo" } else { "/repo" };
    assert!(one_path(["src/a.rs", "src/a.rs"], cwd).is_string());
    assert!(one_path(["src/a.rs", "../b.rs"], cwd).is_array());
    assert!(one_path(["src/a.rs", ""], cwd).is_array());
    assert!(one_path([], cwd).is_array());
    assert_eq!(with(&json!({"name": "ask_question", "x": 1}), json!({"name": "mail.send"})), json!({"name": "mail.send", "x": 1}));
}

#[test]
fn a_diff_splits_into_both_sides() {
    let sides = diff_sides("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n-x\n+y").unwrap();
    assert_eq!(sides, ("a\nb\n…\nx".into(), "a\nc\n…\ny".into()));
    assert!(diff_sides("plain text").is_none());
    let long = "é".repeat(OUTPUT_LIMIT);
    assert!(clip(&long).len() <= OUTPUT_LIMIT + 5);
}
