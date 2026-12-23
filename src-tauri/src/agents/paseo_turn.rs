//! One synchronous prompt worker owns file handles. Only a one-shot answer
//! crosses threads. The provider never supplies a native path or an approval.
use super::{AppHandle, PromptRequest, paseo_host::Scope};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        LazyLock, Mutex,
        mpsc::{self, RecvTimeoutError, Sender},
    },
    time::{Duration, Instant},
};

const STALE: &str = "That Paseo permission is no longer active.";
const DENIED: &str = "Paseo tool request denied.";

struct Pending {
    turn: String,
    answer: Sender<bool>,
}
static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Default::default);

pub(crate) fn respond(
    turn: &str,
    id: &str,
    allow: bool,
    decision: Option<&str>,
) -> Result<(), String> {
    if !matches!(
        (allow, decision),
        (true, Some("once")) | (false, Some("deny"))
    ) {
        return Err("Paseo edits require a one-time decision.".into());
    }
    let mut pending = PENDING.lock().map_err(|_| STALE)?;
    if !pending.get(id).is_some_and(|p| p.turn == turn) {
        return Err(STALE.into());
    }
    pending
        .remove(id)
        .ok_or(STALE)?
        .answer
        .send(allow)
        .map_err(|_| STALE.into())
}

struct Ticket(String);
impl Drop for Ticket {
    fn drop(&mut self) {
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

#[derive(Deserialize)]
#[serde(tag = "tool", deny_unknown_fields)]
enum Operation {
    #[serde(rename = "list_files")]
    List { name: String },
    #[serde(rename = "search_files")]
    Search { text: String },
    #[serde(rename = "read_snapshot")]
    Read { name: String },
    #[serde(rename = "create_approved_file")]
    Create { name: String, text: String },
    #[serde(rename = "edit_approved_file")]
    Replace { name: String, text: String },
    #[serde(rename = "patch_approved_file")]
    Patch {
        name: String,
        before: String,
        text: String,
    },
}

// The worker's private channel belongs to a single host turn. Never use
// provider-supplied fields to look up another turn or construct a path.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ToolRequest {
    session: String,
    turn_id: String,
    call_id: String,
    tool: String,
    arguments: serde_json::Map<String, Value>,
}

impl ToolRequest {
    fn decode(frame: Value, owner: &PromptRequest) -> Result<(String, Value), String> {
        let mut request: Self = serde_json::from_value(frame).map_err(|_| DENIED)?;
        if request.session != owner.session
            || request.turn_id != owner.turn_id
            || request.arguments.contains_key("tool")
            || request
                .arguments
                .values()
                .any(|v| v.as_str().is_none_or(|s| s.len() > 65536))
        {
            return Err(DENIED.into());
        }
        request
            .arguments
            .insert("tool".into(), Value::String(request.tool));
        Ok((request.call_id, Value::Object(request.arguments)))
    }
}

// A manifest is constructed by the host from the user's selection. Keys
// identify the same logical files across reads and edits within this turn.
pub(super) struct FileGrant {
    pub root: usize,
    pub relative: String,
    pub create: bool,
}

pub(super) struct Turn<'a> {
    scope: Scope<'a>,
    files: HashMap<String, FileGrant>,
    seen: HashSet<String>,
}

impl<'a> Turn<'a> {
    pub(super) fn new(scope: Scope<'a>, files: HashMap<String, FileGrant>) -> Self {
        Self {
            scope,
            files,
            seen: HashSet::new(),
        }
    }

    pub(super) fn serve(
        &mut self,
        app: &AppHandle,
        child: &mut std::process::Child,
    ) -> Result<(), String> {
        let turn = self.scope.owner().turn_id.clone();
        use tauri::Emitter;
        let label = crate::windows::turn_window(&turn)?;
        self.serve_pipe(
            child,
            || crate::windows::turn_window(&turn).as_ref() == Ok(&label),
            |event, payload| {
                app.emit_to(label.clone(), event, payload)
                    .map_err(|_| STALE.to_owned())
            },
        )
    }

    // The prompt worker retains the scope and file handles. The reader only
    // frames input so pipe closure can invalidate an outstanding permission.
    fn serve_pipe(
        &mut self,
        child: &mut std::process::Child,
        connected: impl Fn() -> bool,
        mut emit: impl FnMut(&str, Value) -> Result<(), String>,
    ) -> Result<(), String> {
        use std::io::{BufRead, BufReader, Read, Write};
        let mut output = child.stdin.take().ok_or(STALE)?;
        let mut input = BufReader::new(child.stdout.take().ok_or(STALE)?);
        let owner = self.scope.owner();
        writeln!(
            output,
            "{}",
            json!({"session":owner.session,"turnId":owner.turn_id})
        )
        .map_err(|_| STALE)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let reader = std::thread::spawn(move || {
            loop {
                let mut line = Vec::new();
                if (&mut input)
                    .take(1024 * 1024 + 1)
                    .read_until(b'\n', &mut line)
                    .is_err()
                    || line.len() > 1024 * 1024
                    || !line.ends_with(b"\n")
                    // End the reader immediately even if the prompt worker is
                    // waiting on a native approval and cannot drain the queue.
                    || line == b"{\"aborted\":true}\n"
                    || tx.try_send(line).is_err()
                {
                    break;
                }
            }
        });
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut calls = 0;
        let mut sequence = 0u64;
        let mut remaining = 4 * 1024 * 1024usize;
        loop {
            let line = loop {
                if !connected() || !self.scope.active() || Instant::now() >= deadline {
                    return Err(STALE.into());
                }
                match rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(line) => break line,
                    Err(RecvTimeoutError::Disconnected) => return Err(STALE.into()),
                    Err(RecvTimeoutError::Timeout) => continue,
                }
            };
            let frame: Value = serde_json::from_slice(&line).map_err(|_| DENIED)?;
            if frame == json!({"finished":true}) {
                return Ok(());
            }
            if let Some(delta) = frame.get("delta") {
                let text = delta.as_str().ok_or(DENIED)?;
                sequence += 1;
                if sequence > 65536
                    || text.len() > 65536
                    || frame
                        != json!({"session":owner.session,"turnId":owner.turn_id,
                        "sequence":sequence,"delta":text})
                    || !connected()
                    || !self.scope.active()
                {
                    return Err(DENIED.into());
                }
                remaining = remaining.checked_sub(text.len()).ok_or(DENIED)?;
                emit(
                    "agent-event",
                    json!({"turnId":owner.turn_id,"message":{
                        "jsonrpc":"2.0","method":"session/update","params":{
                            "sessionId":owner.session,"update":{"sessionUpdate":"agent_message_chunk",
                                "content":{"type":"text","text":text}}
                        }
                    }}),
                )?;
                writeln!(
                    output,
                    "{}",
                    json!({"session":owner.session,"turnId":owner.turn_id,
                    "sequence":sequence})
                )
                .map_err(|_| STALE)?;
                continue;
            }
            calls += 1;
            if calls > 32 {
                return Err(DENIED.into());
            }
            let (call, input) = ToolRequest::decode(frame, owner)?;
            let live = || connected() && !reader.is_finished() && Instant::now() < deadline;
            let text = self.handle(&call, input, &live, &mut emit).ok();
            if !live() || !self.scope.active() {
                return Err(STALE.into());
            }
            let reply =
                json!({"session":owner.session,"turnId":owner.turn_id,"callId":call,"text":text});
            writeln!(output, "{reply}").map_err(|_| STALE)?;
        }
    }

    fn handle(
        &mut self,
        call: &str,
        input: Value,
        connected: impl Fn() -> bool,
        mut emit: impl FnMut(&str, Value) -> Result<(), String>,
    ) -> Result<String, String> {
        let owner = self.scope.owner();
        if !self.scope.active()
            || !connected()
            || call.trim().is_empty()
            || call.len() > 256
            || self.seen.len() >= 128
            || !self.seen.insert(call.to_owned())
        {
            return Err(DENIED.into());
        }
        let operation: Operation = serde_json::from_value(input).map_err(|_| DENIED)?;
        let name = match &operation {
            Operation::List { name } => {
                if !name.is_empty()
                    && name.split('/').any(|part| {
                        part.is_empty()
                            || part.starts_with('.')
                            || part.ends_with([' ', '.'])
                            || part.contains(['\\', ':'])
                    })
                {
                    return Err(DENIED.into());
                }
                return self.matching(name, None, connected);
            }
            Operation::Search { text } => {
                if text.is_empty() {
                    return Err(DENIED.into());
                }
                return self.matching("", Some(text), connected);
            }
            Operation::Read { name }
            | Operation::Create { name, .. }
            | Operation::Replace { name, .. }
            | Operation::Patch { name, .. } => name,
        };
        let grant = self.files.get(name).ok_or(DENIED)?;
        if grant.create != matches!(operation, Operation::Create { .. }) {
            return Err(DENIED.into());
        }
        let selection = self
            .scope
            .select(grant.root, &grant.relative, grant.create)?;
        let old = selection.text();
        let replacement = match operation {
            Operation::List { .. } | Operation::Search { .. } => unreachable!(),
            Operation::Read { .. } => {
                return old.map(str::to_owned).ok_or_else(|| DENIED.to_owned());
            }
            Operation::Create { text, .. } | Operation::Replace { text, .. } => text,
            Operation::Patch { before, text, .. } => {
                let old = old.ok_or(DENIED)?;
                if before.is_empty()
                    || !old.contains(&before)
                    || old.find(&before) != old.rfind(&before)
                {
                    return Err(DENIED.into());
                }
                old.replacen(&before, &text, 1)
            }
        };
        if replacement.len() > 65536 || replacement.contains('\0') {
            return Err(DENIED.into());
        }
        let root = if grant.root == 0 {
            &owner.project
        } else {
            &owner
                .additional_projects
                .get(grant.root - 1)
                .ok_or(DENIED)?
                .path
        };
        let target = std::path::Path::new(root).join(&grant.relative);
        let title = format!(
            "{} {}",
            if grant.create { "Create" } else { "Edit" },
            target.display()
        );
        let details = json!({"path":target,"before":old,"after":replacement});
        let proposal = selection.propose(replacement)?;
        let allowed = ask(
            owner,
            call,
            title,
            details,
            || self.scope.active() && connected(),
            &mut emit,
        )?;
        if !connected() {
            return Err(STALE.into());
        }
        proposal.decide(owner, allowed)?;
        Ok("Applied".into())
    }

    fn matching(
        &self,
        directory: &str,
        query: Option<&str>,
        connected: impl Fn() -> bool,
    ) -> Result<String, String> {
        let prefix = format!("{directory}/");
        let mut entries: Vec<_> = self
            .files
            .iter()
            .filter(|(name, grant)| {
                !grant.create && (directory.is_empty() || name.starts_with(&prefix))
            })
            .collect();
        entries.sort_unstable_by_key(|(name, _)| *name);
        let mut matches = Vec::new();
        for (name, grant) in entries {
            if !connected() || !self.scope.active() {
                return Err(STALE.into());
            }
            // Recheck ignore rules, policy and file identity even for listing.
            let selection = self.scope.select(grant.root, &grant.relative, false)?;
            let text = selection.text().ok_or(DENIED)?;
            if query.is_none_or(|needle| text.contains(needle)) {
                matches.push(name);
                if matches.len() == 100 {
                    break;
                }
            }
        }
        if !connected() || !self.scope.active() {
            return Err(STALE.into());
        }
        serde_json::to_string(&matches).map_err(|_| DENIED.into())
    }
}

#[cfg(test)]
pub(super) fn simulate(scope: Scope<'_>, daemon: bool) {
    let owner = scope.owner();
    let grant = FileGrant {
        root: 0,
        relative: "example.txt".into(),
        create: false,
    };
    let mut turn = Turn::new(scope, HashMap::from([("main/example.txt".into(), grant)]));
    let mut command = std::process::Command::new("node");
    command.current_dir("..");
    if daemon {
        // Fixed paths and scripted prompts only. Never substitute an ordinary
        // chat probe if the isolated fixture is absent.
        let entry = "_reference_/paseo/paseo-testing/probe-codex-0.179.0/node_modules/@openai/codex/bin/codex.js";
        assert!(
            std::path::Path::new("..").join(entry).is_file(),
            "Missing local Codex fixture"
        );
        command
            .args(["scripts/paseo-smoke-test.mjs", "--chat", "--native-files"])
            .arg(format!("--codex-entry={entry}"));
    } else {
        command.arg("scripts/paseo-file-channel-fixture.mjs");
    }
    let mut child = command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut proposals = Vec::new();
    let mut cleared = 0;
    let mut streamed = String::new();
    let result = turn.serve_pipe(
        &mut child,
        || true,
        |event, payload| {
            if event == "agent-event" {
                assert_eq!(payload["turnId"], owner.turn_id);
                let params = &payload["message"]["params"];
                assert_eq!(params["sessionId"], owner.session);
                assert_eq!(params["update"]["sessionUpdate"], "agent_message_chunk");
                streamed.push_str(params["update"]["content"]["text"].as_str().unwrap());
                return Ok(());
            }
            if event == "agent-permission-cleared" {
                cleared += 1;
                return Ok(());
            }
            let after = payload["toolCall"]["rawInput"]["after"].as_str().unwrap();
            proposals.push(after.to_owned());
            let allow = after == "approved Ω";
            respond(
                &owner.turn_id,
                payload["requestId"].as_str().unwrap(),
                allow,
                Some(if allow { "once" } else { "deny" }),
            )
        },
    );
    assert!(child.wait().unwrap().success());
    result.unwrap();
    assert_eq!(proposals, ["wrong", "approved Ω"]);
    assert_eq!(cleared, 2);
    assert_eq!(streamed, if daemon { "Finished" } else { "approved Ω" });
    let restore = turn.scope.select(0, "example.txt", false).unwrap();
    assert_eq!(restore.text(), Some("approved Ω"));
    restore
        .propose("initial".into())
        .unwrap()
        .decide(owner, true)
        .unwrap();
    let read = json!({"tool":"read_snapshot","name":"main/example.txt"});
    let patch = json!({"tool":"patch_approved_file","name":"main/example.txt","before":"initial","text":"second"});
    let silent = |_: &str, _: Value| panic!("unexpected permission");
    let mut frame = json!({"session":owner.session,"turnId":owner.turn_id,"callId":"list",
        "tool":"list_files","arguments":{"name":"main"}});
    let (call, input) = ToolRequest::decode(frame.clone(), owner).unwrap();
    assert_eq!(
        turn.handle(&call, input, || true, silent).unwrap(),
        r#"["main/example.txt"]"#
    );
    frame["arguments"]["tool"] = json!("read_snapshot");
    assert!(ToolRequest::decode(frame.clone(), owner).is_err());
    frame["arguments"] = json!({"name":"main"});
    frame["turnId"] = json!("wrong-turn");
    assert!(ToolRequest::decode(frame, owner).is_err());
    for (id, op, expected) in [
        (
            "search",
            json!({"tool":"search_files","text":"init"}),
            r#"["main/example.txt"]"#,
        ),
        ("literal", json!({"tool":"search_files","text":".*"}), "[]"),
        ("prefix", json!({"tool":"list_files","name":"mai"}), "[]"),
    ] {
        assert_eq!(turn.handle(id, op, || true, silent).unwrap(), expected);
    }
    assert!(
        turn.handle(
            "invalid",
            json!({"tool":"list_files","name":".."}),
            || true,
            silent
        )
        .is_err()
    );
    assert_eq!(
        turn.handle("a", read.clone(), || true, silent).unwrap(),
        "initial"
    );
    assert!(turn.handle("a", read.clone(), || true, silent).is_err());
    assert!(
        turn.handle(
            "b",
            json!({"tool":"read_snapshot","name":"../other"}),
            || true,
            silent
        )
        .is_err()
    );
    assert!(
        turn.handle(
            "c",
            json!({"tool":"shell","name":"main/example.txt"}),
            || true,
            silent
        )
        .is_err()
    );
    for (call, allow) in [("d", false), ("e", true)] {
        let mut cleared = false;
        let reply = turn.handle(
            call,
            patch.clone(),
            || true,
            |event, payload| {
                let id = payload["requestId"].as_str().unwrap();
                if event == "agent-permission-cleared" {
                    cleared = true;
                    return Ok(());
                }
                assert_eq!(payload["project"], owner.project);
                assert_eq!(payload["session"], owner.session);
                assert_eq!(payload["toolCall"]["rawInput"]["after"], "second");
                assert!(respond("different", id, true, Some("once")).is_err());
                assert!(respond(&owner.turn_id, id, true, Some("alwaysAny")).is_err());
                respond(
                    &owner.turn_id,
                    id,
                    allow,
                    Some(if allow { "once" } else { "deny" }),
                )?;
                assert!(respond(&owner.turn_id, id, true, Some("once")).is_err());
                Ok(())
            },
        );
        assert!(cleared);
        assert_eq!(reply.is_ok(), allow);
    }
    assert_eq!(turn.handle("f", read, || true, silent).unwrap(), "second");
    let connected = std::cell::Cell::new(true);
    let mut pending = String::new();
    let edit = json!({"tool":"edit_approved_file","name":"main/example.txt","text":"late"});
    assert!(
        turn.handle(
            "g",
            edit,
            || connected.get(),
            |event, payload| {
                if event == "agent-permission-request" {
                    pending = payload["requestId"].as_str().unwrap().to_string();
                    connected.set(false);
                }
                Ok(())
            }
        )
        .is_err()
    );
    assert!(!pending.is_empty());
    assert!(respond(&owner.turn_id, &pending, true, Some("once")).is_err());
}

fn ask(
    owner: &PromptRequest,
    call: &str,
    title: String,
    details: Value,
    active: impl Fn() -> bool,
    emit: &mut impl FnMut(&str, Value) -> Result<(), String>,
) -> Result<bool, String> {
    let id = format!("paseo-{}", uuid::Uuid::new_v4());
    let (answer, rx) = mpsc::channel();
    PENDING.lock().map_err(|_| STALE)?.insert(
        id.clone(),
        Pending {
            turn: owner.turn_id.clone(),
            answer,
        },
    );
    let ticket = Ticket(id.clone());
    let deadline = Instant::now() + Duration::from_secs(120);
    let result = (|| {
        emit(
            "agent-permission-request",
            json!({
                "runtime":"paseo","turnId":owner.turn_id,"requestId":id,
                "project":owner.project,"session":owner.session,"agent":owner.agent,
                "prompt":title,"toolCall":{"toolCallId":call,"kind":"edit","title":title,"rawInput":details}
            }),
        )?;
        while active() && Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(allow) if active() && Instant::now() < deadline => return Ok(allow),
                Err(RecvTimeoutError::Timeout) => continue,
                _ => break,
            }
        }
        Err(STALE.to_owned())
    })();
    drop(ticket);
    let _ = emit("agent-permission-cleared", json!({"requestId":id}));
    result
}
