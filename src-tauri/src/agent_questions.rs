//! Clarifying questions bridge for agent sessions.
//!
//! The agent service launches this executable with `--ce-ade-question-mcp`, which calls back
//! here over loopback HTTP when an agent calls `ask_question`. The app emits an
//! event for the matching chat, waits for the user's answer (or skip), and
//! returns the structured response to the waiting tool call.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use crate::app_settings::{McpPair, McpServer, state_folder};

pub const MCP_FLAG: &str = "--ce-ade-question-mcp";
pub const SERVER_NAME: &str = "ce-ade-questions";
const QUESTION_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const MAX_CONNECTIONS: usize = 16;
const MAX_BODY: usize = 256 * 1024;
pub(crate) const MAX_QUESTIONS: usize = 6;
pub(crate) const MAX_OPTIONS: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub recommended: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionItem {
    pub id: String,
    pub question: String,
    pub options: Vec<QuestionOption>,
    pub multi_select: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionAnswer {
    pub id: String,
    pub question: String,
    #[serde(default)]
    pub selected: Vec<String>,
    #[serde(default)]
    pub other: Option<String>,
}

struct PendingWaiter {
    turn_id: Option<String>,
    request: Option<Value>,
    sender: Sender<Result<Value, String>>,
}

#[derive(Default)]
struct WaiterRegistry {
    waiters: Mutex<HashMap<String, PendingWaiter>>,
}

struct QuestionBridge {
    app: AppHandle,
    token: String,
    directory: PathBuf,
}

fn host() -> &'static Mutex<Option<Arc<QuestionBridge>>> {
    static HOST: OnceLock<Mutex<Option<Arc<QuestionBridge>>>> = OnceLock::new();
    HOST.get_or_init(|| Mutex::new(None))
}

fn registry() -> &'static WaiterRegistry {
    static REGISTRY: OnceLock<WaiterRegistry> = OnceLock::new();
    REGISTRY.get_or_init(WaiterRegistry::default)
}

fn current() -> Option<Arc<QuestionBridge>> {
    host()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

pub fn install(app: &AppHandle) {
    let bridge = Arc::new(QuestionBridge {
        app: app.clone(),
        token: random_token(),
        directory: state_folder().join("questions"),
    });
    *host()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Arc::clone(&bridge));
    if let Err(error) = bridge.serve() {
        eprintln!("ce-ade questions bridge did not start: {error}");
    }
}

/// The turn is followed somewhere else now. Its questions are still open there.
pub(crate) const WITHDRAWN: &str = "The question was withdrawn.";

/// Hides a turn's questions without answering them.
pub(crate) fn withdraw(turn_id: &str) {
    let ids = registry().end_turn(turn_id, WITHDRAWN);
    emit_cleared(&ids);
}

/// Asks for a provider's own question tool. Returns one answer per question, in the
/// provider's exact wording. `None` marks a question the user left open.
pub(crate) fn ask_turn(owner: &crate::agents::QuestionOwner, raw: &Value) -> Result<Vec<Option<String>>, String> {
    let (title, questions) = normalize_questions(raw)?;
    let bridge = current().ok_or("Questions are unavailable.")?;
    let reply = bridge.wait(owner, title, &questions, || crate::agents::turn_active(&owner.turn_id))?;
    Ok(provider_answers(raw, &questions, &reply))
}

fn provider_answers(raw: &Value, questions: &[QuestionItem], reply: &Value) -> Vec<Option<String>> {
    questions.iter().enumerate().map(|(index, question)| {
        let answer = reply["answers"].as_array()?.iter().find(|answer| answer["id"] == question.id.as_str())?;
        let options = raw["questions"][index]["options"].as_array().map(Vec::as_slice).unwrap_or_default();
        // The chat shows a shortened label. The provider only knows its own.
        let original = |shown: &str| options.iter()
            .find(|option| normalize_option(option).is_some_and(|o| o.label == shown))
            .and_then(|option| option.as_str().or_else(|| option["label"].as_str()))
            .unwrap_or(shown).to_owned();
        let mut parts: Vec<String> = answer["selected"].as_array().into_iter().flatten().filter_map(Value::as_str).map(original).collect();
        parts.extend(answer["other"].as_str().map(str::to_owned));
        (!parts.is_empty()).then(|| parts.join(", "))
    }).collect()
}

#[test]
fn provider_answers_keep_the_providers_wording() {
    let raw = json!({"questions": [
        {"question": "Colour?", "options": [{"label": "Teal (Recommended)"}, {"label": "Amber"}]},
        {"question": "Size?", "options": []}, {"question": "Name?", "options": ["Ann"]}]});
    let (_, questions) = normalize_questions(&raw).unwrap();
    let reply = json!({"status": "answered", "answers": [
        {"id": "q3", "question": "Name?", "selected": [], "other": "Bo"}, {"id": "q1", "question": "Colour?", "selected": ["Teal"]}]});
    assert_eq!(provider_answers(&raw, &questions, &reply), [Some("Teal (Recommended)".into()), None, Some("Bo".into())]);
    assert_eq!(provider_answers(&raw, &questions, &json!({"status": "skipped"})), [None, None, None]);
}

pub fn shutdown() {
    cancel_all();
    let Some(bridge) = current() else {
        return;
    };
    let _ = std::fs::remove_file(bridge.endpoint_path());
}

/// The stdio MCP server the agent service starts so an agent can ask the user clarifying questions.
pub fn agent_server(project: &str, session_key: &str) -> Result<McpServer, String> {
    Ok(McpServer {
        id: SERVER_NAME.to_string(),
        name: SERVER_NAME.to_string(),
        enabled: true,
        transport: "stdio".to_string(),
        command: executable()?,
        args: vec![MCP_FLAG.to_string()],
        env: vec![
            McpPair { name: "CE_ADE_PROJECT".into(), value: project.into() },
            McpPair { name: "CE_ADE_QUESTION_SESSION".into(), value: session_key.into() },
            McpPair { name: "CE_ADE_QUESTION_HOST".into(), value: std::process::id().to_string() },
        ],
        ..McpServer::default()
    })
}

fn executable() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|error| error.to_string())?;
    let text = path.display().to_string();
    Ok(text.strip_prefix(r"\\?\").unwrap_or(&text).to_string())
}

pub fn cancel_for_turn(turn_id: &str) {
    let cancelled_ids = registry().cancel_for_turn(turn_id);
    emit_cleared(&cancelled_ids);
}

pub fn cancel_all() {
    let cancelled_ids = registry().cancel_all();
    emit_cleared(&cancelled_ids);
}

fn emit_cleared(ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    let Some(bridge) = current() else {
        return;
    };
    for id in ids {
        let _ = bridge
            .app
            .emit("agent-question-cleared", json!({ "requestId": id }));
    }
}

pub fn verify_owner(label: &str, id: &str) -> Result<(), String> {
    let waiters = registry().waiters.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(turn) = waiters.get(id).and_then(|w| w.turn_id.as_deref()) {
        crate::windows::verify_turn(label, turn)?;
    }
    Ok(())
}

pub fn agent_question_respond(
    request_id: String,
    answers: Vec<QuestionAnswer>,
    cancelled: bool,
    note: Option<String>,
) -> Result<(), String> {
    registry().respond(&request_id, answers, cancelled, note)?;
    emit_cleared(&[request_id]);
    Ok(())
}

// Only live waiters can be replayed after a webview reload. Their content must
// never be persisted as part of a Cheap progress snapshot.
pub(crate) fn pending_for_turn(turn_id: &str) -> Vec<Value> {
    registry().waiters.lock().unwrap_or_else(|e| e.into_inner())
        .values()
        .filter(|w| w.turn_id.as_deref() == Some(turn_id))
        .filter_map(|w| w.request.clone())
        .collect()
}

impl WaiterRegistry {
    fn insert(&self, request_id: String, turn_id: Option<String>, sender: Sender<Result<Value, String>>) {
        self.waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(request_id, PendingWaiter { turn_id, request: None, sender });
    }

    fn remove(&self, request_id: &str) -> Option<PendingWaiter> {
        self.waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(request_id)
    }

    fn respond(
        &self,
        request_id: &str,
        answers: Vec<QuestionAnswer>,
        cancelled: bool,
        note: Option<String>,
    ) -> Result<(), String> {
        let waiter = self
            .remove(request_id)
            .ok_or_else(|| "That question is no longer active.".to_string())?;
        let payload = build_response_payload(answers, cancelled, note);
        let _ = waiter.sender.send(Ok(payload));
        Ok(())
    }

    fn cancel_for_turn(&self, turn_id: &str) -> Vec<String> {
        self.end_turn(turn_id, "The turn was cancelled before the user answered.")
    }

    fn end_turn(&self, turn_id: &str, reason: &str) -> Vec<String> {
        let mut waiters = self
            .waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let ids: Vec<String> = waiters
            .iter()
            .filter(|(_, waiter)| waiter.turn_id.as_deref() == Some(turn_id))
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            if let Some(waiter) = waiters.remove(id) {
                let _ = waiter
                    .sender
                    .send(Err(reason.into()));
            }
        }
        ids
    }

    fn cancel_all(&self) -> Vec<String> {
        let mut waiters = self
            .waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let ids: Vec<String> = waiters.keys().cloned().collect();
        for (_, waiter) in waiters.drain() {
            let _ = waiter
                .sender
                .send(Err("The application closed before the user answered.".into()));
        }
        ids
    }
}

fn build_response_payload(
    answers: Vec<QuestionAnswer>,
    cancelled: bool,
    note: Option<String>,
) -> Value {
    if cancelled {
        return json!({
            "status": "skipped",
            "message": "The user skipped answering these questions. Proceed using your best judgment and reasonable defaults."
        });
    }
    let clean_answers: Vec<QuestionAnswer> = answers
        .into_iter()
        .map(|answer| QuestionAnswer {
            id: answer.id,
            question: answer.question,
            selected: answer
                .selected
                .into_iter()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .collect(),
            other: answer
                .other
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
        })
        .collect();
    let clean_note = note
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let mut summary_lines = Vec::new();
    for (index, answer) in clean_answers.iter().enumerate() {
        let mut parts = answer.selected.clone();
        if let Some(other) = &answer.other {
            parts.push(format!("Other: {other}"));
        }
        let joined = if parts.is_empty() {
            "(no answer)".to_string()
        } else {
            parts.join(", ")
        };
        summary_lines.push(format!("Q{}: {}\nAnswer: {}", index + 1, answer.question, joined));
    }
    if let Some(note) = &clean_note {
        summary_lines.push(format!("Additional note: {note}"));
    }

    json!({
        "status": "answered",
        "answers": clean_answers,
        "note": clean_note,
        "summary": summary_lines.join("\n\n"),
    })
}

pub(crate) fn normalize_questions(raw: &Value) -> Result<(Option<String>, Vec<QuestionItem>), String> {
    let title = raw
        .get("title")
        .and_then(Value::as_str)
        .map(|text| clip_text(text.trim(), 160))
        .filter(|text| !text.is_empty());

    let list = raw
        .get("questions")
        .and_then(Value::as_array)
        .ok_or_else(|| "Pass a non-empty questions array.".to_string())?;
    if list.is_empty() {
        return Err("Pass at least one question.".to_string());
    }
    if list.len() > MAX_QUESTIONS {
        return Err(format!("Pass at most {MAX_QUESTIONS} questions at once."));
    }

    let mut items = Vec::with_capacity(list.len());
    for (index, entry) in list.iter().enumerate() {
        let object = entry
            .as_object()
            .ok_or_else(|| format!("Question {} must be an object.", index + 1))?;
        let question = object
            .get("question")
            .and_then(Value::as_str)
            .map(|text| clip_text(text.trim(), 600))
            .filter(|text| !text.is_empty())
            .ok_or_else(|| format!("Question {} is missing question text.", index + 1))?;
        let multi_select = object
            .get("multiSelect")
            .and_then(Value::as_bool)
            .or_else(|| object.get("is_multi_select").and_then(Value::as_bool))
            .unwrap_or(false);

        let raw_options = object
            .get("options")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let mut options = Vec::new();
        for raw_option in raw_options.iter().take(MAX_OPTIONS) {
            if let Some(option) = normalize_option(raw_option) {
                options.push(option);
            }
        }
        items.push(QuestionItem {
            id: format!("q{}", index + 1),
            question,
            options,
            multi_select,
        });
    }

    Ok((title, items))
}

fn normalize_option(raw: &Value) -> Option<QuestionOption> {
    let (raw_label, description, explicit_recommended) = match raw {
        Value::String(text) => (text.trim(), None, false),
        Value::Object(map) => {
            let label = map
                .get("label")
                .or_else(|| map.get("title"))
                .or_else(|| map.get("value"))
                .and_then(Value::as_str)?
                .trim();
            let description = map
                .get("description")
                .and_then(Value::as_str)
                .map(|text| clip_text(text.trim(), 240))
                .filter(|text| !text.is_empty());
            let recommended = map
                .get("recommended")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            (label, description, recommended)
        }
        _ => return None,
    };
    if raw_label.is_empty() || is_other_option(raw_label) {
        return None;
    }
    let (label, tagged_recommended) = extract_recommended(raw_label);
    let label = clip_text(&label, 200);
    if label.is_empty() || is_other_option(&label) {
        return None;
    }
    Some(QuestionOption {
        label,
        description,
        recommended: explicit_recommended || tagged_recommended,
    })
}

fn is_other_option(label: &str) -> bool {
    let lower = label.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "other" | "other..." | "other…" | "other (specify)" | "other (please specify)"
    )
}

fn extract_recommended(label: &str) -> (String, bool) {
    let trimmed = label.trim();
    let lower = trimmed.to_ascii_lowercase();
    const TAG: &str = "(recommended)";
    if lower.starts_with(TAG) {
        let rest = trimmed[TAG.len()..].trim_start_matches(|ch: char| ch.is_whitespace() || ch == '-' || ch == ':');
        return (rest.trim().to_string(), true);
    }
    if lower.ends_with(TAG) {
        let head = trimmed[..trimmed.len() - TAG.len()].trim_end_matches(|ch: char| ch.is_whitespace() || ch == '-');
        return (head.trim().to_string(), true);
    }
    (trimmed.to_string(), false)
}

fn clip_text(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    text.chars().take(max_chars).collect()
}

impl QuestionBridge {
    fn serve(self: &Arc<Self>) -> Result<(), String> {
        let _ = std::fs::create_dir_all(&self.directory);
        sweep_endpoints(&self.directory);
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|error| error.to_string())?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        write_endpoint(&self.endpoint_path(), port, &self.token)?;
        let bridge = Arc::clone(self);
        std::thread::Builder::new()
            .name("ce-ade-questions".into())
            .spawn(move || accept_loop(listener, bridge))
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn endpoint_path(&self) -> PathBuf {
        self.directory.join(format!("{}.json", std::process::id()))
    }

    fn ask(&self, body: &str) -> Result<Value, String> {
        let payload: Value =
            serde_json::from_str(body).map_err(|_| "The request was not JSON.".to_string())?;
        let project = payload
            .get("project")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let (title, questions) = normalize_questions(&payload)?;

        let key = payload.get("sessionKey").and_then(Value::as_str).unwrap_or_default();
        let owner = crate::agents::resolve_question_turn(&project, key)
            .ok_or("No unique active chat for this question. Reconnect the agent session and try again.")?;

        self.wait(&owner, title, &questions, || crate::agents::resolve_question_turn(&project, key).as_ref() == Some(&owner))
    }

    /// Shows the questions in the owner's chat and waits for the answer.
    fn wait(&self, owner: &crate::agents::QuestionOwner, title: Option<String>, questions: &[QuestionItem], active: impl Fn() -> bool) -> Result<Value, String> {
        let request_id = format!("question-{}", random_id());
        let (tx, rx) = mpsc::channel();
        registry().insert(request_id.clone(), Some(owner.turn_id.clone()), tx);
        // Cancellation between lookup and insertion could otherwise strand this waiter.
        if !active() {
            registry().remove(&request_id);
            return Err("The requesting turn is no longer active.".into());
        }

        let request = json!({
            "requestId": request_id,
            "turnId": owner.turn_id,
            "project": owner.project,
            "agent": owner.agent,
            "session": owner.session,
            "title": title,
            "questions": questions,
        });
        {
            let mut waiters = registry().waiters.lock().unwrap_or_else(|e| e.into_inner());
            let waiter = waiters.get_mut(&request_id).ok_or("The requesting turn ended.")?;
            waiter.request = Some(request.clone());
        }
        if let Err(error) = crate::windows::emit_turn(&self.app, &owner.turn_id, "agent-question-request", request) {
            registry().remove(&request_id);
            emit_cleared(&[request_id]);
            return Err(error.to_string());
        }

        match rx.recv_timeout(QUESTION_TIMEOUT) {
            Ok(result) => result,
            Err(_) => {
                registry().remove(&request_id);
                let _ = self
                    .app
                    .emit("agent-question-cleared", json!({ "requestId": request_id }));
                Err("Timed out waiting for the user to answer.".into())
            }
        }
    }
}

fn accept_loop(listener: TcpListener, bridge: Arc<QuestionBridge>) {
    let active = Arc::new(AtomicUsize::new(0));
    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        if active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
            let _ = write_json(&mut { stream }, 503, r#"{"error":"busy"}"#);
            continue;
        }
        let bridge = Arc::clone(&bridge);
        let active = Arc::clone(&active);
        active.fetch_add(1, Ordering::Relaxed);
        let _ = std::thread::Builder::new()
            .name("ce-ade-questions-conn".into())
            .spawn(move || {
                let _ = serve_client(stream, &bridge);
                active.fetch_sub(1, Ordering::Relaxed);
            });
    }
}

fn serve_client(mut stream: TcpStream, bridge: &QuestionBridge) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let loopback = stream
        .peer_addr()
        .map(|addr| addr.ip().is_loopback())
        .unwrap_or(false);
    if !loopback {
        return write_json(&mut stream, 403, r#"{"error":"forbidden"}"#);
    }
    let request = read_http(&mut stream)?;
    let (status, body) = route(&request, bridge);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    write_json(&mut stream, status, &body)
}

struct HttpRequest {
    method: String,
    path: String,
    authorization: String,
    body: String,
}

fn read_http(stream: &mut TcpStream) -> std::io::Result<HttpRequest> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if buf.len() > MAX_BODY {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
        let read = match stream.read(&mut chunk) {
            Ok(0) => break None,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        buf.extend_from_slice(&chunk[..read]);
        if let Some(index) = buf.windows(4).position(|window| window == b"\r\n\r\n") {
            break Some(index);
        }
    };
    let Some(header_end) = header_end else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "incomplete request",
        ));
    };
    let header = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();
    let mut authorization = String::new();
    let mut length = 0usize;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("authorization") {
            authorization = value.trim().to_string();
        } else if name.eq_ignore_ascii_case("content-length") {
            length = value.trim().parse().unwrap_or(usize::MAX);
        }
    }
    if length > MAX_BODY {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "request too large",
        ));
    }
    let body_start = header_end + 4;
    let mut body = buf[body_start..].to_vec();
    while body.len() < length {
        let read = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        body.extend_from_slice(&chunk[..read]);
        if body.len() > MAX_BODY {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
    }
    body.truncate(length);
    let body = String::from_utf8(body)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    Ok(HttpRequest {
        method,
        path,
        authorization,
        body,
    })
}

fn route(request: &HttpRequest, bridge: &QuestionBridge) -> (u16, String) {
    if !bearer_matches(&request.authorization, &bridge.token) {
        return (401, r#"{"error":"unauthorized"}"#.into());
    }
    let answer = match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/questions/health") => Ok(json!({ "ok": true, "pid": std::process::id() })),
        ("POST", "/questions/ask") => bridge.ask(&request.body),
        ("POST", "/codemode") => crate::codemode::handle(&bridge.app, &request.body),
        _ => return (404, r#"{"error":"not found"}"#.into()),
    };
    match answer {
        Ok(value) => (200, value.to_string()),
        Err(error) => (400, json!({ "error": error }).to_string()),
    }
}

fn bearer_matches(value: &str, token: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    let presented = rest.trim();
    if presented.len() != token.len() {
        return false;
    }
    let diff = presented
        .bytes()
        .zip(token.bytes())
        .fold(0u8, |diff, (left, right)| diff | (left ^ right));
    diff == 0
}

fn write_json(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn write_endpoint(path: &Path, port: u16, token: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let payload = json!({ "port": port, "token": token, "pid": std::process::id() });
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|error| error.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|error| error.to_string())?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn sweep_endpoints(directory: &Path) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            let _ = std::fs::remove_file(&path);
            continue;
        };
        let port = value
            .get("port")
            .and_then(Value::as_u64)
            .and_then(|port| u16::try_from(port).ok());
        let alive = port.is_some_and(|port| {
            let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok()
        });
        if !alive {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    fill_random(&mut bytes);
    hex(&bytes)
}

fn random_id() -> String {
    let mut bytes = [0u8; 8];
    fill_random(&mut bytes);
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn fill_random(buf: &mut [u8]) {
    #[cfg(windows)]
    {
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
        }
        if let Ok(len) = u32::try_from(buf.len()) {
            let filled = unsafe { SystemFunction036(buf.as_mut_ptr(), len) };
            if filled != 0 {
                return;
            }
        }
    }
    #[cfg(unix)]
    {
        use std::fs::File;
        if File::open("/dev/urandom")
            .and_then(|mut file| file.read_exact(buf))
            .is_ok()
        {
            return;
        }
    }
    let mut state = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0)
        ^ u128::from(std::process::id()) << 32;
    for byte in buf {
        state = state.wrapping_mul(0x9E37_79B9_7F4A_7C15).wrapping_add(1);
        *byte = (state >> 33) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_recommended_multi_select_and_strips_other() {
        let raw = json!({
            "title": "  Auth setup  ",
            "questions": [
                {
                    "question": "Which auth provider?",
                    "options": [
                        "(Recommended) Clerk",
                        { "label": "Auth0 (Recommended)", "description": "Hosted auth" },
                        "Other"
                    ]
                },
                {
                    "question": "Which platforms?",
                    "is_multi_select": true,
                    "options": ["Web", "Desktop", "Other (specify)"]
                }
            ]
        });
        let (title, items) = normalize_questions(&raw).unwrap();
        assert_eq!(title.as_deref(), Some("Auth setup"));
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "q1");
        assert!(!items[0].multi_select);
        assert_eq!(
            items[0].options,
            vec![
                QuestionOption {
                    label: "Clerk".into(),
                    description: None,
                    recommended: true
                },
                QuestionOption {
                    label: "Auth0".into(),
                    description: Some("Hosted auth".into()),
                    recommended: true
                }
            ]
        );
        assert_eq!(items[1].id, "q2");
        assert!(items[1].multi_select);
        assert_eq!(items[1].options.len(), 2);
    }

    #[test]
    fn rejects_empty_or_invalid_questions() {
        assert!(normalize_questions(&json!({})).is_err());
        assert!(normalize_questions(&json!({ "questions": [] })).is_err());
        assert!(normalize_questions(&json!({ "questions": [{ "question": "  " }] })).is_err());
    }

    #[test]
    fn waiter_resolves_answered_skipped_and_cancelled_turns() {
        let reg = WaiterRegistry::default();

        let (tx1, rx1) = mpsc::channel();
        reg.insert("q-req-1".into(), Some("turn-1".into()), tx1);
        reg.respond(
            "q-req-1",
            vec![QuestionAnswer {
                id: "q1".into(),
                question: "Database?".into(),
                selected: vec!["SQLite".into()],
                other: Some("With WAL".into()),
            }],
            false,
            Some("Keep it local".into()),
        )
        .unwrap();
        let ans = rx1.recv().unwrap().unwrap();
        assert_eq!(ans["status"], "answered");
        assert_eq!(ans["note"], "Keep it local");
        assert!(ans["summary"].as_str().unwrap().contains("SQLite, Other: With WAL"));

        let (tx2, rx2) = mpsc::channel();
        reg.insert("q-req-2".into(), Some("turn-1".into()), tx2);
        reg.respond("q-req-2", vec![], true, None).unwrap();
        let skipped = rx2.recv().unwrap().unwrap();
        assert_eq!(skipped["status"], "skipped");

        let (tx3, rx3) = mpsc::channel();
        reg.insert("q-req-3".into(), Some("turn-2".into()), tx3);
        let (tx4, rx4) = mpsc::channel();
        reg.insert("other".into(), Some("turn-3".into()), tx4);
        let cancelled = reg.cancel_for_turn("turn-2");
        assert_eq!(cancelled, vec!["q-req-3".to_string()]);
        assert!(rx3.recv().unwrap().is_err());
        reg.respond("other", vec![], true, None).unwrap();
        assert_eq!(rx4.recv().unwrap().unwrap()["status"], "skipped");
        assert!(reg.respond("other", vec![], true, None).is_err());
    }

    #[test]
    fn server_config_includes_project_and_flag() {
        let server = agent_server("C:/repo", "session-key").unwrap();
        assert_eq!(server.env[1].name, "CE_ADE_QUESTION_SESSION");
        assert_eq!(server.env[1].value, "session-key");
        assert_eq!(server.env[2].value, std::process::id().to_string());
        assert_eq!(server.name, SERVER_NAME);
        assert_eq!(server.args, vec![MCP_FLAG]);
        assert_eq!(server.env[0].name, "CE_ADE_PROJECT");
        assert_eq!(server.env[0].value, "C:/repo");
    }
}
