use std::collections::{HashMap, HashSet};
use std::process::ChildStdin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::lsp::write_frame;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(120);
const METHOD_NOT_FOUND: i64 = -32601;
const DIAGNOSTIC_COALESCE_MS: u64 = 40;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspInitializeInfo {
    pub capabilities: Value,
    pub server_name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspDiagnosticsEvent {
    id: u64,
    uri: String,
    diagnostics: Value,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspProgressEvent {
    id: u64,
    text: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspApplyEditEvent {
    id: u64,
    request_id: String,
    edit: Value,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LspLogEvent {
    id: u64,
    line: String,
}

type Reply = Result<Value, (i64, String)>;

pub struct Protocol {
    pub id: u64,
    project: String,
    app: Option<AppHandle>,
    stdin: Arc<Mutex<ChildStdin>>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, Sender<Reply>>>,
    cancel_map: Mutex<HashMap<String, u64>>,
    early_cancel: Mutex<HashSet<String>>,
    cancelled: Mutex<HashSet<u64>>,
    capabilities: Mutex<Value>,
    server_name: Mutex<String>,
    initialization_options: Option<Value>,
    documents: Mutex<HashSet<String>>,
    progress: Mutex<HashMap<String, String>>,
    diagnostics: Mutex<HashMap<String, Value>>,
    diag_scheduled: Mutex<HashSet<String>>,
    apply_edits: Mutex<HashMap<String, Value>>,
    ready: AtomicBool,
    closed: AtomicBool,
}

impl Protocol {
    pub fn new(
        id: u64,
        project: String,
        app: Option<AppHandle>,
        stdin: Arc<Mutex<ChildStdin>>,
        label: String,
        initialization_options: Option<Value>,
    ) -> Arc<Self> {
        Arc::new(Self {
            id,
            initialization_options,
            project,
            app,
            stdin,
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            cancel_map: Mutex::new(HashMap::new()),
            early_cancel: Mutex::new(HashSet::new()),
            cancelled: Mutex::new(HashSet::new()),
            capabilities: Mutex::new(json!({})),
            server_name: Mutex::new(label),
            documents: Mutex::new(HashSet::new()),
            progress: Mutex::new(HashMap::new()),
            diagnostics: Mutex::new(HashMap::new()),
            diag_scheduled: Mutex::new(HashSet::new()),
            apply_edits: Mutex::new(HashMap::new()),
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
        })
    }

    fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
        mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn write(&self, message: &Value) -> Result<(), String> {
        if self.closed.load(Ordering::SeqCst) {
            return Err("The language server is not running.".into());
        }
        write_frame(&self.stdin, &message.to_string())
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    fn reply(&self, id: &Value, result: Value) {
        let _ = self.write(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn reply_error(&self, id: &Value, code: i64, message: &str) {
        let _ = self.write(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }));
    }

    pub fn fail_all(&self, reason: &str) {
        self.closed.store(true, Ordering::SeqCst);
        self.ready.store(false, Ordering::SeqCst);
        let pending = std::mem::take(&mut *Self::lock(&self.pending));
        for (_, sender) in pending {
            let _ = sender.send(Err((-32099, reason.to_string())));
        }
    }

    pub fn handle(&self, body: &[u8]) {
        let Ok(message) = serde_json::from_slice::<Value>(body) else {
            return;
        };
        let method = message.get("method").and_then(Value::as_str);
        let id = message.get("id");
        if let (Some(method), Some(id)) = (method, id) {
            if !id.is_null() {
                self.answer(method, id, message.get("params").cloned().unwrap_or(Value::Null));
                return;
            }
        }
        if let Some(method) = method {
            self.on_notification(method, message.get("params").cloned().unwrap_or(Value::Null));
            return;
        }
        let Some(id) = message.get("id").and_then(json_id) else {
            return;
        };
        let Some(sender) = Self::lock(&self.pending).remove(&id) else {
            return;
        };
        if let Some(error) = message.get("error") {
            let code = error.get("code").and_then(Value::as_i64).unwrap_or(-32000);
            let text = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Language server request failed.")
                .to_string();
            let _ = sender.send(Err((code, text)));
        } else {
            let _ = sender.send(Ok(message.get("result").cloned().unwrap_or(Value::Null)));
        }
    }

    fn answer(&self, method: &str, id: &Value, params: Value) {
        match method {
            "workspace/configuration" => {
                let count = params
                    .get("items")
                    .and_then(Value::as_array)
                    .map(|items| items.len())
                    .unwrap_or(0);
                self.reply(id, Value::Array(vec![Value::Null; count]));
            }
            "workspace/workspaceFolders" => {
                self.reply(
                    id,
                    json!([{ "uri": file_uri(&self.project), "name": folder_name(&self.project) }]),
                );
            }
            "client/registerCapability" | "client/unregisterCapability" | "window/workDoneProgress/create" => {
                self.reply(id, Value::Null);
            }
            "workspace/applyEdit" => {
                let Some(app) = &self.app else {
                    self.reply(id, json!({"applied":false,"failureReason":"Remote edits require review."}));
                    return;
                };
                let request_id = id_key(id);
                Self::lock(&self.apply_edits).insert(request_id.clone(), id.clone());
                let edit = params.get("edit").cloned().unwrap_or(Value::Null);
                let _ = app.emit(
                    "lsp-apply-edit",
                    LspApplyEditEvent {
                        id: self.id,
                        request_id,
                        edit,
                    },
                );
            }
            "window/showMessageRequest" => {
                if let Some(app) = &self.app && let Some(text) = params.get("message").and_then(Value::as_str) {
                    let _ = app.emit(
                        "lsp-log",
                        LspLogEvent {
                            id: self.id,
                            line: text.to_string(),
                        },
                    );
                }
                self.reply(id, Value::Null);
            }
            "window/showDocument" => self.reply(id, json!({ "success": false })),
            _ => self.reply_error(id, METHOD_NOT_FOUND, &format!("Unhandled method {method}")),
        }
    }

    fn on_notification(&self, method: &str, params: Value) {
        match method {
            "textDocument/publishDiagnostics" => {
                let uri = params.get("uri").and_then(Value::as_str).unwrap_or("").to_string();
                let diagnostics = params.get("diagnostics").cloned().unwrap_or_else(|| json!([]));
                self.queue_diagnostics(uri, diagnostics);
            }
            "window/logMessage" | "window/showMessage" => {
                if let Some(app) = &self.app && let Some(text) = params.get("message").and_then(Value::as_str) {
                    let _ = app.emit(
                        "lsp-log",
                        LspLogEvent {
                            id: self.id,
                            line: text.to_string(),
                        },
                    );
                }
            }
            "$/progress" => self.on_progress(params),
            _ => {}
        }
    }

    fn on_progress(&self, params: Value) {
        let Some(token) = params.get("token") else {
            return;
        };
        let token = token_key(token);
        let Some(value) = params.get("value") else {
            return;
        };
        let mut progress = Self::lock(&self.progress);
        if value.get("kind").and_then(Value::as_str) == Some("end") {
            progress.remove(&token);
        } else {
            let title = value
                .get("title")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| progress.get(&token).and_then(|current| current.split(':').next().map(str::to_string)))
                .unwrap_or_else(|| "Working".into());
            let percent = value.get("percentage").and_then(Value::as_f64).map(|amount| format!("{}%", amount.round() as i64));
            let detail = [value.get("message").and_then(Value::as_str).map(str::to_string), percent]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" ");
            progress.insert(token, if detail.is_empty() { title } else { format!("{title}: {detail}") });
        }
        let latest = progress.values().last().cloned();
        drop(progress);
        if let Some(app) = &self.app {
            let _ = app.emit("lsp-progress", LspProgressEvent { id: self.id, text: latest });
        }
    }

    fn queue_diagnostics(&self, uri: String, diagnostics: Value) {
        if uri.is_empty() {
            return;
        }
        if self.app.is_none() && !Self::lock(&self.documents).contains(&uri) { return; }
        Self::lock(&self.diagnostics).insert(uri.clone(), diagnostics);
        let Some(app) = self.app.clone() else { return };
        let mut scheduled = Self::lock(&self.diag_scheduled);
        if !scheduled.insert(uri.clone()) {
            return;
        }
        drop(scheduled);
        let id = self.id;
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(DIAGNOSTIC_COALESCE_MS));
            crate::lsp::emit_coalesced_diagnostics(id, &uri, app);
        });
    }

    pub fn take_diagnostics(&self, uri: &str) -> Option<Value> {
        Self::lock(&self.diag_scheduled).remove(uri);
        Self::lock(&self.diagnostics).get(uri).cloned()
    }

    pub fn emit_diagnostics(&self, uri: &str, diagnostics: Value) {
        let Some(app) = &self.app else { return };
        let _ = app.emit(
            "lsp-diagnostics",
            LspDiagnosticsEvent {
                id: self.id,
                uri: uri.to_string(),
                diagnostics,
            },
        );
    }

    fn request_value(&self, method: &str, params: Value, timeout: Duration, cancel_id: Option<&str>) -> Result<Value, String> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(encode_error(-32099, "The language server is not running."));
        }
        if let Some(cancel_id) = cancel_id {
            if Self::lock(&self.early_cancel).remove(cancel_id) {
                return Err(encode_error(-32800, &format!("{method} was cancelled")));
            }
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        if let Some(cancel_id) = cancel_id {
            Self::lock(&self.cancel_map).insert(cancel_id.to_string(), id);
        }
        let (sender, receiver) = mpsc::channel();
        Self::lock(&self.pending).insert(id, sender);
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        let result = wait_reply(&receiver, timeout, || Self::lock(&self.cancelled).contains(&id));
        Self::lock(&self.pending).remove(&id);
        if let Some(cancel_id) = cancel_id {
            Self::lock(&self.cancel_map).remove(cancel_id);
        }
        Self::lock(&self.cancelled).remove(&id);
        match result {
            Wait::Ready(Ok(value)) => Ok(value),
            Wait::Ready(Err((code, message))) => Err(encode_error(code, &message)),
            Wait::Cancelled => {
                let _ = self.notify("$/cancelRequest", json!({ "id": id }));
                Err(encode_error(-32800, &format!("{method} was cancelled")))
            }
            Wait::Timeout => {
                let _ = self.notify("$/cancelRequest", json!({ "id": id }));
                Err(encode_error(-32800, &format!("{method} timed out")))
            }
            Wait::Closed => Err(encode_error(-32099, "The language server stopped.")),
        }
    }

    pub fn cancel(&self, cancel_id: &str) {
        if let Some(id) = Self::lock(&self.cancel_map).get(cancel_id).copied() {
            Self::lock(&self.cancelled).insert(id);
            let _ = self.notify("$/cancelRequest", json!({ "id": id }));
        } else {
            Self::lock(&self.early_cancel).insert(cancel_id.to_string());
        }
    }

    pub fn initialize(&self, locale: &str) -> Result<LspInitializeInfo, String> {
        if self.ready.load(Ordering::SeqCst) {
            return Ok(LspInitializeInfo {
                capabilities: Self::lock(&self.capabilities).clone(),
                server_name: Self::lock(&self.server_name).clone(),
            });
        }
        let root_uri = file_uri(&self.project);
        let mut params = json!({
            "processId": null,
            "clientInfo": { "name": "ce-ade" },
            "locale": locale,
            "rootPath": self.project,
            "rootUri": root_uri,
            "workspaceFolders": [{ "uri": root_uri, "name": folder_name(&self.project) }],
            "capabilities": client_capabilities(),
            "trace": "off",
        });
        if let Some(options) = &self.initialization_options {
            params["initializationOptions"] = options.clone();
        }
        let result = self.request_value("initialize", params, INITIALIZE_TIMEOUT, None)?;
        let capabilities = result.get("capabilities").cloned().unwrap_or_else(|| json!({}));
        *Self::lock(&self.capabilities) = capabilities.clone();
        if let Some(name) = result.pointer("/serverInfo/name").and_then(Value::as_str) {
            let version = result.pointer("/serverInfo/version").and_then(Value::as_str);
            *Self::lock(&self.server_name) = match version {
                Some(version) => format!("{name} {version}"),
                None => name.to_string(),
            };
        }
        self.notify("initialized", json!({}))?;
        self.notify("workspace/didChangeConfiguration", json!({ "settings": {} }))?;
        self.ready.store(true, Ordering::SeqCst);
        Ok(LspInitializeInfo {
            capabilities,
            server_name: Self::lock(&self.server_name).clone(),
        })
    }

    pub fn request(&self, method: &str, params: Value, cancel_id: Option<String>, timeout_ms: Option<u64>) -> Result<Value, String> {
        let timeout = timeout_ms.map(Duration::from_millis).unwrap_or(REQUEST_TIMEOUT);
        self.request_value(method, params, timeout, cancel_id.as_deref())
    }

    fn sync_kind(&self) -> i64 {
        match Self::lock(&self.capabilities).get("textDocumentSync") {
            Some(Value::Number(number)) => number.as_i64().unwrap_or(0),
            Some(Value::Object(map)) => map.get("change").and_then(Value::as_i64).unwrap_or(0),
            _ => 0,
        }
    }

    fn sends_open_close(&self) -> bool {
        match Self::lock(&self.capabilities).get("textDocumentSync") {
            Some(Value::Number(number)) => number.as_i64().unwrap_or(0) > 0,
            Some(Value::Object(map)) => map
                .get("openClose")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| map.contains_key("change")),
            _ => false,
        }
    }

    fn save_include_text(&self) -> bool {
        Self::lock(&self.capabilities)
            .get("textDocumentSync")
            .and_then(|sync| sync.get("save"))
            .and_then(|save| save.get("includeText"))
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }

    pub fn document_open(&self, uri: String, language_id: String, version: i32, text: String) -> Result<(), String> {
        if !Self::lock(&self.documents).insert(uri.clone()) {
            return Ok(());
        }
        if !self.sends_open_close() {
            return Ok(());
        }
        self.notify(
            "textDocument/didOpen",
            json!({
                "textDocument": { "uri": uri, "languageId": language_id, "version": version, "text": text }
            }),
        )
    }

    pub fn document_change(&self, uri: String, version: i32, text: String, changes: Vec<Value>) -> Result<(), String> {
        if !self.sends_open_close() || self.sync_kind() == 0 {
            return Ok(());
        }
        if !Self::lock(&self.documents).contains(&uri) {
            return Ok(());
        }
        let content_changes = if self.sync_kind() == 2 {
            Value::Array(changes)
        } else {
            json!([{ "text": text }])
        };
        self.notify(
            "textDocument/didChange",
            json!({
                "textDocument": { "uri": uri, "version": version },
                "contentChanges": content_changes,
            }),
        )
    }

    pub fn document_save(&self, uri: String, text: String) -> Result<(), String> {
        if !Self::lock(&self.documents).contains(&uri) {
            return Ok(());
        }
        let params = if self.save_include_text() {
            json!({ "textDocument": { "uri": uri }, "text": text })
        } else {
            json!({ "textDocument": { "uri": uri } })
        };
        self.notify("textDocument/didSave", params)
    }

    pub fn document_close(&self, uri: String) -> Result<(), String> {
        if !Self::lock(&self.documents).remove(&uri) {
            return Ok(());
        }
        if !self.sends_open_close() {
            return Ok(());
        }
        self.notify("textDocument/didClose", json!({ "textDocument": { "uri": uri } }))
    }

    pub fn files_changed(&self, uris: Vec<String>) -> Result<(), String> {
        if uris.is_empty() {
            return Ok(());
        }
        let changes: Vec<Value> = uris.into_iter().map(|uri| json!({ "uri": uri, "type": 2 })).collect();
        self.notify("workspace/didChangeWatchedFiles", json!({ "changes": changes }))
    }

    pub fn apply_edit_reply(&self, request_id: &str, applied: bool) -> Result<(), String> {
        let Some(id) = Self::lock(&self.apply_edits).remove(request_id) else {
            return Ok(());
        };
        self.reply(&id, json!({ "applied": applied }));
        Ok(())
    }

    pub fn shutdown(&self) -> Result<(), String> {
        if self.ready.load(Ordering::SeqCst) {
            let _ = self.request_value("shutdown", Value::Null, Duration::from_secs(3), None);
            let _ = self.notify("exit", Value::Null);
        }
        self.fail_all("The language server was stopped.");
        Ok(())
    }
}

enum Wait {
    Ready(Reply),
    Cancelled,
    Timeout,
    Closed,
}

fn wait_reply(receiver: &Receiver<Reply>, timeout: Duration, cancelled: impl Fn() -> bool) -> Wait {
    let deadline = Instant::now() + timeout;
    loop {
        if cancelled() {
            return Wait::Cancelled;
        }
        let slice = Duration::from_millis(40);
        match receiver.recv_timeout(slice) {
            Ok(reply) => return Wait::Ready(reply),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Wait::Closed,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if Instant::now() >= deadline {
                    return Wait::Timeout;
                }
            }
        }
    }
}

pub fn encode_error(code: i64, message: &str) -> String {
    format!("lsp:{code}:{message}")
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn correlate_response(pending: &HashMap<u64, String>, id: u64) -> Option<&String> {
    pending.get(&id)
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn coalesce_diagnostics(store: &mut HashMap<String, Value>, uri: &str, diagnostics: Value) -> Value {
    store.insert(uri.to_string(), diagnostics);
    store.get(uri).cloned().unwrap_or(Value::Null)
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn parse_framed_message(body: &[u8]) -> Option<Value> {
    serde_json::from_slice(body).ok()
}

fn json_id(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_i64().and_then(|id| u64::try_from(id).ok()))
}

fn id_key(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        other => other.to_string(),
    }
}

fn token_key(value: &Value) -> String {
    id_key(value)
}

fn folder_name(path: &str) -> String {
    path.split(['/', '\\'])
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

fn file_uri(path: &str) -> String {
    url::Url::from_file_path(path)
        .map(|url| url.to_string())
        .unwrap_or_else(|_| format!("file://{}", path.replace('\\', "/")))
}

fn client_capabilities() -> Value {
    json!({
        "general": { "positionEncodings": ["utf-16"] },
        "window": { "workDoneProgress": true, "showMessage": {} },
        "workspace": {
            "applyEdit": true,
            "configuration": true,
            "workspaceFolders": true,
            "workspaceEdit": { "documentChanges": true },
            "didChangeWatchedFiles": { "dynamicRegistration": true },
            "didChangeConfiguration": { "dynamicRegistration": false }
        },
        "textDocument": {
            "synchronization": { "didSave": true, "willSave": false, "dynamicRegistration": false },
            "completion": {
                "contextSupport": true,
                "completionItem": {
                    "snippetSupport": true,
                    "documentationFormat": ["markdown", "plaintext"],
                    "deprecatedSupport": true,
                    "preselectSupport": true,
                    "insertReplaceSupport": true,
                    "labelDetailsSupport": true,
                    "tagSupport": { "valueSet": [1] },
                    "resolveSupport": { "properties": ["documentation", "detail", "additionalTextEdits"] }
                },
                "completionList": { "itemDefaults": ["commitCharacters", "editRange", "insertTextFormat", "data"] }
            },
            "hover": { "contentFormat": ["markdown", "plaintext"] },
            "signatureHelp": {
                "contextSupport": true,
                "signatureInformation": {
                    "documentationFormat": ["markdown", "plaintext"],
                    "parameterInformation": { "labelOffsetSupport": true },
                    "activeParameterSupport": true
                }
            },
            "definition": { "linkSupport": true },
            "typeDefinition": { "linkSupport": true },
            "implementation": { "linkSupport": true },
            "references": {},
            "documentHighlight": {},
            "documentSymbol": { "hierarchicalDocumentSymbolSupport": true, "tagSupport": { "valueSet": [1] } },
            "formatting": {},
            "rangeFormatting": {},
            "rename": { "prepareSupport": true },
            "codeAction": {
                "isPreferredSupport": true,
                "disabledSupport": true,
                "dataSupport": true,
                "resolveSupport": { "properties": ["edit", "command"] },
                "codeActionLiteralSupport": {
                    "codeActionKind": {
                        "valueSet": ["", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source", "source.organizeImports", "source.fixAll", "source.addMissingImports"]
                    }
                }
            },
            "publishDiagnostics": { "relatedInformation": true, "tagSupport": { "valueSet": [1, 2] }, "codeDescriptionSupport": true },
            "inlayHint": {},
            "semanticTokens": {
                "requests": { "full": true, "range": false },
                "tokenTypes": [
                    "namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter",
                    "variable", "property", "enumMember", "event", "function", "method", "macro", "keyword",
                    "modifier", "comment", "string", "number", "regexp", "operator", "decorator"
                ],
                "tokenModifiers": [
                    "declaration", "definition", "readonly", "static", "deprecated", "abstract", "async",
                    "modification", "documentation", "defaultLibrary"
                ],
                "formats": ["relative"],
                "multilineTokenSupport": false,
                "overlappingTokenSupport": false
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::{coalesce_diagnostics, correlate_response, parse_framed_message};
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn responses_match_the_request_that_started_them() {
        let mut pending = HashMap::new();
        pending.insert(4, "textDocument/hover".to_string());
        pending.insert(5, "textDocument/completion".to_string());
        assert_eq!(correlate_response(&pending, 5).map(String::as_str), Some("textDocument/completion"));
        assert!(correlate_response(&pending, 9).is_none());
        pending.remove(&5);
        assert!(correlate_response(&pending, 5).is_none());
        assert_eq!(correlate_response(&pending, 4).map(String::as_str), Some("textDocument/hover"));
    }

    #[test]
    fn diagnostics_keep_the_latest_payload_for_each_document() {
        let mut store = HashMap::new();
        coalesce_diagnostics(&mut store, "file:///a.rs", json!([{ "message": "first" }]));
        let latest = coalesce_diagnostics(&mut store, "file:///a.rs", json!([{ "message": "second" }]));
        coalesce_diagnostics(&mut store, "file:///b.rs", json!([{ "message": "other" }]));
        assert_eq!(latest, json!([{ "message": "second" }]));
        assert_eq!(store.get("file:///a.rs"), Some(&json!([{ "message": "second" }])));
        assert_eq!(store.len(), 2);
    }

    #[test]
    fn framed_bodies_parse_as_json_rpc() {
        let message = parse_framed_message(br#"{"jsonrpc":"2.0","id":1,"result":{}}"#).unwrap();
        assert_eq!(message.get("id").and_then(|id| id.as_u64()), Some(1));
        assert!(parse_framed_message(b"not-json").is_none());
    }
}
