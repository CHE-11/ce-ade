//! Read-only AI Chat. Calls an OpenAI-compatible gateway and stores conversations beside settings.
//! Keys stay in the OS credential manager. Nothing here starts acpx or writes project files.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{DebounceEventResult, Debouncer, RecommendedCache, new_debouncer};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use crate::app_settings::{self, AiChatSettings};

const KEYRING_SERVICE: &str = "ce-ade";
const FOLDER_NAME: &str = "ai-chat";
const INDEX_FILE: &str = "index.json";
const MAX_CONVERSATIONS: usize = 400;
const MAX_MESSAGES: usize = 200;
const MAX_FILE_CHARS: usize = 80_000;
const MAX_ATTACH_CHARS: usize = 240_000;
const MAX_HISTORY_CHARS: usize = 48_000;
const MAX_FOLDER_ENTRIES: usize = 40;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const SYSTEM_PROMPT: &str = "You are a read-only chat assistant inside ce-ade. Answer the user from the conversation and any attached file contents. You cannot edit files, run commands, or call tools. Do not claim that you changed, created, or deleted a file. If a file was not attached, say so instead of inventing its contents.";

static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());
static ID_SEQ: AtomicU64 = AtomicU64::new(1);
static TURNS: OnceLock<Mutex<HashMap<String, Turn>>> = OnceLock::new();
static WATCHER: OnceLock<Mutex<Option<ChatWatcher>>> = OnceLock::new();

type ChatWatcher = Debouncer<RecommendedWatcher, RecommendedCache>;

struct Turn {
    cancel: std::sync::Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatKeyState {
    pub provider: String,
    pub configured: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatStatus {
    pub provider: String,
    pub configured: bool,
    pub keys: Vec<AiChatKeyState>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatModel {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatAttachment {
    pub path: String,
    #[serde(default)]
    pub folder: bool,
    #[serde(default)]
    pub selection: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub created_at: u64,
    #[serde(default)]
    pub attachments: Vec<AiChatAttachment>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatSummary {
    pub id: String,
    pub title: String,
    pub project: String,
    pub provider: String,
    pub model: String,
    pub updated_at: u64,
    #[serde(default)]
    pub unread: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatConversation {
    pub id: String,
    pub title: String,
    pub project: String,
    pub provider: String,
    pub model: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub unread: bool,
    #[serde(default)]
    pub messages: Vec<AiChatMessage>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatSend {
    #[serde(default)]
    pub conversation_id: String,
    #[serde(default)]
    pub project: String,
    pub text: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub attachments: Vec<AiChatAttachment>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatTurn {
    pub turn_id: String,
    pub conversation: AiChatConversation,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatEvent {
    turn_id: String,
    conversation_id: String,
    kind: String,
    text: String,
    message: Option<String>,
}

pub fn status(app: &AppHandle) -> Result<AiChatStatus, String> {
    let settings = chat_settings(app)?;
    let mut keys = Vec::new();
    for provider in ["vercel", "openrouter", "cloudflare", "requesty", "litellm"] {
        keys.push(AiChatKeyState {
            provider: provider.to_string(),
            configured: read_key(provider)?.is_some(),
        });
    }
    let configured = keys
        .iter()
        .any(|key| key.provider == settings.provider && key.configured);
    Ok(AiChatStatus {
        provider: settings.provider,
        configured,
        keys,
    })
}

pub fn save_key(provider: &str, key: &str) -> Result<(), String> {
    let provider = normalize_provider(provider)?;
    let key = key.trim();
    if key.is_empty() {
        return Err("Enter an API key.".into());
    }
    with_credential_lock(|| {
        keyring::Entry::new(KEYRING_SERVICE, &key_user(provider))
            .map_err(|error| credential_error("open", &error))?
            .set_password(key)
            .map_err(|error| credential_error("save", &error))
    })
}

pub fn clear_key(provider: &str) -> Result<(), String> {
    let provider = normalize_provider(provider)?;
    with_credential_lock(|| {
        match keyring::Entry::new(KEYRING_SERVICE, &key_user(provider))
            .map_err(|error| credential_error("open", &error))?
            .delete_credential()
        {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(credential_error("remove", &error)),
        }
    })
}

pub async fn list_models(app: AppHandle, provider: Option<String>) -> Result<Vec<AiChatModel>, String> {
    let mut settings = chat_settings(&app)?;
    if let Some(provider) = provider {
        settings.provider = normalize_provider(&provider)?.to_string();
    }
    let key = require_key(&settings.provider)?;
    let base = provider_base(&settings)?;
    let client = http_client()?;
    let response = client
        .get(format!("{base}/models"))
        .header("Authorization", format!("Bearer {key}"))
        .send()
        .await
        .map_err(|error| format!("Could not list models: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Could not read the model list: {error}"))?;
    if !status.is_success() {
        return Err(gateway_error(status.as_u16(), &body));
    }
    let value: Value = serde_json::from_str(&body).map_err(|_| "The model list was not JSON.".to_string())?;
    let mut models = Vec::new();
    if let Some(items) = value.get("data").and_then(Value::as_array) {
        for item in items {
            let Some(id) = item.get("id").and_then(Value::as_str) else {
                continue;
            };
            let id = id.trim();
            if id.is_empty() || skip_model(id) {
                continue;
            }
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(id)
                .trim()
                .to_string();
            models.push(AiChatModel {
                id: id.to_string(),
                name: if name.is_empty() { id.to_string() } else { name },
            });
        }
    }
    models.sort_by(|left, right| left.id.cmp(&right.id));
    models.truncate(400);
    Ok(models)
}

pub async fn send(app: AppHandle, request: AiChatSend) -> Result<AiChatTurn, String> {
    let text = request.text.trim().to_string();
    if text.is_empty() && request.attachments.is_empty() {
        return Err("Write a message first.".into());
    }
    let settings = chat_settings(&app)?;
    let key = require_key(&settings.provider)?;
    let base = provider_base(&settings)?;
    let model = chosen_model(&settings, &request.model);
    if model.is_empty() {
        return Err("Choose a model in AI Chat.".into());
    }
    let folder = chat_folder(&app)?;
    let mut conversation = if request.conversation_id.trim().is_empty() {
        new_conversation(&request.project, &settings.provider, &model)
    } else {
        load_conversation(&folder, request.conversation_id.trim())?
    };
    let context = tauri::async_runtime::spawn_blocking({
        let project = request.project.clone();
        let attachments = request.attachments.clone();
        move || attachment_context(&project, &attachments)
    })
    .await
    .map_err(|error| error.to_string())??;

    let now = now_ms();
    let user = AiChatMessage {
        id: new_id(),
        role: "user".into(),
        text: if text.is_empty() {
            "Please look at the attached context.".into()
        } else {
            text
        },
        created_at: now,
        attachments: request.attachments,
    };
    if conversation.title.trim().is_empty() || conversation.title == "New chat" {
        conversation.title = title_from(&user.text);
    }
    conversation.project = request.project;
    conversation.provider = settings.provider.clone();
    conversation.model = model.clone();
    conversation.updated_at = now;
    conversation.unread = false;
    conversation.messages.push(user);
    trim_messages(&mut conversation);
    save_conversation(&folder, &conversation)?;

    let turn_id = new_id();
    let cancel = std::sync::Arc::new(AtomicBool::new(false));
    turns().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(
        turn_id.clone(),
        Turn {
            cancel: cancel.clone(),
        },
    );

    let turn = turn_id.clone();
    let app_handle = app.clone();
    let history = conversation.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = stream_reply(&app_handle, &turn, &history, &base, &key, &model, &context, cancel).await;
        finish_turn(&app_handle, &turn, &history.id, outcome);
    });

    Ok(AiChatTurn {
        turn_id,
        conversation,
    })
}

pub fn cancel(turn_id: &str) -> Result<(), String> {
    let guard = turns().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(turn) = guard.get(turn_id) {
        turn.cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

pub fn list(app: &AppHandle, project: &str) -> Result<Vec<AiChatSummary>, String> {
    let folder = chat_folder(app)?;
    let mut items = read_index(&folder)?;
    let project = project.trim();
    items.retain(|item| {
        if project.is_empty() {
            item.project.trim().is_empty()
        } else {
            same_path(&item.project, project)
        }
    });
    items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    Ok(items)
}

pub fn load(app: &AppHandle, id: &str) -> Result<AiChatConversation, String> {
    load_conversation(&chat_folder(app)?, id)
}

pub fn save(app: &AppHandle, mut conversation: AiChatConversation) -> Result<AiChatConversation, String> {
    let folder = chat_folder(app)?;
    if conversation.id.trim().is_empty() {
        conversation.id = new_id();
        conversation.created_at = now_ms();
    }
    check_id(&conversation.id)?;
    conversation.updated_at = now_ms();
    trim_messages(&mut conversation);
    save_conversation(&folder, &conversation)?;
    Ok(conversation)
}

pub fn delete(app: &AppHandle, id: &str) -> Result<(), String> {
    let folder = chat_folder(app)?;
    check_id(id)?;
    let path = conversation_path(&folder, id);
    if path.is_file() {
        fs::remove_file(&path).map_err(|error| format!("Could not delete the chat: {error}"))?;
    }
    let mut index = read_index(&folder)?;
    index.retain(|item| item.id != id);
    write_index(&folder, &index)
}

pub fn rename(app: &AppHandle, id: &str, title: &str) -> Result<AiChatConversation, String> {
    let folder = chat_folder(app)?;
    let mut conversation = load_conversation(&folder, id)?;
    let title = title.trim();
    conversation.title = if title.is_empty() {
        "New chat".into()
    } else {
        title.chars().take(80).collect()
    };
    conversation.updated_at = now_ms();
    save_conversation(&folder, &conversation)?;
    Ok(conversation)
}

pub fn mark_read(app: &AppHandle, id: &str) -> Result<(), String> {
    let folder = chat_folder(app)?;
    let mut conversation = load_conversation(&folder, id)?;
    if !conversation.unread {
        return Ok(());
    }
    conversation.unread = false;
    save_conversation(&folder, &conversation)
}

pub fn watch(app: AppHandle) -> Result<(), String> {
    let folder = chat_folder(&app)?;
    fs::create_dir_all(folder.join("conversations")).map_err(|error| format!("Could not open AI Chat history: {error}"))?;
    let mut slot = watcher_slot().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if slot.is_some() {
        return Ok(());
    }
    let emit = app.clone();
    let mut watcher = new_debouncer(Duration::from_millis(250), None, move |result: DebounceEventResult| {
        if result.is_ok() {
            let _ = emit.emit("ai-chat-changed", ());
        }
    })
    .map_err(|error| format!("Could not watch AI Chat history: {error}"))?;
    watcher
        .watch(&folder, RecursiveMode::Recursive)
        .map_err(|error| format!("Could not watch AI Chat history: {error}"))?;
    *slot = Some(watcher);
    Ok(())
}

pub fn unwatch() {
    let mut slot = watcher_slot().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = None;
}

async fn stream_reply(
    app: &AppHandle,
    turn_id: &str,
    conversation: &AiChatConversation,
    base: &str,
    key: &str,
    model: &str,
    context: &str,
    cancel: std::sync::Arc<AtomicBool>,
) -> StreamOutcome {
    let client = match http_client() {
        Ok(client) => client,
        Err(error) => return StreamOutcome::Failed(error),
    };
    let body = json!({
        "model": model,
        "stream": true,
        "messages": request_messages(conversation, context),
    });
    let response = match client
        .post(format!("{base}/chat/completions"))
        .header("Authorization", format!("Bearer {key}"))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => return StreamOutcome::Failed(format!("The chat request failed: {error}")),
    };
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return StreamOutcome::Failed(gateway_error(status.as_u16(), &body));
    }

    let mut stream = response.bytes_stream();
    let mut parser = SseParser::default();
    let mut reply = String::new();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            return StreamOutcome::Cancelled(reply);
        }
        let bytes = match chunk {
            Ok(bytes) => bytes,
            Err(error) => return StreamOutcome::Failed(format!("The reply stream stopped: {error}")),
        };
        for event in parser.push(&bytes) {
            match event {
                SseEvent::Done => return StreamOutcome::Done(reply),
                SseEvent::Delta(delta) => {
                    if delta.is_empty() {
                        continue;
                    }
                    reply.push_str(&delta);
                    emit_event(app, turn_id, &conversation.id, "delta", &delta, None);
                }
            }
        }
    }
    if cancel.load(Ordering::SeqCst) {
        StreamOutcome::Cancelled(reply)
    } else {
        StreamOutcome::Done(reply)
    }
}

enum StreamOutcome {
    Done(String),
    Cancelled(String),
    Failed(String),
}

fn finish_turn(app: &AppHandle, turn_id: &str, conversation_id: &str, outcome: StreamOutcome) {
    turns()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(turn_id);
    let Ok(folder) = chat_folder(app) else {
        return;
    };
    let Ok(mut conversation) = load_conversation(&folder, conversation_id) else {
        return;
    };
    let now = now_ms();
    conversation.updated_at = now;
    match outcome {
        StreamOutcome::Done(text) => {
            conversation.messages.push(AiChatMessage {
                id: new_id(),
                role: "assistant".into(),
                text,
                created_at: now,
                attachments: Vec::new(),
            });
            conversation.unread = true;
            let _ = save_conversation(&folder, &conversation);
            emit_event(app, turn_id, conversation_id, "done", &conversation.messages.last().map(|item| item.text.clone()).unwrap_or_default(), None);
        }
        StreamOutcome::Cancelled(text) => {
            if !text.is_empty() {
                conversation.messages.push(AiChatMessage {
                    id: new_id(),
                    role: "assistant".into(),
                    text,
                    created_at: now,
                    attachments: Vec::new(),
                });
            }
            conversation.unread = true;
            let _ = save_conversation(&folder, &conversation);
            emit_event(app, turn_id, conversation_id, "cancelled", "", Some("The reply was cancelled.".into()));
        }
        StreamOutcome::Failed(message) => {
            conversation.messages.push(AiChatMessage {
                id: new_id(),
                role: "error".into(),
                text: message.clone(),
                created_at: now,
                attachments: Vec::new(),
            });
            conversation.unread = true;
            let _ = save_conversation(&folder, &conversation);
            emit_event(app, turn_id, conversation_id, "error", "", Some(message));
        }
    }
}

fn emit_event(app: &AppHandle, turn_id: &str, conversation_id: &str, kind: &str, text: &str, message: Option<String>) {
    let _ = app.emit(
        "ai-chat-event",
        AiChatEvent {
            turn_id: turn_id.to_string(),
            conversation_id: conversation_id.to_string(),
            kind: kind.to_string(),
            text: text.to_string(),
            message,
        },
    );
}

fn request_messages(conversation: &AiChatConversation, context: &str) -> Vec<Value> {
    let mut messages = vec![json!({ "role": "system", "content": SYSTEM_PROMPT })];
    let mut budget = MAX_HISTORY_CHARS;
    let mut kept = Vec::new();
    for message in conversation.messages.iter().rev() {
        if message.role != "user" && message.role != "assistant" {
            continue;
        }
        let size = message.text.len();
        if size > budget && !kept.is_empty() {
            break;
        }
        budget = budget.saturating_sub(size);
        kept.push(message);
    }
    kept.reverse();
    for (index, message) in kept.iter().enumerate() {
        let mut content = message.text.clone();
        if index + 1 == kept.len() && message.role == "user" && !context.is_empty() {
            content.push_str("\n\nAttached context:\n");
            content.push_str(context);
        }
        messages.push(json!({ "role": message.role, "content": content }));
    }
    messages
}

fn attachment_context(project: &str, attachments: &[AiChatAttachment]) -> Result<String, String> {
    if attachments.is_empty() {
        return Ok(String::new());
    }
    if project.trim().is_empty() {
        return Err("Open a project to attach files.".into());
    }
    let root = Path::new(project);
    let mut parts = Vec::new();
    let mut used = 0usize;
    for attachment in attachments {
        if used >= MAX_ATTACH_CHARS {
            parts.push("Further attachments were left out because the context is full.".into());
            break;
        }
        let piece = if let Some(selection) = attachment.selection.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
            format!("Selection from {}:\n{}", attachment.path, clip_chars(selection, MAX_FILE_CHARS))
        } else if attachment.folder {
            folder_listing(root, &attachment.path)?
        } else {
            file_excerpt(root, &attachment.path)?
        };
        used = used.saturating_add(piece.len());
        parts.push(piece);
    }
    Ok(parts.join("\n\n"))
}

fn file_excerpt(root: &Path, relative: &str) -> Result<String, String> {
    let relative = safe_relative(relative)?;
    if let Some(reason) = crate::agent_ignore::block_reason(root, &relative) {
        return Err(reason);
    }
    let file = crate::fs_edit::read_text_file(root, &relative)?;
    if file.binary {
        return Ok(format!("{relative} is a binary file and was not attached."));
    }
    if file.too_large {
        return Ok(format!("{relative} is too large to attach."));
    }
    Ok(format!("File {relative}:\n{}", clip_chars(&file.text, MAX_FILE_CHARS)))
}

fn folder_listing(root: &Path, relative: &str) -> Result<String, String> {
    let relative = safe_relative(relative)?;
    if let Some(reason) = crate::agent_ignore::block_reason(root, &relative) {
        return Err(reason);
    }
    let entries = crate::files::list_directory(root, &relative)?;
    let mut names = Vec::new();
    for entry in entries {
        if names.len() >= MAX_FOLDER_ENTRIES {
            names.push("…".into());
            break;
        }
        if crate::agent_ignore::block_reason(root, &entry.relative_path).is_some() {
            continue;
        }
        names.push(if entry.kind == crate::files::DirKind::Folder {
            format!("{}/", entry.name)
        } else {
            entry.name
        });
    }
    Ok(format!("Folder {relative}:\n{}", names.join("\n")))
}

fn safe_relative(relative: &str) -> Result<String, String> {
    let relative = relative.trim().replace('\\', "/");
    if relative.is_empty() || relative.starts_with('/') || relative.contains(':') {
        return Err("That path is outside the project.".into());
    }
    if relative.split('/').any(|part| part == "..") {
        return Err(format!("{relative} is outside the project."));
    }
    Ok(relative)
}

fn chosen_model(settings: &AiChatSettings, requested: &str) -> String {
    let requested = requested.trim();
    if !requested.is_empty() {
        return requested.to_string();
    }
    settings
        .models
        .get(&settings.provider)
        .map(|model| model.trim().to_string())
        .unwrap_or_default()
}

fn provider_base(settings: &AiChatSettings) -> Result<String, String> {
    match settings.provider.as_str() {
        "vercel" => Ok("https://ai-gateway.vercel.sh/v1".into()),
        "openrouter" => Ok("https://openrouter.ai/api/v1".into()),
        "cloudflare" => {
            let account = settings.cloudflare_account_id.trim();
            if account.is_empty() || !account.chars().all(|ch| ch.is_ascii_alphanumeric()) {
                return Err("Add a Cloudflare account id in AI Chat settings.".into());
            }
            Ok(format!("https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1"))
        }
        "requesty" => {
            if settings.requesty_region == "eu" {
                Ok("https://router.eu.requesty.ai/v1".into())
            } else {
                Ok("https://router.requesty.ai/v1".into())
            }
        }
        "litellm" => litellm_base(&settings.litellm_base_url),
        _ => Err("Choose an AI Chat provider in settings.".into()),
    }
}

fn litellm_base(raw: &str) -> Result<String, String> {
    let raw = raw.trim().trim_end_matches('/');
    let url = url::Url::parse(raw).map_err(|_| "Enter a LiteLLM base URL.".to_string())?;
    let host = url.host_str().unwrap_or("");
    match url.scheme() {
        "https" => {}
        "http" if is_private_host(host) => {}
        "http" => return Err("LiteLLM over http is only allowed for a local or private address.".into()),
        _ => return Err("LiteLLM needs an http or https base URL.".into()),
    }
    Ok(raw.to_string())
}

fn is_private_host(host: &str) -> bool {
    let host = host.trim_matches(|ch| ch == '[' || ch == ']').to_ascii_lowercase();
    if host == "localhost" || host == "::1" || host.ends_with(".local") {
        return true;
    }
    let parts: Vec<u8> = host.split('.').filter_map(|part| part.parse().ok()).collect();
    if parts.len() != 4 {
        return false;
    }
    parts[0] == 10
        || parts[0] == 127
        || (parts[0] == 192 && parts[1] == 168)
        || (parts[0] == 172 && (16..=31).contains(&parts[1]))
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("Could not start the chat client: {error}"))
}

fn chat_settings(app: &AppHandle) -> Result<AiChatSettings, String> {
    Ok(app_settings::app_settings(app)?.ai_chat)
}

fn chat_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = PathBuf::from(app_settings::settings_folder(app)?).join(FOLDER_NAME);
    fs::create_dir_all(folder.join("conversations")).map_err(|error| format!("Could not open AI Chat history: {error}"))?;
    Ok(folder)
}

fn new_conversation(project: &str, provider: &str, model: &str) -> AiChatConversation {
    let now = now_ms();
    AiChatConversation {
        id: new_id(),
        title: "New chat".into(),
        project: project.trim().to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        created_at: now,
        updated_at: now,
        unread: false,
        messages: Vec::new(),
    }
}

fn load_conversation(folder: &Path, id: &str) -> Result<AiChatConversation, String> {
    check_id(id)?;
    let path = conversation_path(folder, id);
    let text = fs::read_to_string(&path).map_err(|_| "That chat is no longer saved.".to_string())?;
    serde_json::from_str(&text).map_err(|_| "That chat could not be read.".to_string())
}

fn save_conversation(folder: &Path, conversation: &AiChatConversation) -> Result<(), String> {
    check_id(&conversation.id)?;
    fs::create_dir_all(folder.join("conversations")).map_err(|error| format!("Could not save the chat: {error}"))?;
    write_json(&conversation_path(folder, &conversation.id), conversation)?;
    let mut index = read_index(folder)?;
    let summary = summary_of(conversation);
    if let Some(existing) = index.iter_mut().find(|item| item.id == conversation.id) {
        *existing = summary;
    } else {
        index.push(summary);
    }
    index.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    if index.len() > MAX_CONVERSATIONS {
        let dropped: Vec<String> = index.split_off(MAX_CONVERSATIONS).into_iter().map(|item| item.id).collect();
        for id in dropped {
            let _ = fs::remove_file(conversation_path(folder, &id));
        }
    }
    write_index(folder, &index)
}

fn read_index(folder: &Path) -> Result<Vec<AiChatSummary>, String> {
    let path = folder.join(INDEX_FILE);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let text = fs::read_to_string(&path).map_err(|error| format!("Could not read AI Chat history: {error}"))?;
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(&text).map_err(|_| "AI Chat history could not be read.".to_string())
}

fn write_index(folder: &Path, index: &[AiChatSummary]) -> Result<(), String> {
    write_json(&folder.join(INDEX_FILE), &index)
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let mut payload = serde_json::to_vec_pretty(value).map_err(|error| format!("Could not save the chat: {error}"))?;
    payload.push(b'\n');
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, &payload).map_err(|error| format!("Could not save the chat: {error}"))?;
    if fs::rename(&temporary, path).is_ok() {
        return Ok(());
    }
    let wrote = fs::write(path, &payload);
    let _ = fs::remove_file(&temporary);
    wrote.map_err(|error| format!("Could not save the chat: {error}"))
}

fn conversation_path(folder: &Path, id: &str) -> PathBuf {
    folder.join("conversations").join(format!("{id}.json"))
}

fn summary_of(conversation: &AiChatConversation) -> AiChatSummary {
    AiChatSummary {
        id: conversation.id.clone(),
        title: conversation.title.clone(),
        project: conversation.project.clone(),
        provider: conversation.provider.clone(),
        model: conversation.model.clone(),
        updated_at: conversation.updated_at,
        unread: conversation.unread,
    }
}

fn trim_messages(conversation: &mut AiChatConversation) {
    if conversation.messages.len() > MAX_MESSAGES {
        let drop = conversation.messages.len() - MAX_MESSAGES;
        conversation.messages.drain(0..drop);
    }
}

fn title_from(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_empty() {
        return "New chat".into();
    }
    flat.chars().take(48).collect()
}

fn clip_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut clipped: String = text.chars().take(max).collect();
    clipped.push_str("\n…");
    clipped
}

fn check_id(id: &str) -> Result<(), String> {
    if id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("That chat id is not valid.".into())
    }
}

fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{:016x}", (nanos as u64) ^ seq.rotate_left(17))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn same_path(left: &str, right: &str) -> bool {
    left.replace('\\', "/").eq_ignore_ascii_case(&right.replace('\\', "/"))
}

fn skip_model(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    ["embed", "whisper", "tts", "dall-e", "moderation", "transcribe"]
        .iter()
        .any(|needle| id.contains(needle))
}

fn gateway_error(status: u16, body: &str) -> String {
    if status == 401 || status == 403 {
        return "The gateway rejected the API key.".into();
    }
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .pointer("/error/message")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| body.chars().take(180).collect());
    if detail.trim().is_empty() {
        format!("The gateway returned HTTP {status}.")
    } else {
        format!("The gateway returned HTTP {status}: {detail}")
    }
}

fn require_key(provider: &str) -> Result<String, String> {
    read_key(provider)?.ok_or_else(|| format!("Add a {} key in AI Chat settings.", provider_label(provider)))
}

fn read_key(provider: &str) -> Result<Option<String>, String> {
    let provider = normalize_provider(provider)?;
    with_credential_lock(|| {
        match keyring::Entry::new(KEYRING_SERVICE, &key_user(provider))
            .map_err(|error| credential_error("open", &error))?
            .get_password()
        {
            Ok(value) => {
                let value = value.trim().to_string();
                Ok(if value.is_empty() { None } else { Some(value) })
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(credential_error("read", &error)),
        }
    })
}

fn normalize_provider(provider: &str) -> Result<&'static str, String> {
    match provider.trim() {
        "vercel" => Ok("vercel"),
        "openrouter" => Ok("openrouter"),
        "cloudflare" => Ok("cloudflare"),
        "requesty" => Ok("requesty"),
        "litellm" => Ok("litellm"),
        _ => Err("Unknown AI Chat provider.".into()),
    }
}

fn key_user(provider: &str) -> String {
    format!("ai-chat-{provider}")
}

fn provider_label(provider: &str) -> &'static str {
    match provider {
        "openrouter" => "OpenRouter",
        "cloudflare" => "Cloudflare AI Gateway",
        "requesty" => "Requesty",
        "litellm" => "LiteLLM",
        _ => "Vercel AI Gateway",
    }
}

fn credential_error(action: &str, error: &keyring::Error) -> String {
    format!("Couldn't {action} the API key in the system credential manager: {error}")
}

fn with_credential_lock<T>(body: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = CREDENTIAL_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    body()
}

fn turns() -> &'static Mutex<HashMap<String, Turn>> {
    TURNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn watcher_slot() -> &'static Mutex<Option<ChatWatcher>> {
    WATCHER.get_or_init(|| Mutex::new(None))
}

#[derive(Default)]
struct SseParser {
    pending: String,
}

enum SseEvent {
    Delta(String),
    Done,
}

impl SseParser {
    fn push(&mut self, bytes: &[u8]) -> Vec<SseEvent> {
        self.pending.push_str(&String::from_utf8_lossy(bytes));
        let mut events = Vec::new();
        while let Some(index) = self.pending.find('\n') {
            let mut line = self.pending[..index].to_string();
            self.pending.drain(..=index);
            if line.ends_with('\r') {
                line.pop();
            }
            if line.is_empty() || line.starts_with(':') {
                continue;
            }
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" {
                events.push(SseEvent::Done);
                continue;
            }
            if let Some(delta) = delta_text(data) {
                events.push(SseEvent::Delta(delta));
            }
        }
        events
    }
}

fn delta_text(data: &str) -> Option<String> {
    let value: Value = serde_json::from_str(data).ok()?;
    let delta = value.pointer("/choices/0/delta")?;
    if delta.get("tool_calls").is_some() && delta.get("content").and_then(Value::as_str).unwrap_or("").is_empty() {
        return None;
    }
    match delta.get("content") {
        Some(Value::String(text)) => Some(text.clone()),
        Some(Value::Array(parts)) => {
            let mut text = String::new();
            for part in parts {
                if let Some(piece) = part.get("text").and_then(Value::as_str) {
                    text.push_str(piece);
                }
            }
            if text.is_empty() { None } else { Some(text) }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_parser_skips_heartbeats_and_stops_at_done() {
        let mut parser = SseParser::default();
        let events = parser.push(
            b": heartbeat\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"id\":\"1\"}]}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\ndata: [DONE]\n",
        );
        let text: String = events
            .iter()
            .filter_map(|event| match event {
                SseEvent::Delta(delta) => Some(delta.as_str()),
                SseEvent::Done => None,
            })
            .collect();
        assert_eq!(text, "Hello");
        assert!(events.iter().any(|event| matches!(event, SseEvent::Done)));
    }

    #[test]
    fn attachment_paths_stay_inside_the_project() {
        assert!(safe_relative("../secret.txt").is_err());
        assert!(safe_relative("C:/Windows/notepad.exe").is_err());
        assert_eq!(safe_relative("src/main.rs").unwrap(), "src/main.rs");
    }

    #[test]
    fn history_round_trip_is_atomic() {
        let folder = std::env::temp_dir().join(format!("ce-ade-ai-chat-{}", now_ms()));
        fs::create_dir_all(folder.join("conversations")).unwrap();
        let mut conversation = new_conversation("C:/work/app", "vercel", "openai/gpt-4o-mini");
        conversation.messages.push(AiChatMessage {
            id: new_id(),
            role: "user".into(),
            text: "What does this file do?".into(),
            created_at: now_ms(),
            attachments: Vec::new(),
        });
        save_conversation(&folder, &conversation).unwrap();
        let loaded = load_conversation(&folder, &conversation.id).unwrap();
        assert_eq!(loaded.title, "New chat");
        assert_eq!(loaded.messages.len(), 1);
        let index = read_index(&folder).unwrap();
        assert_eq!(index.len(), 1);
        assert_eq!(index[0].id, conversation.id);
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn litellm_http_stays_on_private_hosts() {
        assert!(litellm_base("http://127.0.0.1:4000/v1").is_ok());
        assert!(litellm_base("https://llm.example.com/v1").is_ok());
        assert!(litellm_base("http://example.com/v1").is_err());
    }
}
