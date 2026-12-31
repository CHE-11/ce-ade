//! The window's side of ce-ade's agent service. It prepares a turn, sends it to the daemon and
//! follows the events. The daemon keeps going when nobody follows, so a turn can be joined again.
use super::backend::{AgentBackend, Chat};
use super::*;
use crate::agent_permissions::Memory;
use crate::daemon::client::Client;
use crate::daemon::keep_awake;
use crate::daemon::driver::Spec;
use crate::daemon::turn::{Finished, Status};
use crate::daemon::{PROTOCOL, launch};
use chats::Owner;
use host::Rules;
use std::sync::Condvar;
use std::sync::atomic::AtomicBool;

const CALL_WAIT: Duration = Duration::from_secs(30);
const MODELS_WAIT: Duration = Duration::from_secs(90);
const TEMPORARY: &str = "once-";
const LOST: &str = "ce-ade's agents stopped before this reply was finished. Your message was not sent again.";
/// Enough for turns that ended just before someone joined them.
const ENDED_KEPT: usize = 32;

/// Everything received about one turn. Following it again starts at the beginning.
#[derive(Default)]
struct Stream {
    events: Vec<Arc<Value>>,
    /// Raised by each new follower, so the one before it stops.
    follower: u64,
    ended: bool,
    lost: bool,
}

#[derive(Default)]
struct Link {
    client: Option<Arc<Client>>,
    streams: HashMap<String, Stream>,
    ended: std::collections::VecDeque<String>,
    epoch: String,
    seq: u64,
}

static LINK: Mutex<Option<Link>> = Mutex::new(None);
static CHANGED: Condvar = Condvar::new();
/// One connection attempt at a time. Never held together with `LINK` while waiting for the daemon.
static CONNECTING: Mutex<()> = Mutex::new(());
static CLOSING: AtomicBool = AtomicBool::new(false);

fn with_link<T>(run: impl FnOnce(&mut Link) -> T) -> T {
    run(LINK.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

/// Lets the question, task and usage tools find the chat a call came from.
pub(super) struct Registered(String);

impl Registered {
    pub(super) fn new(request: &PromptRequest) -> Self {
        running_lock().insert(request.turn_id.clone(), super::Running {
            #[cfg(windows)]
            pid: None,
            child: RunningChild::Daemon, cancelled: false,
            project: request.project.clone(), agent: request.agent.clone(), session: request.session.clone(),
            task_tool_seen_at: None, task_usage: Arc::new(()),
        });
        if request.allow_all {
            super::note_allow_all_chat(&request.project, &request.agent, &request.session);
        }
        Self(request.turn_id.clone())
    }
}

impl Drop for Registered {
    fn drop(&mut self) {
        running_lock().remove(&self.0);
        super::clear_allow_all_turn(&self.0);
        pending_permissions().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
        crate::agent_questions::cancel_for_turn(&self.0);
        crate::tasks::cancel_approvals_for_turn(&self.0);
    }
}

pub(crate) fn home() -> PathBuf {
    crate::app_settings::state_folder().join("daemon")
}

fn received(epoch: &str, event: Option<Value>) {
    with_link(|link| {
        let Some(event) = event else {
            // The followers reconnect. Until then nothing else arrives.
            if link.epoch == epoch {
                link.client = None;
            }
            return;
        };
        let seq = event["seq"].as_u64().unwrap_or(0);
        if link.epoch != epoch || seq <= link.seq {
            return;
        }
        link.seq = seq;
        let Some(turn) = event["turn"].as_str().map(str::to_owned) else { return };
        let ended = event["event"] == "finished";
        let stream = link.streams.entry(turn.to_owned()).or_default();
        stream.events.push(Arc::new(event));
        if ended {
            stream.ended = true;
            link.ended.push_back(turn);
            while link.ended.len() > ENDED_KEPT {
                if let Some(old) = link.ended.pop_front() {
                    link.streams.remove(&old);
                }
            }
        }
    });
    CHANGED.notify_all();
}

/// Reads events from one connection. The epoch is known only after the greeting.
fn connect(start: bool) -> Result<Client, String> {
    let known: Arc<OnceLock<String>> = Arc::default();
    let name = known.clone();
    let on_event = move |event: Option<Value>| {
        if let Some(epoch) = name.get() {
            received(epoch, event);
        }
    };
    let client = if start {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        launch::ensure(&home(), &exe, on_event)?
    } else {
        Client::connect(&home(), on_event)?
    };
    let _ = known.set(client.hello().epoch.clone());
    Ok(client)
}

fn current_client() -> Option<Arc<Client>> {
    with_link(|link| link.client.clone().filter(|client| client.alive()))
}

/// Rebuilds of the same release can refresh when idle. A version change requires
/// confirmation, even if a background warm-up connects before the UI is ready.
fn client(start: bool) -> Result<Arc<Client>, String> {
    if let Some(client) = current_client() {
        return Ok(client);
    }
    let _connecting = CONNECTING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(client) = current_client() {
        return Ok(client);
    }
    if CLOSING.load(Ordering::SeqCst) {
        return Err("ce-ade is closing.".into());
    }
    let mut client = connect(start)?;
    let build = std::env::current_exe().map_err(|error| error.to_string()).and_then(|exe| launch::build_id(&exe))?;
    if start && client.hello().build != build
        && launch::build_version(&client.hello().build) == launch::build_version(&build)
    {
        // Refused while a turn runs. The old daemon then stays until the next idle connection.
        if client.call(json!({"op": "shutdown", "automatic": true}), CALL_WAIT).is_ok() {
            let end = Instant::now() + Duration::from_secs(25);
            while client.alive() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            drop(client);
            client = connect(true)?;
        }
    }
    subscribe(client)
}

fn subscribe(client: Client) -> Result<Arc<Client>, String> {
    let hello = client.hello().clone();
    if hello.protocol != PROTOCOL {
        return Err("This daemon is incompatible with ce-ade. Update it in Settings > Agents > Agent runtime.".into());
    }
    let client = Arc::new(client);
    let after = with_link(|link| {
        if link.epoch != hello.epoch {
            // Its predecessor is gone, and so is everything that it was doing.
            for stream in link.streams.values_mut().filter(|stream| !stream.ended) {
                stream.lost = true;
            }
            link.epoch = hello.epoch.clone();
            link.seq = 0;
        }
        link.client = Some(client.clone());
        link.seq
    });
    CHANGED.notify_all();
    client.call(json!({"op": "subscribe", "epoch": hello.epoch, "after": after}), CALL_WAIT)?;
    sync_keep_awake(&client);
    Ok(client)
}

static KEEP_AWAKE: Mutex<Option<keep_awake::Settings>> = Mutex::new(None);

pub(crate) fn configure_keep_awake(settings: keep_awake::Settings) {
    let mut saved = KEEP_AWAKE.lock().unwrap_or_else(|e| e.into_inner());
    if *saved == Some(settings) {
        return;
    }
    *saved = Some(settings);
    // Do not wait on daemon I/O under the app settings lock or start an idle daemon.
    std::thread::spawn(|| {
        if let Some(client) = control_client() {
            sync_keep_awake(&client);
        }
    });
}

fn sync_keep_awake(client: &Client) {
    // Serialize sends, but leave the settings lock free while waiting for a reply.
    static SENDING: Mutex<()> = Mutex::new(());
    let _sending = SENDING.lock().unwrap_or_else(|e| e.into_inner());
    let saved = *KEEP_AWAKE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(settings) = saved {
        // Older daemons can still complete their existing turns.
        if let Err(error) = client.call(json!({"op": "keepAwake", "settings": settings}), Duration::from_secs(2)) {
            eprintln!("Could not update the daemon's keep awake settings: {error}");
        }
    }
}

fn call(message: Value) -> Result<Value, String> {
    client(false)?.call(message, CALL_WAIT)
}

/// Starts the daemon while the user is still typing.
fn warm() {
    std::thread::spawn(|| {
        if let Err(error) = client(true) {
            eprintln!("{error}");
        }
    });
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    running: bool,
    /// Its build differs from this window's.
    outdated: bool,
    /// Identifies the daemon the user was asked to stop, even if a PID is reused.
    epoch: Option<String>,
    version: Option<String>,
    pid: Option<u32>,
    turns: usize,
    keep_awake: Option<keep_awake::Status>,
    error: Option<String>,
    log: String,
    agents: &'static [&'static str],
}

pub fn status() -> ServiceStatus {
    let mut found = ServiceStatus {
        running: false, outdated: false, epoch: None, version: None, pid: None, turns: 0, error: None,
        keep_awake: None,
        log: home().join("daemon-error.txt").display().to_string(), agents: host::AGENTS,
    };
    let answer = match current_client() {
        Some(client) => client.call(json!({"op": "status"}), CALL_WAIT),
        // Looking must not start the daemon, and must not claim its events.
        None => Client::connect(&home(), |_| {}).and_then(|client| client.call(json!({"op": "status"}), CALL_WAIT)),
    };
    if let Ok(answer) = answer {
        let build = answer["hello"]["build"].as_str().unwrap_or_default();
        found.running = true;
        found.epoch = answer["hello"]["epoch"].as_str().map(str::to_owned);
        found.outdated = std::env::current_exe().ok().and_then(|exe| launch::build_id(&exe).ok()).is_some_and(|own| own != build);
        found.version = Some(launch::build_version(build).to_owned());
        found.pid = answer["hello"]["pid"].as_u64().map(|pid| pid as u32);
        found.turns = answer["turns"].as_array().map_or(0, Vec::len);
        found.keep_awake = serde_json::from_value(answer["keepAwake"].clone()).ok();
    } else {
        found.error = fs::read_to_string(&found.log).ok().filter(|text| !text.trim().is_empty());
    }
    found
}

/// A control connection can stop even a daemon with an incompatible protocol.
fn control_client() -> Option<Arc<Client>> {
    current_client().or_else(|| Client::connect(&home(), |_| {}).ok().map(Arc::new))
}

/// Ends the daemon and every agent in it. The next message starts a new one.
pub fn stop() -> Result<(), String> {
    if let Some(client) = control_client() {
        client.stop(None, CALL_WAIT)?;
    }
    Ok(())
}

/// Replace only the daemon the user confirmed. Serialize with normal launches and
/// reconnects so followers cannot subscribe to a half-finished restart.
pub fn update_service(epoch: &str) -> Result<ServiceStatus, String> {
    let _connecting = CONNECTING.lock().unwrap_or_else(|e| e.into_inner());
    if CLOSING.load(Ordering::SeqCst) {
        return Err("ce-ade is closing.".into());
    }
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let build = launch::build_id(&exe)?;
    if let Some(old) = control_client()
        && old.hello().build != build
    {
        old.stop(Some(epoch), CALL_WAIT)?;
    }
    if CLOSING.load(Ordering::SeqCst) {
        return Err("ce-ade is closing.".into());
    }
    // Another window may have already updated and subscribed to this build.
    if current_client().is_none() {
        let next = connect(true)?;
        if next.hello().build != build {
            return Err("A different daemon is running. Check its status before updating.".into());
        }
        subscribe(next)?;
    }
    let result = status();
    if !result.running || result.outdated {
        return Err(result.error.unwrap_or_else(|| "Could not verify the updated daemon. Check its status in Settings > Agents.".into()));
    }
    Ok(result)
}

static CLOSE_KEEP: Mutex<Option<bool>> = Mutex::new(None);

/// The close prompt chose whether the daemon should stay. Exit uses this once.
pub fn set_close_keep(keep: bool) {
    *CLOSE_KEEP.lock().unwrap_or_else(|error| error.into_inner()) = Some(keep);
}

fn take_close_keep() -> Option<bool> {
    CLOSE_KEEP.lock().unwrap_or_else(|error| error.into_inner()).take()
}

/// The window is closing. `keep` leaves the running turns to the daemon.
pub(crate) fn shutdown(keep: bool) {
    let keep = take_close_keep().unwrap_or(keep);
    CLOSING.store(true, Ordering::SeqCst);
    if !keep && let Some(client) = control_client() {
        // A user-started remote host outlives the desktop, including its running turns.
        let _ = client.stop_on_close(CALL_WAIT);
    }
    with_link(|link| link.client.take());
}

/// A turn that runs without a follower, for example after the window restarted.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningTurn {
    turn_id: String,
    project: String,
    agent: String,
    session: String,
    record_id: String,
    prompt: String,
    work_mode: Option<String>,
    started_at: u64,
}

fn started(turn: &str) -> Option<(Rules, String, u64)> {
    let event = with_link(|link| link.streams.get(turn)?.events.iter().find(|event| event["event"] == "started").cloned())?;
    Some((Rules::read(&event["data"]["rules"]).ok()?, event["chat"].as_str()?.to_owned(), event["data"]["at"].as_u64().unwrap_or(0)))
}

/// Never starts the daemon. Without one, nothing is running.
pub fn running_turns() -> Vec<RunningTurn> {
    let Ok(status) = call(json!({"op": "status"})) else { return Vec::new() };
    status["turns"].as_array().into_iter().flatten().filter_map(|row| {
        // A step of Cheap or Swarm. Whatever led it is gone.
        if row["chat"].as_str()?.starts_with(TEMPORARY) { return None; }
        let turn = row["turn"].as_str()?;
        // The replayed events can still be on their way.
        let end = Instant::now() + Duration::from_secs(2);
        let (rules, chat, started_at) = loop {
            match started(turn) {
                Some(found) => break found,
                None if Instant::now() >= end => return None,
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        let request = rules.request;
        Some(RunningTurn {
            turn_id: turn.to_owned(), record_id: chat, project: request.project, agent: request.agent,
            session: request.session, prompt: request.prompt, work_mode: request.work_mode, started_at,
        })
    }).collect()
}

/// Follows a turn that is already running. Every event since its start is shown again.
pub(crate) fn join(app: &AppHandle, turn: &str) -> Result<TurnResult, String> {
    client(false)?;
    let (rules, ..) = started(turn).ok_or("That turn has ended. Reopen the chat to see its reply.")?;
    let _registered = Registered::new(&rules.request);
    follow(app, &rules.request)
}

/// Ends the follower that a reload left behind, so the same window can join the turn again.
pub(crate) fn take_over(turn: &str) {
    with_link(|link| if let Some(stream) = link.streams.get_mut(turn) { stream.follower += 1 });
    CHANGED.notify_all();
}

/// The request that a running turn was started with, for the window that joins it.
pub(crate) fn request_of(turn: &str) -> Option<PromptRequest> {
    client(false).ok()?;
    started(turn).map(|(rules, ..)| rules.request)
}

pub(super) fn open_chat(project: &str, agent: &str, name: &str) -> Option<AgentSession> {
    host::supports(agent).then(|| chats::find(&Owner::Daemon.dir(), project, agent, name)).flatten()
}

pub(super) fn create_chat(project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    validate_token(name, "session name")?;
    let chat = chats::create(Owner::Daemon, &Owner::Daemon.dir(), project, agent, name)?;
    crate::project_identity::remember_chat(project, &chat.record_id)?;
    warm();
    Ok(chat)
}

/// Marks a chat closed. The provider's conversation stays, so reopening it continues.
pub(crate) fn close_chat(project: &str, agent: &str, name: &str) -> Result<bool, String> {
    let Some(chat) = open_chat(project, agent, name) else { return Ok(false) };
    let path = session_file(agent, &chat.record_id)?;
    crate::fs_edit::atomic_write(&path.with_extension("ce-ade-closed"), b"true").map_err(|e| format!("Could not close the chat: {e}"))?;
    release(&chat.record_id);
    Ok(true)
}

/// Ends the process behind a chat that is not working.
pub(super) fn release(record_id: &str) {
    let _ = call(json!({"op": "close", "chat": record_id}));
}

/// The daemon keeps idle providers in `open` after their turns finish.
fn active_chat_ids(status: &Value) -> impl Iterator<Item = &str> {
    status["turns"].as_array().into_iter().flatten().filter_map(|turn| turn["chat"].as_str())
}

pub(super) fn chat_running(project: &str, agent: &str, name: &str) -> bool {
    let Ok(status) = call(json!({"op": "status"})) else { return false };
    let mut active = active_chat_ids(&status).peekable();
    active.peek().is_some() && open_chat(project, agent, name)
        .is_some_and(|chat| active.any(|id| id == chat.record_id))
}

#[test]
fn only_active_turns_count_as_running_chats() {
    let status = json!({"turns": [{"chat": "chat-busy", "turn": "turn-1"}], "open": ["chat-idle"]});
    assert_eq!(active_chat_ids(&status).collect::<Vec<_>>(), ["chat-busy"]);
    let finished = json!({"turns": [], "open": ["chat-busy", "chat-idle"]});
    assert_eq!(active_chat_ids(&finished).next(), None);
}

/// Record IDs of the chats whose agent is open.
pub(super) fn live_chats() -> Vec<String> {
    let Ok(status) = call(json!({"op": "status"})) else { return Vec::new() };
    active_chat_ids(&status).chain(status["open"].as_array().into_iter().flatten().filter_map(Value::as_str)).map(str::to_owned).collect()
}

/// Passes the user's choice on. The daemon applies it once, whoever answers first.
pub(super) fn permission(turn: &str, id: &str, choice: &str) -> Result<(), String> {
    call(json!({"op": "permission", "turn": turn, "request": id, "choice": choice})).map(drop)
}

fn emit(app: &AppHandle, request: &PromptRequest, message: Value) {
    let _ = crate::windows::emit_turn(app, &request.turn_id, "agent-event", AgentEvent { turn_id: &request.turn_id, message });
}

fn session_update(update: &Value) -> Value {
    json!({"method": "session/update", "params": {"update": update}})
}

fn clear_permission(app: &AppHandle, turn: &str, id: &Value) {
    super::runaway::permission(turn, Value::Null);
    let mut pending = pending_permissions().lock().unwrap_or_else(|e| e.into_inner());
    if pending.get(turn).is_some_and(|known| *id == known.request_id.as_str()) {
        pending.remove(turn);
    }
    drop(pending);
    let _ = crate::windows::emit_turn(app, turn, "agent-permission-cleared", json!({"requestId": id}));
}

/// Follows one turn of the daemon.
fn command_summary(command: Option<&str>) -> &'static str {
    let mut words=command.unwrap_or_default().split_whitespace();
    match (words.next(),words.next()) {
        (Some("cargo"),Some("test")) => "cargo test",
        (Some("cargo"),Some("check")) => "cargo check",
        (Some("cargo"),Some("build")) => "cargo build",
        (Some("git"),Some("status")) => "git status",
        (Some("git"),Some("diff")) => "git diff",
        (Some("git"),Some("log")) => "git log",
        (Some("pnpm"),Some("ts:check")) => "pnpm ts:check",
        (Some("pnpm"),Some("test")) => "pnpm test",
        (Some("npm"),Some("test")) => "npm test",
        (Some("node"),Some("--test")) => "node --test",
        (Some("pytest"),_) => "pytest",
        (Some("rg"),_) => "Search project",
        _ => "Run command",
    }
}

struct View<'a> {
    /// `None` keeps the turn out of the chat.
    app: Option<&'a AppHandle>,
    request: &'a PromptRequest,
    /// The daemon's name for the turn. One Cheap run shows several of them under one message.
    source: &'a str,
    tracker: AttemptTracker,
}

impl View<'_> {
    fn emit(&mut self, mut message: Value) {
        self.tracker.observe(&message);
        let Some(app) = self.app else { return };
        note_tool_events(&self.request.turn_id, &message);
        if cheap::forward(self.request, &mut message) {
            emit(app, self.request, message);
        }
    }

    /// Shows one event of the turn. Returns its result when it was the last one.
    fn show(&mut self, event: &Value, answered: &HashSet<String>) -> Option<Finished> {
        let (request, turn, data) = (self.request, &self.request.turn_id, &event["data"]);
        let open = !answered.contains(data["id"].as_str().unwrap_or_default());
        match event["event"].as_str().unwrap_or_default() {
            "finished" => return Some(serde_json::from_value(data.clone()).unwrap_or_else(|error| crate::daemon::turn::failed(error.to_string()))),
            "update" => self.emit(session_update(data)),
            "waiting" => self.emit(session_update(&drivers::say("agent_thought_chunk", checkout::WAITING))),
            _ if self.app.is_none() => {}
            "permission" if open => {
                let app = self.app?;
                let id = data["id"].as_str().unwrap_or_default().to_owned();
                if super::allow_all_active(Some(turn), &request.project, Some(&request.agent), Some(&request.session)) {
                    let _ = permission(self.source, &id, "once");
                    return None;
                }
                let rule = serde_json::from_value(data["rule"].clone()).unwrap_or_default();
                pending_permissions().lock().unwrap_or_else(|e| e.into_inner()).insert(turn.clone(), PendingPermission {
                    request_id: id.clone(), reply: PermissionReply::Daemon(self.source.to_owned()), project: request.project.clone(), rule,
                });
                super::runaway::permission(turn, json!({"requestId":id,"turnId":turn,"prompt":data["preview"],"call":data["call"]}));
                self.emit(json!({"method": "session/request_permission", "params": {"toolCall": data["call"]}}));
                let _ = crate::windows::emit_turn(app, turn, "agent-permission-request", json!({
                    "turnId": turn, "requestId": id, "toolCall": data["call"], "prompt": data["preview"],
                    "reason": data["reason"].as_str().filter(|text| !text.is_empty()).unwrap_or("Provider request"),
                }));
            }
            "permissionCleared" => clear_permission(self.app?, turn, &data["id"]),
            "question" if open => {
                let owner = cheap::owner(QuestionOwner {
                    project: request.project.clone(), agent: request.agent.clone(), session: request.session.clone(), turn_id: turn.clone(),
                });
                let (id, body, source) = (data["id"].clone(), data["body"].clone(), self.source.to_owned());
                // The user can take an hour to answer, so this waits on its own thread.
                std::thread::spawn(move || {
                    let answers = crate::agent_questions::ask_turn(&owner, &body);
                    // The window closed or followed the turn again. The question stays open in the daemon.
                    if CLOSING.load(Ordering::SeqCst) || matches!(&answers, Err(error) if error == crate::agent_questions::WITHDRAWN) {
                        return;
                    }
                    let _ = call(json!({"op": "question", "turn": source, "request": id, "answers": answers.ok()}));
                });
            }
            "questionCleared" => crate::agent_questions::withdraw(turn),
            _ => {}
        }
        None
    }

    fn watch(&mut self) -> Result<Finished, String> {
        self.watch_with(None)
    }

    fn watch_with(&mut self, computer: Option<(&AtomicBool, &tauri::ipc::Channel<Value>)>) -> Result<Finished, String> {
        let turn = self.source;
        let me = with_link(|link| {
            let stream = link.streams.entry(turn.to_owned()).or_default();
            stream.follower += 1;
            stream.follower
        });
        CHANGED.notify_all();
        let mut seen = 0;
        let mut stopped = false;
        let finished = loop {
            let next = {
                let guard = LINK.lock().unwrap_or_else(|e| e.into_inner());
                let look = |link: &Link| {
                    let Some(stream) = link.streams.get(turn) else { return Next::Lost };
                    if stream.follower != me { return Next::Replaced; }
                    if stream.events.len() > seen { return Next::Events(stream.events[seen..].to_vec()); }
                    if stream.lost { return Next::Lost; }
                    if link.client.is_none() { Next::Disconnected } else { Next::Quiet }
                };
                match guard.as_ref().map_or(Next::Lost, look) {
                    Next::Quiet => {
                        let (guard, _) = CHANGED.wait_timeout(guard, Duration::from_millis(50)).unwrap_or_else(|e| e.into_inner());
                        guard.as_ref().map_or(Next::Lost, look)
                    }
                    next => next,
                }
            };
            match next {
                Next::Events(events) => {
                    seen += events.len();
                    // After a restart, skip what the user has already answered.
                    let answered: HashSet<String> = events.iter()
                        .filter(|event| matches!(event["event"].as_str(), Some("permissionCleared" | "questionCleared")))
                        .filter_map(|event| event["data"]["id"].as_str().map(str::to_owned)).collect();
                    let before = self.tracker.reply.len();
                    let result = events.iter().find_map(|event| {
                        if let Some((_, channel)) = computer {
                            let data = &event["data"];
                            let id=data["id"].as_str().unwrap_or_default();
                            match event["event"].as_str() {
                                Some("permissionCleared"|"questionCleared") => {let _=channel.send(json!({"withdraw":id}));}
                                Some("permission") if !answered.contains(id) => {
                                    let preview=data["preview"].as_str().unwrap_or_default().replace(&self.request.project,".");
                                    if preview.is_empty() || preview.len()>4096 {
                                        let _=permission(turn,id,"deny");
                                    } else {
                                        let _=channel.send(json!({"decision":{"id":id,"prompt":preview}}));
                                    }
                                }
                                Some("question") if !answered.contains(id) => {
                                    if let Ok((_,questions))=crate::agent_questions::normalize_questions(&data["body"]) {
                                        let _=channel.send(json!({"decision":{"id":id,"questions":questions}}));
                                    } else {
                                        let _=call(json!({"op":"question","turn":turn,"request":id,"answers":null}));
                                    }
                                }
                                _=>{}
                            }
                            if event["event"] == "update" && data["sessionUpdate"] == "tool_call" {
                                // Never relay raw inputs, output, paths or provider-supplied titles.
                                let label = match data["kind"].as_str() {
                                    Some("read") => "Read file", Some("edit") => "Edit file",
                                    Some("search") => "Search project", Some("execute") => command_summary(data["rawInput"]["command"].as_str()),
                                    Some("delete") => "Delete file", _ => "Use tool",
                                };
                                let _ = channel.send(json!({"stage":label}));
                            }
                        }
                        self.show(event, &answered)
                    });
                    if let Some((stop, reply)) = computer {
                        if before != self.tracker.reply.len() && !stop.load(Ordering::Acquire) {
                            if self.tracker.reply.len() > 256 * 1024 {
                                stop.store(true,Ordering::Release);
                                let _=reply.send(json!({"overflow":true}));
                            } else if reply.send(if seen==events.len() || before==0 {
                                json!({"text":self.tracker.reply})
                            } else { json!({"delta":self.tracker.reply.get(before..).unwrap_or_default()}) }).is_err() {
                                stop.store(true, Ordering::Release);
                            }
                        }
                    }
                    if let Some(finished) = result {
                        break finished;
                    }
                }
                Next::Quiet => {}
                Next::Replaced => return Err("This turn is shown elsewhere now.".into()),
                Next::Lost => break crate::daemon::turn::failed(LOST.into()),
                Next::Disconnected if CLOSING.load(Ordering::SeqCst) => return Err("ce-ade is closing.".into()),
                // Only look for the daemon that has this turn. A new one would not know it.
                Next::Disconnected => if let Err(error) = client(false) {
                    if crate::daemon::client::Client::connect(&home(), |_| {}).is_err() && !daemon_exists() {
                        emit_log(AgentRuntime::Daemon, turn, "ce-ade", error);
                        break crate::daemon::turn::failed(LOST.into());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                },
            }
            let stop = || computer.is_some_and(|(stop, _)| stop.load(Ordering::Acquire))
                || (security_test::requested(self.request) && pipeline::cancelled(&self.request.turn_id))
                || prompt_stop::stopped() || running_lock().get(&self.request.turn_id).is_some_and(|run| run.cancelled);
            if !stopped && stop() && !CLOSING.load(Ordering::SeqCst) {
                stopped = call(json!({"op": "cancel", "turn": turn})).is_ok();
            }
        };
        if let Some(app) = self.app {
            clear_permission(app, &self.request.turn_id, &Value::Null);
        }
        if finished.usage.is_object() {
            self.emit(json!({"result": {"stopReason": finished.stop_reason, "usage": finished.usage}}));
        }
        emit_log(AgentRuntime::Daemon, &self.request.turn_id, "ce-ade", format!("← {}", finished.message.as_deref().unwrap_or(match finished.status {
            Status::Done => "done", _ => "cancelled",
        })));
        Ok(finished)
    }
}

/// A single tool-free reply. Never attach a project's tools, memory or provider chat.
pub(super) fn security_reply(request: &PromptRequest) -> Result<String, String> {
    let chat = temporary_chat();
    let mut isolated = spec(None, request, &chat, Vec::new())?;
    isolated.rules["securityTest"] = json!(true);
    isolated.launch = Default::default();
    isolated.access = "none".into();
    isolated.unattended = true;
    pipeline::check(&request.turn_id)?;
    let result = private(None, request, isolated);
    release(&chat);
    let (attempt, _) = result?;
    if attempt.cancelled || attempt.code != Some(0) {
        return Err(if attempt.code == Some(3) { "Provider timed out." } else { "Provider failed. Check its model and sign-in." }.into());
    }
    Ok(attempt.last_message)
}

enum Next {
    Events(Vec<Arc<Value>>),
    Quiet,
    Disconnected,
    Replaced,
    Lost,
}

/// Shows a turn in its chat until it ends.
fn follow(app: &AppHandle, request: &PromptRequest) -> Result<TurnResult, String> {
    let finished = View { app: Some(app), request, source: &request.turn_id, tracker: Default::default() }.watch()?;
    let status = match finished.status {
        Status::Done => TurnStatus::Done,
        Status::Error => TurnStatus::Error,
        Status::Timeout => TurnStatus::Timeout,
        Status::Cancelled => TurnStatus::Cancelled,
    };
    Ok(TurnResult {
        turn_id: request.turn_id.clone(),
        code: Some(match status { TurnStatus::Done => 0, TurnStatus::Cancelled => 130, _ => 1 }),
        status, stop_reason: finished.stop_reason, record_id: None, message: finished.message, stderr: String::new(), argv: Vec::new(),
    })
}

/// True while a process still owns the daemon's address, for example when all its connections are taken.
fn daemon_exists() -> bool {
    let address = crate::daemon::transport::address(&home(), "control");
    crate::daemon::transport::Stream::connect(&address).is_ok()
}

fn named(value: &Option<String>) -> Option<String> {
    value.as_deref().map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned)
}

/// The provider's own limits for a mode. Nothing it does not know may write.
pub(super) fn access_name(request: &PromptRequest) -> &'static str {
    match request.permission_mode.as_str() {
        "full-access" => "full",
        "edit-project-ask" | "read-anywhere-edit-project" => "edit",
        "policy" => "policy",
        _ => "read",
    }
}

/// Splits a prompt with ACP attachment blocks into text and images.
fn split_prompt(request: &PromptRequest) -> Result<(String, Vec<Value>), String> {
    if request.attachments.is_empty() {
        return Ok((request.prompt.clone(), Vec::new()));
    }
    let blocks: Vec<Value> = serde_json::from_str(&request.prompt).map_err(|e| e.to_string())?;
    let mut text = Vec::new();
    let mut images = Vec::new();
    for mut block in blocks {
        match block["type"].as_str() {
            Some("image") => images.push(json!({"data": block["data"].take(), "mimeType": block["mimeType"].take()})),
            Some("text") => text.extend(block["text"].as_str().map(str::to_owned)),
            // A video is already named in the text.
            _ => {}
        }
    }
    Ok((text.join("\n\n"), images))
}

pub(super) fn spec(app: Option<&AppHandle>, request: &PromptRequest, chat: &str, servers: Vec<Value>) -> Result<Spec, String> {
    let (text, images) = split_prompt(request)?;
    let access = access_name(request);
    let mut kept = request.clone();
    // The rules need neither. The prompt can be large, and a joining window shows only the user's words.
    kept.prompt = display_user_text(&request.project, &text);
    kept.attachments = Vec::new();
    if let Some(app) = app {
        fill_skill_roots(app, &mut kept);
    }
    Ok(Spec {
        turn: request.turn_id.clone(), chat: chat.to_owned(), provider: request.agent.clone(), cwd: request.cwd().to_owned(), text, images,
        model: named(&request.model), effort: named(&request.thinking), fast: request.fast == Some(true),
        servers,
        access: access.into(), ask_first: access == "full" && !request.always_ask.is_empty(), unattended: false, temporary: false,
        writable: if access == "edit" { request.additional_projects.iter().filter(|row| !row.read_only()).map(|row| row.path.clone()).collect() } else { Vec::new() },
        timeout_secs: request.timeout_secs.into(), tools: Default::default(),
        rules: json!(Rules { worktree: request.worktree.clone(), memory: Memory::of(app), request: kept }),
        launch: host::custom_launch(&request.agent).unwrap_or_default(),
    })
}

fn servers(app: &AppHandle, request: &PromptRequest) -> Result<Vec<Value>, String> {
    if request.simple_turn() {
        return Ok(Vec::new());
    }
    prepare_dev_servers(app, request, AgentRuntime::Daemon)?;
    crate::computer::apply_prompt_computer_use(
        &request.project,
        &request.agent,
        &request.session,
        request.computer_use,
    );
    let args = mcp_args(app, &request.project, &request.agent, &request.session, Some(request))?;
    let Some(path) = args.get(1) else { return Ok(Vec::new()) };
    let mut servers = read_session_file(Path::new(path))?["mcpServers"].take().as_array().cloned().unwrap_or_default();
    if let Some(allow) = request.tool_allowlist() {
        servers.retain(|server| {
            server.get("name").and_then(Value::as_str).is_some_and(|name| crate::agents::modes::tool_allowed(allow, name))
        });
    }
    Ok(servers)
}

/// The daemon applies the permission policy as the user wrote it.
pub(super) fn prepare(app: &AppHandle, request: &mut PromptRequest) -> Result<Vec<String>, String> {
    let policy = request.policy_json.clone();
    let rules = prepare_prompt(app, request)?;
    request.policy_json = policy;
    Ok(rules)
}

/// Sends a turn. A lost answer can mean that it did arrive, so nothing sends it twice.
fn begin(request: &PromptRequest, spec: &Spec) -> Result<(), String> {
    prompt_stop::check()?;
    emit_log(AgentRuntime::Daemon, &request.turn_id, "sent", format!("{} --model {} --effort {} --access {}{}", request.agent,
        spec.model.as_deref().unwrap_or("default"), spec.effort.as_deref().unwrap_or("default"), spec.access, if spec.temporary { " --temporary" } else { "" }));
    client(true)?.call(json!({"op": "prompt", "spec": spec}), CALL_WAIT).map(drop)
}

/// Names a conversation that is never saved. `release` ends it.
pub(super) fn temporary_chat() -> String {
    format!("{TEMPORARY}{}", uuid::Uuid::new_v4())
}

pub(crate) fn computer_decide(workspace:uuid::Uuid,turn:&str,id:&str,choice:&str,
    answers:Option<Vec<Option<String>>>) -> Result<(),String> {
    let (rules,chat,_) = started(turn).ok_or("Request expired.")?;
    if chat!=format!("once-computer-{workspace}") || rules.request.turn_id!=turn || id.is_empty() || id.len()>128 {
        return Err("Computer session changed.".into());
    }
    if answers.as_ref().is_some_and(|rows| choice != "answer" || rows.len() > crate::agent_questions::MAX_QUESTIONS ||
        rows.iter().flatten().any(|answer| answer.encode_utf16().count() > 8000)) {
        return Err("Invalid remote answer.".into());
    }
    match choice {
        "once"|"deny"=>permission(turn,id,choice),
        "answer"=>call(json!({"op":"question","turn":turn,"request":id,"answers":answers})).map(drop),
        _=>Err("Unknown decision.".into()),
    }
}

/// Attach only to the computer turn bound to this locally generated workspace.
/// A reconnect never sends a second prompt to the provider.
pub(crate) fn resume_computer(turn:&str, workspace:uuid::Uuid, stopped:&AtomicBool,
    reply:&tauri::ipc::Channel<Value>) -> Result<(),String> {
    client(false)?;
    let end=Instant::now()+Duration::from_secs(3);
    let (rules,chat,_) = loop {
        if let Some(record)=started(turn) {break record;}
        if Instant::now()>=end {return Err("Previous session is no longer available.".into());}
        std::thread::sleep(Duration::from_millis(40));
    };
    if chat!=format!("once-computer-{workspace}") || rules.request.turn_id!=turn {
        return Err("Computer session changed.".into());
    }
    let mut view=View{app:None, request:&rules.request,source:turn,tracker:Default::default()};
    let finished=view.watch_with(Some((stopped,reply)))?;
    match finished.status {
        Status::Done=>Ok(()),
        Status::Cancelled=>Err("Job cancelled.".into()),
        Status::Timeout=>Err("Remote agent timed out.".into()),
        _=>Err("Remote agent failed.".into()),
    }
}

/// Private computer workspace with optional Agent-local provider continuity.
pub(crate) fn computer_turn(
    app: &AppHandle, request: &mut PromptRequest, stopped: &AtomicBool, reply: &tauri::ipc::Channel<Value>,
    session: Option<uuid::Uuid>, supervised: bool,
) -> Result<String, String> {
    // Small explicit media selections also use the ordinary provider image blocks.
    // Large project manifests stay on disk and are referenced by workspace path.
    if request.rule_paths.len() <= 8 {
        let mut budget = MAX_IMAGE_BYTES;
        for name in &request.rule_paths {
            let path = Path::new(&request.project).join(name);
            let Some(kind) = media_kind(&path) else { continue };
            let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
            if size > budget { continue; }
            budget -= size;
            request.attachments.push(AgentAttachment {
                name: name.clone(), mime: mime_for(&path, "", kind), kind: kind_name(kind).into(),
                path: path.to_string_lossy().into_owned(),
            });
        }
    }
    protection::prepare(request)?;
    request.prompt = prompt_payload(&simple::input(request)?, &request.attachments)?;
    let chat = session.map_or_else(temporary_chat, |id| format!("once-computer-{id}"));
    let mut tools=Vec::new();
    if supervised && !request.simple_turn() {
        let server=crate::agent_questions::agent_server(&request.project,&request.session)?;
        tools=mcp_document(&[server])["mcpServers"].take().as_array().cloned().unwrap_or_default();
        let guidance=match request.work_mode.as_deref() {
            Some("ask")=>"Answer the question using the workspace. Read only.",
            Some("plan")=>"Investigate read only. Return a Markdown implementation plan with a title and checklist. Ask clarifying questions when needed.",
            _=>"Work within the isolated workspace. Use the question tool if clarification is required.",
        };
        request.prompt=format!("{guidance}\n{}",request.prompt);
    }
    let mut spec = spec(None, request, &chat, tools)?;
    spec.rules["supervised"]=json!(supervised);
    spec.rules["computer"] = json!(true);
    spec.rules["memory"] = json!(Memory::of(Some(app)));
    spec.temporary = session.is_none();
    spec.unattended = true;
    spec.launch.clear();
    if stopped.load(Ordering::Acquire) { return Err("Job cancelled.".into()); }
    begin(request, &spec)?;
    let mut view = View { app: None, request, source: &spec.turn, tracker: Default::default() };
    let finished = view.watch_with(Some((stopped, reply)))?;
    match finished.status {
        Status::Done => Ok(view.tracker.reply),
        Status::Cancelled => Err("Job cancelled.".into()),
        _ => Err(finished.message.unwrap_or_else(|| "Remote agent failed.".into())),
    }
}

pub(super) fn temporary(id: &str) -> bool {
    id.starts_with(TEMPORARY)
}

fn private(app: Option<&AppHandle>, request: &PromptRequest, mut spec: Spec) -> Result<(Attempt, String), String> {
    spec.temporary = true;
    spec.turn = format!("{}-{}", request.turn_id, uuid::Uuid::new_v4());
    begin(request, &spec)?;
    let mut view = View { app, request, source: &spec.turn, tracker: Default::default() };
    let finished = view.watch()?;
    let code = match finished.status {
        Status::Done => 0,
        Status::Timeout => 3,
        Status::Cancelled => 130,
        Status::Error => 1,
    };
    let mut tracker = view.tracker;
    tracker.error = finished.message.or(tracker.error);
    Ok(tracker.finish(Some(code), String::new(), Vec::new(), finished.status == Status::Cancelled))
}

/// One step of a Cheap run. Its approvals and file changes show in the chat, its words do not.
pub(super) fn stage(app: &AppHandle, request: &PromptRequest) -> Result<(Attempt, String), String> {
    let chat = request.record_id.as_deref().filter(|id| id.starts_with(TEMPORARY)).ok_or("This step has no session.")?;
    let _registered = Registered::new(request);
    let _scope = crate::codemode::enter(app, request, false);
    private(Some(app), request, spec(Some(app), request, chat, servers(app, request)?)?)
}

/// One Swarm worker. It gets the given tools, and nothing of its provider's own when there are any.
pub(super) fn worker(app: &AppHandle, request: &PromptRequest, servers: Vec<Value>) -> Result<(Attempt, String), String> {
    let _registered = Registered::new(request);
    let access = if servers.is_empty() { "read" } else { "none" };
    private(None, request, Spec { access: access.into(), unattended: true, ..spec(Some(app), request, &temporary_chat(), servers)? })
}

/// One reply without a chat, for example a title or a commit message.
pub(super) fn complete(app: Option<&AppHandle>, request: &PromptRequest, access: &str) -> Result<(Attempt, String), String> {
    private(None, request, Spec { access: access.into(), unattended: true, ..spec(app, request, &temporary_chat(), Vec::new())? })
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Model {
    pub id: String,
    pub name: String,
    pub fast: bool,
    pub current: bool,
    pub efforts: Vec<String>,
    #[serde(rename = "inputModalities", skip_serializing_if = "Option::is_none")]
    pub input_modalities: Option<Vec<String>>,
}

/// Asks the provider which models the account can use, and keeps the answer for the next start.
pub(super) fn models(agent: &str) -> Result<Vec<Model>, String> {
    let list = client(true)?.call(json!({"op": "models", "provider": agent, "launch": host::custom_launch(agent).unwrap_or_default()}), MODELS_WAIT)?;
    let mut models: Vec<Model> = serde_json::from_value(list).map_err(|error| format!("{agent} sent a model list that ce-ade cannot read: {error}"))?;
    models.retain(|model| !model.id.trim().is_empty());
    if models.is_empty() {
        return Err(format!("{agent} did not report a model list."));
    }
    for model in models.iter_mut().filter(|model| model.name.trim().is_empty()) {
        model.name = model.id.clone();
    }
    if let Ok(text) = serde_json::to_vec(&models) {
        let _ = crate::fs_edit::atomic_write(&cli_models_cache_path(agent), &text);
    }
    Ok(models)
}

/// The model settings of a chat, in the form that Cheap and Swarm compare.
pub(super) fn options(agent: &str, model: Option<&str>) -> Vec<AdvertisedConfig> {
    let saved = fs::read(cli_models_cache_path(agent)).ok().and_then(|text| serde_json::from_slice::<Vec<Model>>(&text).ok()).filter(|list| !list.is_empty());
    config(&saved.or_else(|| models(agent).ok()).unwrap_or_default(), model)
}

fn config(models: &[Model], model: Option<&str>) -> Vec<AdvertisedConfig> {
    let current = models.iter().find(|row| model.map_or(row.current, |model| row.id == model));
    let mut options = vec![AdvertisedConfig { id: "model".into(), current: current.map(|row| row.id.clone()), values: models.iter().map(|row| row.id.clone()).collect() }];
    if let Some(row) = current.filter(|row| !row.efforts.is_empty()) {
        // Claude lists supported efforts without a current value. Medium is the usual default.
        let current = row.efforts.iter().find(|level| *level == "medium").cloned().or_else(|| row.efforts.first().cloned());
        options.push(AdvertisedConfig { id: "reasoning_effort".into(), current, values: row.efforts.clone() });
    }
    options
}

pub(super) struct Remote;

impl AgentBackend for Remote {
    fn runtime(&self) -> AgentRuntime {
        AgentRuntime::Daemon
    }

    fn owns(&self, record_id: Option<&str>) -> bool {
        record_id.is_some_and(|id| Owner::of(id) == Some(Owner::Daemon))
    }

    fn start(&self, _app: &AppHandle, chat: &Chat, _simple: bool) -> Result<AgentSession, String> {
        if let Some(saved) = open_chat(chat.project, chat.agent, chat.session) {
            warm();
            return Ok(saved);
        }
        create_chat(chat.project, chat.agent, chat.session)
    }

    fn send(&self, app: &AppHandle, mut request: PromptRequest, _profile: bool) -> Result<TurnResult, String> {
        let saved = open_chat(&request.project, &request.agent, &request.session).ok_or("This chat was closed. Reopen it to continue.")?;
        if request.record_id.as_deref().is_some_and(|id| !id.is_empty() && id != saved.record_id) {
            return Err("This chat changed. Reopen it and try again.".into());
        }
        let rules = prepare(app, &mut request)?;
        if let Some(prior) = chats::prior_context(&saved.record_id) {
            request.prompt = format!("Continue this conversation from the earlier transcript.\n\n{prior}\n\n{}", request.prompt);
        }
        let request = &request;
        let _registered = Registered::new(request);
        let _scope = (!request.simple_turn()).then(|| crate::codemode::enter(app, request, false));
        begin(request, &spec(Some(app), request, &saved.record_id, servers(app, request)?)?)?;
        emit(app, request, session_update(&json!({"sessionUpdate": "ce_ade_rules", "rules": rules})));
        report_launch(app, request);
        let mut result = follow(app, request)?;
        result.record_id = Some(saved.record_id);
        Ok(result)
    }

    fn cancel(&self, _app: &AppHandle, chat: &Chat, turn: Option<&str>, _cooperative: bool) -> Result<(), String> {
        if let Some(turn) = turn {
            // The turn can still be at a step before the chat's own reply.
            cheap::cancel(turn, chat.project, chat.agent, chat.session)?;
            pipeline::cancel(turn, chat.project, chat.agent, chat.session)?;
            swarm::stop(turn);
        }
        let turns: Vec<String> = match turn {
            Some(turn) => vec![turn.to_owned()],
            None => running_lock().iter()
                .filter(|(_, run)| run.project == chat.project && run.agent == chat.agent && run.session == chat.session)
                .map(|(id, _)| id.clone()).collect(),
        };
        // `follow` watches for the stop and passes it on.
        for turn in turns {
            prompt_stop::request(&turn, chat.project, chat.agent, chat.session)?;
            if let Some(run) = running_lock().get_mut(&turn) {
                run.cancelled = true;
                run.task_usage = Arc::new(());
            }
            crate::agent_questions::cancel_for_turn(&turn);
            crate::plugins::lifecycle::cancel(&turn);
            crate::tasks::cancel_approvals_for_turn(&turn);
        }
        Ok(())
    }

    // Every prompt carries its model, so the next one applies the change.
    fn set_model(&self, _app: &AppHandle, _chat: &Chat, model: &str) -> Result<Value, String> {
        validate_token(model, "model")?;
        Ok(Value::Null)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverCheck {
    pub provider: String,
    pub enabled: bool,
    pub cli_path: Option<String>,
    pub cli_found: bool,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTurnInfo {
    pub chat: String,
    pub turn: String,
    pub provider: String,
    pub cwd: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceDiagnostics {
    pub status: ServiceStatus,
    pub home: String,
    pub chats_dir: String,
    pub current_exe: Option<String>,
    pub current_build: Option<String>,
    pub installed_exe: Option<String>,
    pub installed_exe_exists: bool,
    pub control_address: String,
    pub tools_address: String,
    pub state_file: String,
    pub state_json: Option<Value>,
    pub error_file: String,
    pub error_text: Option<String>,
    pub hello: Option<crate::daemon::Hello>,
    pub active_turns: Vec<ActiveTurnInfo>,
    pub open_chats: Vec<String>,
    pub closing: bool,
    pub connect_error: Option<String>,
    pub ping_ms: Option<u64>,
    pub drivers: Vec<DriverCheck>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonTestEvent {
    pub elapsed_ms: u64,
    pub seq: Option<u64>,
    pub kind: String,
    pub data: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonTestResult {
    pub ok: bool,
    pub action: String,
    pub provider: Option<String>,
    pub duration_ms: u64,
    pub connect_ms: Option<u64>,
    pub first_event_ms: Option<u64>,
    pub status: Option<String>,
    pub stop_reason: Option<String>,
    pub reply: Option<String>,
    pub thought: Option<String>,
    pub usage: Option<Value>,
    pub summary: String,
    pub error: Option<String>,
    pub data: Option<Value>,
    pub events: Vec<DaemonTestEvent>,
}

const KNOWN_DRIVERS: &[&str] = &["codex", "claude", "copilot", "opencode", "antigravity", "grok-build", "pi"];
const MAX_TEST_EVENTS: usize = 500;

pub(crate) fn known_drivers() -> &'static [&'static str] {
    KNOWN_DRIVERS
}

pub(crate) fn driver_cli_found(provider: &str) -> bool {
    driver_check(provider).cli_found
}

fn is_known_driver(provider: &str) -> bool {
    if KNOWN_DRIVERS.contains(&provider) {
        return true;
    }
    #[cfg(debug_assertions)]
    if provider == "fake" {
        return true;
    }
    false
}

fn read_daemon_error(daemon_home: &Path) -> Option<String> {
    fs::read_to_string(daemon_home.join("daemon-error.txt"))
        .ok()
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

fn driver_check(provider: &str) -> DriverCheck {
    let cli = match provider {
        "claude" => crate::agent_cli::usage_program("claude"),
        "codex" => crate::agent_cli::codex_program(),
        "copilot" => crate::agent_cli::copilot_program(),
        "opencode" => crate::agent_cli::opencode_program(),
        "antigravity" => crate::agent_cli::antigravity_program(),
        "grok-build" => crate::agent_cli::grok_program(),
        "pi" => crate::agent_cli::pi_program(),
        #[cfg(debug_assertions)]
        "fake" => std::env::current_exe().ok(),
        _ => None,
    };
    let enabled = host::supports(provider);
    let note = match (provider, enabled, cli.is_some()) {
        ("fake", _, true) => "Built-in debug scripted provider.".into(),
        (_, true, true) => "Active in ce-ade daemon.".into(),
        (_, true, false) => "Enabled in ce-ade daemon, but CLI was not found.".into(),
        (_, false, true) => "Driver available for testing; not yet enabled in host::AGENTS.".into(),
        (_, false, false) => "Not yet enabled in host::AGENTS and CLI was not found.".into(),
    };
    DriverCheck {
        provider: provider.to_owned(),
        enabled,
        cli_found: cli.is_some(),
        cli_path: cli.map(|path| path.display().to_string()),
        note,
    }
}

fn check_drivers() -> Vec<DriverCheck> {
    let mut drivers: Vec<DriverCheck> = KNOWN_DRIVERS.iter().map(|provider| driver_check(provider)).collect();
    #[cfg(debug_assertions)]
    drivers.push(driver_check("fake"));
    drivers
}

fn installed_exe_path(daemon_home: &Path, exe: &Path, build: &str) -> Option<PathBuf> {
    let name = exe.file_name()?;
    Some(daemon_home.join("bin").join(build).join(name))
}

fn attach_error_file(mut base: String, daemon_home: &Path) -> String {
    if let Some(logged) = read_daemon_error(daemon_home) {
        if !base.contains(&logged) {
            base = format!("{base}\ndaemon-error.txt: {logged}");
        }
    }
    base
}

fn parse_status_turns(answer: &Value) -> Vec<ActiveTurnInfo> {
    answer["turns"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| ActiveTurnInfo {
            chat: row["chat"].as_str().unwrap_or_default().to_owned(),
            turn: row["turn"].as_str().unwrap_or_default().to_owned(),
            provider: row["provider"].as_str().unwrap_or_default().to_owned(),
            cwd: row["cwd"].as_str().unwrap_or_default().to_owned(),
        })
        .collect()
}

/// Inspects the daemon without starting it.
pub fn diagnostics(_app: &AppHandle) -> ServiceDiagnostics {
    let daemon_home = home();
    let chats_dir = Owner::Daemon.dir();
    let current_exe = std::env::current_exe().ok();
    let current_build = current_exe.as_deref().and_then(|exe| launch::build_id(exe).ok());
    let installed_exe = current_exe
        .as_deref()
        .zip(current_build.as_deref())
        .and_then(|(exe, build)| installed_exe_path(&daemon_home, exe, build));
    let installed_exe_exists = installed_exe.as_deref().is_some_and(Path::is_file);
    let control_address = crate::daemon::transport::address(&daemon_home, "control");
    let tools_address = crate::daemon::transport::address(&daemon_home, "tools");
    let state_path = daemon_home.join("daemon.json");
    let state_json = fs::read(&state_path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let error_path = daemon_home.join("daemon-error.txt");
    let error_text = read_daemon_error(&daemon_home);

    let mut found_status = ServiceStatus {
        running: false,
        outdated: false,
        epoch: None,
        version: None,
        pid: None,
        turns: 0,
        keep_awake: None,
        error: None,
        log: error_path.display().to_string(),
        agents: host::AGENTS,
    };
    let mut hello: Option<crate::daemon::Hello> = None;
    let mut active_turns = Vec::new();
    let mut open_chats = Vec::new();
    let mut closing = false;
    let mut connect_error = None;
    let mut ping_ms = None;

    let started = Instant::now();
    let probe = Client::connect(&daemon_home, |_| {}).and_then(|client| {
        let answer = client.call(json!({"op": "status"}), CALL_WAIT)?;
        Ok((client.hello().clone(), answer))
    });
    match probe {
        Ok((daemon_hello, answer)) => {
            ping_ms = Some(started.elapsed().as_millis() as u64);
            let build = answer["hello"]["build"].as_str().unwrap_or(&daemon_hello.build);
            found_status.running = true;
            found_status.epoch = Some(daemon_hello.epoch.clone());
            found_status.outdated = current_build.as_deref().is_some_and(|own| own != build);
            found_status.version = Some(launch::build_version(build).to_owned());
            found_status.pid = answer["hello"]["pid"].as_u64().map(|pid| pid as u32).or(Some(daemon_hello.pid));
            active_turns = parse_status_turns(&answer);
            found_status.turns = active_turns.len();
            found_status.keep_awake = serde_json::from_value(answer["keepAwake"].clone()).ok();
            open_chats = answer["open"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|value| value.as_str().map(str::to_owned))
                .collect();
            closing = answer["closing"].as_bool().unwrap_or(false);
            hello = Some(daemon_hello);
        }
        Err(error) => {
            connect_error = Some(error);
            found_status.error = error_text.clone();
        }
    }

    ServiceDiagnostics {
        status: found_status,
        home: daemon_home.display().to_string(),
        chats_dir: chats_dir.display().to_string(),
        current_exe: current_exe.map(|path| path.display().to_string()),
        current_build,
        installed_exe: installed_exe.map(|path| path.display().to_string()),
        installed_exe_exists,
        control_address,
        tools_address,
        state_file: state_path.display().to_string(),
        state_json,
        error_file: error_path.display().to_string(),
        error_text,
        hello,
        active_turns,
        open_chats,
        closing,
        connect_error,
        ping_ms,
        drivers: check_drivers(),
    }
}

pub fn clear_error(app: &AppHandle) -> Result<ServiceDiagnostics, String> {
    let path = home().join("daemon-error.txt");
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not remove {}: {error}", path.display())),
    }
    Ok(diagnostics(app))
}

pub fn start_service(_app: &AppHandle) -> DaemonTestResult {
    let started = Instant::now();
    let daemon_home = home();
    match client(true).and_then(|c| c.call(json!({"op": "status"}), CALL_WAIT).map(|status| (c.hello().clone(), status))) {
        Ok((hello, status)) => {
            let duration_ms = started.elapsed().as_millis() as u64;
            DaemonTestResult {
                ok: true,
                action: "start".into(),
                provider: None,
                duration_ms,
                connect_ms: Some(duration_ms),
                first_event_ms: None,
                status: Some("running".into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: format!("Daemon ready (PID {}, build {}).", hello.pid, hello.build),
                error: None,
                data: Some(json!({"hello": hello, "status": status})),
                events: Vec::new(),
            }
        }
        Err(error) => DaemonTestResult {
            ok: false,
            action: "start".into(),
            provider: None,
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: None,
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: "Failed to start or connect to the ce-ade daemon.".into(),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        },
    }
}

pub fn ping_service() -> DaemonTestResult {
    let started = Instant::now();
    let daemon_home = home();
    let res = Client::connect(&daemon_home, |_| {}).and_then(|client| {
        let connect_ms = started.elapsed().as_millis() as u64;
        let answer = client.call(json!({"op": "status"}), CALL_WAIT)?;
        Ok((client.hello().clone(), connect_ms, answer))
    });
    match res {
        Ok((hello, connect_ms, answer)) => {
            let duration_ms = started.elapsed().as_millis() as u64;
            let turns = answer["turns"].as_array().map_or(0, Vec::len);
            let open = answer["open"].as_array().map_or(0, Vec::len);
            DaemonTestResult {
                ok: true,
                action: "ping".into(),
                provider: None,
                duration_ms,
                connect_ms: Some(connect_ms),
                first_event_ms: None,
                status: Some("running".into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: format!("Pong from PID {} in {duration_ms} ms ({turns} active turn(s), {open} idle chat(s)).", hello.pid),
                error: None,
                data: Some(answer),
                events: Vec::new(),
            }
        }
        Err(error) => DaemonTestResult {
            ok: false,
            action: "ping".into(),
            provider: None,
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: None,
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: "Ping failed.".into(),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        },
    }
}

pub fn test_models(provider: &str) -> DaemonTestResult {
    let provider = provider.trim().to_owned();
    let started = Instant::now();
    let daemon_home = home();
    if !is_known_driver(&provider) {
        return DaemonTestResult {
            ok: false,
            action: "models".into(),
            provider: Some(provider.clone()),
            duration_ms: 0,
            connect_ms: None,
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: format!("Unknown daemon driver: {provider}"),
            error: Some(format!("Supported daemon drivers are: {}.", KNOWN_DRIVERS.join(", "))),
            data: None,
            events: Vec::new(),
        };
    }
    let connected = match client(true) {
        Ok(c) => c,
        Err(error) => {
            return DaemonTestResult {
                ok: false,
                action: "models".into(),
                provider: Some(provider),
                duration_ms: started.elapsed().as_millis() as u64,
                connect_ms: None,
                first_event_ms: None,
                status: Some("error".into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: "Could not start or connect to daemon before probing models.".into(),
                error: Some(attach_error_file(error, &daemon_home)),
                data: None,
                events: Vec::new(),
            };
        }
    };
    let connect_ms = started.elapsed().as_millis() as u64;
    match connected.call(json!({"op": "models", "provider": provider}), MODELS_WAIT) {
        Ok(list) => {
            let count = list.as_array().map_or(0, Vec::len);
            DaemonTestResult {
                ok: count > 0,
                action: "models".into(),
                provider: Some(provider.clone()),
                duration_ms: started.elapsed().as_millis() as u64,
                connect_ms: Some(connect_ms),
                first_event_ms: None,
                status: Some(if count > 0 { "done" } else { "error" }.into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: if count > 0 {
                    format!("{provider} returned {count} model(s).")
                } else {
                    format!("{provider} returned an empty model list.")
                },
                error: (count == 0).then(|| "Provider returned no models.".into()),
                data: Some(list),
                events: Vec::new(),
            }
        }
        Err(error) => DaemonTestResult {
            ok: false,
            action: "models".into(),
            provider: Some(provider.clone()),
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: Some(connect_ms),
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: format!("Model probe failed for {provider}."),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        },
    }
}

pub fn test_prompt(
    app: &AppHandle,
    provider: &str,
    cwd: Option<String>,
    prompt: String,
    model: Option<String>,
    effort: Option<String>,
    access: Option<String>,
    timeout_secs: Option<u64>,
    include_mcp: Option<bool>,
) -> DaemonTestResult {
    let provider = provider.trim().to_owned();
    let started = Instant::now();
    let daemon_home = home();
    if !is_known_driver(&provider) {
        return DaemonTestResult {
            ok: false,
            action: "prompt".into(),
            provider: Some(provider.clone()),
            duration_ms: 0,
            connect_ms: None,
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: format!("Unknown daemon driver: {provider}"),
            error: Some(format!("Supported daemon drivers are: {}.", KNOWN_DRIVERS.join(", "))),
            data: None,
            events: Vec::new(),
        };
    }
    let prompt_text = if prompt.trim().is_empty() {
        "Reply with the single word ok.".to_owned()
    } else {
        prompt
    };
    let access_mode = match access.as_deref() {
        Some("read") => "read",
        _ => "none",
    };
    let timeout = timeout_secs.unwrap_or(45).clamp(5, 180);
    let work_dir = match cwd.as_deref().map(str::trim).filter(|path| !path.is_empty() && Path::new(path).is_dir()) {
        Some(existing) => PathBuf::from(existing),
        None => {
            let scratch = daemon_home.join("test-cwd");
            if let Err(error) = fs::create_dir_all(&scratch) {
                return DaemonTestResult {
                    ok: false,
                    action: "prompt".into(),
                    provider: Some(provider),
                    duration_ms: started.elapsed().as_millis() as u64,
                    connect_ms: None,
                    first_event_ms: None,
                    status: Some("error".into()),
                    stop_reason: None,
                    reply: None,
                    thought: None,
                    usage: None,
                    summary: "Could not prepare test working directory.".into(),
                    error: Some(error.to_string()),
                    data: None,
                    events: Vec::new(),
                };
            }
            scratch
        }
    };

    let (sender, receiver) = std::sync::mpsc::channel::<Option<Value>>();
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            return DaemonTestResult {
                ok: false,
                action: "prompt".into(),
                provider: Some(provider),
                duration_ms: started.elapsed().as_millis() as u64,
                connect_ms: None,
                first_event_ms: None,
                status: Some("error".into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: "Could not locate current executable.".into(),
                error: Some(error.to_string()),
                data: None,
                events: Vec::new(),
            };
        }
    };
    let test_client = match launch::ensure(&daemon_home, &exe, move |event| {
        let _ = sender.send(event);
    }) {
        Ok(client) => client,
        Err(error) => {
            return DaemonTestResult {
                ok: false,
                action: "prompt".into(),
                provider: Some(provider),
                duration_ms: started.elapsed().as_millis() as u64,
                connect_ms: None,
                first_event_ms: None,
                status: Some("error".into()),
                stop_reason: None,
                reply: None,
                thought: None,
                usage: None,
                summary: "Could not start or connect to the ce-ade daemon.".into(),
                error: Some(attach_error_file(error, &daemon_home)),
                data: None,
                events: Vec::new(),
            };
        }
    };
    let connect_ms = started.elapsed().as_millis() as u64;
    let epoch = test_client.hello().epoch.clone();
    if let Err(error) = test_client.call(json!({"op": "subscribe", "epoch": epoch, "after": 0}), CALL_WAIT) {
        return DaemonTestResult {
            ok: false,
            action: "prompt".into(),
            provider: Some(provider),
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: Some(connect_ms),
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: "Failed to subscribe to daemon event stream.".into(),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        };
    }

    let chat_id = format!("{TEMPORARY}diag-{}", uuid::Uuid::new_v4());
    let turn_id = format!("diag-{}", uuid::Uuid::new_v4());
    let cwd_text = work_dir.display().to_string();
    let request = PromptRequest {
        turn_id: turn_id.clone(),
        project: cwd_text.clone(),
        agent: provider.clone(),
        session: chat_id.clone(),
        prompt: String::new(),
        permission_mode: if access_mode == "read" { "read-project-strict".into() } else { "policy".into() },
        policy_json: if access_mode == "read" { String::new() } else { r#"{"defaultAction":"deny"}"#.into() },
        timeout_secs: timeout as u32,
        ..Default::default()
    };
    let mcp_servers = if include_mcp.unwrap_or(false) {
        match servers(app, &request) {
            Ok(list) => list,
            Err(error) => {
                return DaemonTestResult {
                    ok: false,
                    action: "prompt".into(),
                    provider: Some(provider),
                    duration_ms: started.elapsed().as_millis() as u64,
                    connect_ms: Some(connect_ms),
                    first_event_ms: None,
                    status: Some("error".into()),
                    stop_reason: None,
                    reply: None,
                    thought: None,
                    usage: None,
                    summary: "Failed to prepare MCP server configuration for test prompt.".into(),
                    error: Some(error),
                    data: None,
                    events: Vec::new(),
                };
            }
        }
    } else {
        Vec::new()
    };
    let mcp_count = mcp_servers.len();
    let spec = Spec {
        turn: turn_id.clone(),
        chat: chat_id.clone(),
        provider: provider.clone(),
        cwd: cwd_text,
        text: prompt_text,
        images: Vec::new(),
        model: named(&model),
        effort: named(&effort),
        fast: false,
        servers: mcp_servers,
        access: access_mode.into(),
        ask_first: false,
        unattended: true,
        temporary: true,
        writable: Vec::new(),
        timeout_secs: timeout,
        tools: Default::default(),
        rules: json!(Rules { worktree: None, memory: Memory::default(), request }),
        launch: host::custom_launch(&provider).unwrap_or_default(),
    };

    emit_log(
        AgentRuntime::Daemon,
        &turn_id,
        "sent",
        format!(
            "[test] {} --model {} --effort {} --access {} --mcp {} --temporary",
            provider,
            spec.model.as_deref().unwrap_or("default"),
            spec.effort.as_deref().unwrap_or("default"),
            spec.access,
            mcp_count
        ),
    );

    if let Err(error) = test_client.call(json!({"op": "prompt", "spec": spec}), CALL_WAIT) {
        emit_log(AgentRuntime::Daemon, &turn_id, "ce-ade", format!("[test] prompt error: {error}"));
        return DaemonTestResult {
            ok: false,
            action: "prompt".into(),
            provider: Some(provider),
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: Some(connect_ms),
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: "Daemon rejected the test prompt.".into(),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        };
    }

    let deadline = Instant::now() + Duration::from_secs(timeout + 15);
    let mut events = Vec::new();
    let mut first_event_ms = None;
    let mut reply = String::new();
    let mut thought = String::new();
    let finished_status;
    let mut stop_reason = None;
    let mut usage = None;
    let error_message;

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            let _ = test_client.call(json!({"op": "cancel", "turn": turn_id}), Duration::from_secs(5));
            error_message = Some(format!("Timed out after {}s waiting for finished event.", timeout + 15));
            finished_status = Some("timeout".to_owned());
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok(Some(event)) => {
                if event["turn"].as_str() != Some(turn_id.as_str()) {
                    continue;
                }
                let elapsed_ms = started.elapsed().as_millis() as u64;
                if first_event_ms.is_none() {
                    first_event_ms = Some(elapsed_ms);
                }
                let kind = event["event"].as_str().unwrap_or_default().to_owned();
                let data = event["data"].clone();
                if kind == "update" {
                    match data["sessionUpdate"].as_str() {
                        Some("agent_message_chunk") => {
                            if let Some(text) = data["content"]["text"].as_str() {
                                reply.push_str(text);
                            }
                        }
                        Some("agent_thought_chunk") => {
                            if let Some(text) = data["content"]["text"].as_str() {
                                thought.push_str(text);
                            }
                        }
                        _ => {}
                    }
                }
                if events.len() < MAX_TEST_EVENTS {
                    events.push(DaemonTestEvent {
                        elapsed_ms,
                        seq: event["seq"].as_u64(),
                        kind: kind.clone(),
                        data: data.clone(),
                    });
                }
                if kind == "finished" {
                    finished_status = data["status"].as_str().map(str::to_owned);
                    stop_reason = data["stopReason"].as_str().map(str::to_owned);
                    if !data["usage"].is_null() {
                        usage = Some(data["usage"].clone());
                    }
                    error_message = data["message"].as_str().map(str::to_owned);
                    break;
                }
            }
            Ok(None) => {
                error_message = Some(attach_error_file("Daemon connection closed before the test turn finished.".into(), &daemon_home));
                finished_status = Some("error".to_owned());
                break;
            }
            Err(_) => {
                let _ = test_client.call(json!({"op": "cancel", "turn": turn_id}), Duration::from_secs(5));
                error_message = Some(format!("Timed out after {}s waiting for finished event.", timeout + 15));
                finished_status = Some("timeout".to_owned());
                break;
            }
        }
    }

    let _ = test_client.call(json!({"op": "close", "chat": chat_id}), Duration::from_secs(5));
    let ok = finished_status.as_deref() == Some("done");
    let duration_ms = started.elapsed().as_millis() as u64;
    let reply_opt = (!reply.is_empty()).then_some(reply);
    let thought_opt = (!thought.is_empty()).then_some(thought);
    let summary = if ok {
        format!("{provider} finished in {duration_ms} ms.")
    } else {
        format!(
            "{provider} ended with status {} after {duration_ms} ms.",
            finished_status.as_deref().unwrap_or("unknown")
        )
    };
    emit_log(
        AgentRuntime::Daemon,
        &turn_id,
        "ce-ade",
        format!("[test] ← {}", error_message.as_deref().unwrap_or(if ok { "done" } else { "failed" })),
    );

    DaemonTestResult {
        ok,
        action: "prompt".into(),
        provider: Some(provider),
        duration_ms,
        connect_ms: Some(connect_ms),
        first_event_ms,
        status: finished_status,
        stop_reason,
        reply: reply_opt,
        thought: thought_opt,
        usage,
        summary,
        error: error_message,
        data: None,
        events,
    }
}

/// One unattended turn on the same permission and work-mode path a chat uses.
pub(crate) fn run_compat_prompt(app: &AppHandle, mut request: PromptRequest, timeout_secs: u64) -> DaemonTestResult {
    let provider = request.agent.clone();
    let started = Instant::now();
    let daemon_home = home();
    let timeout = timeout_secs.clamp(5, 180);
    request.timeout_secs = timeout as u32;
    if let Err(error) = prepare(app, &mut request) {
        return compat_error(&provider, started, "Could not prepare the compatibility prompt.", error);
    }
    let servers = match servers(app, &request) {
        Ok(list) => list,
        Err(error) => return compat_error(&provider, started, "Could not prepare MCP servers for the compatibility prompt.", error),
    };
    let (sender, receiver) = std::sync::mpsc::channel::<Option<Value>>();
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => return compat_error(&provider, started, "Could not locate current executable.", error.to_string()),
    };
    let test_client = match launch::ensure(&daemon_home, &exe, move |event| {
        let _ = sender.send(event);
    }) {
        Ok(client) => client,
        Err(error) => return compat_error(&provider, started, "Could not start or connect to the ce-ade daemon.", attach_error_file(error, &daemon_home)),
    };
    let connect_ms = started.elapsed().as_millis() as u64;
    let epoch = test_client.hello().epoch.clone();
    if let Err(error) = test_client.call(json!({"op": "subscribe", "epoch": epoch, "after": 0}), CALL_WAIT) {
        return compat_error(&provider, started, "Failed to subscribe to daemon event stream.", attach_error_file(error, &daemon_home));
    }
    let chat_id = temporary_chat();
    let turn_id = request.turn_id.clone();
    let spec = match spec(Some(app), &request, &chat_id, servers) {
        Ok(mut spec) => {
            spec.unattended = true;
            spec.temporary = true;
            spec.timeout_secs = timeout;
            spec
        }
        Err(error) => return compat_error(&provider, started, "Could not build the compatibility turn.", error),
    };
    emit_log(
        AgentRuntime::Daemon,
        &turn_id,
        "sent",
        format!(
            "[compat] {} --mode {} --permission {} --access {} --temporary",
            provider,
            request.work_mode.as_deref().unwrap_or("agent"),
            request.permission_mode,
            spec.access
        ),
    );
    if let Err(error) = test_client.call(json!({"op": "prompt", "spec": spec}), CALL_WAIT) {
        emit_log(AgentRuntime::Daemon, &turn_id, "ce-ade", format!("[compat] prompt error: {error}"));
        return DaemonTestResult {
            ok: false,
            action: "compat".into(),
            provider: Some(provider),
            duration_ms: started.elapsed().as_millis() as u64,
            connect_ms: Some(connect_ms),
            first_event_ms: None,
            status: Some("error".into()),
            stop_reason: None,
            reply: None,
            thought: None,
            usage: None,
            summary: "Daemon rejected the compatibility prompt.".into(),
            error: Some(attach_error_file(error, &daemon_home)),
            data: None,
            events: Vec::new(),
        };
    }

    let deadline = Instant::now() + Duration::from_secs(timeout + 15);
    let mut events = Vec::new();
    let mut first_event_ms = None;
    let mut reply = String::new();
    let mut thought = String::new();
    let finished_status;
    let mut stop_reason = None;
    let mut usage = None;
    let error_message;

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            let _ = test_client.call(json!({"op": "cancel", "turn": turn_id}), Duration::from_secs(5));
            error_message = Some(format!("Timed out after {}s waiting for finished event.", timeout + 15));
            finished_status = Some("timeout".to_owned());
            break;
        }
        match receiver.recv_timeout(remaining) {
            Ok(Some(event)) => {
                if event["turn"].as_str() != Some(turn_id.as_str()) {
                    continue;
                }
                let elapsed_ms = started.elapsed().as_millis() as u64;
                if first_event_ms.is_none() {
                    first_event_ms = Some(elapsed_ms);
                }
                let kind = event["event"].as_str().unwrap_or_default().to_owned();
                let data = event["data"].clone();
                if kind == "update" {
                    match data["sessionUpdate"].as_str() {
                        Some("agent_message_chunk") => {
                            if let Some(text) = data["content"]["text"].as_str() {
                                reply.push_str(text);
                            }
                        }
                        Some("agent_thought_chunk") => {
                            if let Some(text) = data["content"]["text"].as_str() {
                                thought.push_str(text);
                            }
                        }
                        _ => {}
                    }
                }
                if events.len() < MAX_TEST_EVENTS {
                    events.push(DaemonTestEvent {
                        elapsed_ms,
                        seq: event["seq"].as_u64(),
                        kind: kind.clone(),
                        data: data.clone(),
                    });
                }
                if kind == "finished" {
                    finished_status = data["status"].as_str().map(str::to_owned);
                    stop_reason = data["stopReason"].as_str().map(str::to_owned);
                    if !data["usage"].is_null() {
                        usage = Some(data["usage"].clone());
                    }
                    error_message = data["message"].as_str().map(str::to_owned);
                    break;
                }
            }
            Ok(None) => {
                error_message = Some(attach_error_file("Daemon connection closed before the compatibility turn finished.".into(), &daemon_home));
                finished_status = Some("error".to_owned());
                break;
            }
            Err(_) => {
                let _ = test_client.call(json!({"op": "cancel", "turn": turn_id}), Duration::from_secs(5));
                error_message = Some(format!("Timed out after {}s waiting for finished event.", timeout + 15));
                finished_status = Some("timeout".to_owned());
                break;
            }
        }
    }

    let _ = test_client.call(json!({"op": "close", "chat": chat_id}), Duration::from_secs(5));
    let ok = finished_status.as_deref() == Some("done") && !reply.trim().is_empty();
    let duration_ms = started.elapsed().as_millis() as u64;
    let reply_opt = (!reply.is_empty()).then_some(reply);
    let thought_opt = (!thought.is_empty()).then_some(thought);
    let summary = if ok {
        format!("{provider} finished in {duration_ms} ms.")
    } else if finished_status.as_deref() == Some("done") {
        format!("{provider} finished without a reply after {duration_ms} ms.")
    } else {
        format!(
            "{provider} ended with status {} after {duration_ms} ms.",
            finished_status.as_deref().unwrap_or("unknown")
        )
    };
    emit_log(
        AgentRuntime::Daemon,
        &turn_id,
        "ce-ade",
        format!("[compat] ← {}", error_message.as_deref().unwrap_or(if ok { "done" } else { "failed" })),
    );

    DaemonTestResult {
        ok,
        action: "compat".into(),
        provider: Some(provider),
        duration_ms,
        connect_ms: Some(connect_ms),
        first_event_ms,
        status: finished_status,
        stop_reason,
        reply: reply_opt,
        thought: thought_opt,
        usage,
        summary,
        error: if ok { None } else { error_message.or_else(|| Some("The compatibility turn did not return a reply.".into())) },
        data: None,
        events,
    }
}

pub(crate) fn cancel_compat_turn(turn: &str) -> Result<(), String> {
    client(true)?.call(json!({"op": "cancel", "turn": turn}), Duration::from_secs(5)).map(drop)
}

fn compat_error(provider: &str, started: Instant, summary: &str, error: String) -> DaemonTestResult {
    DaemonTestResult {
        ok: false,
        action: "compat".into(),
        provider: Some(provider.to_owned()),
        duration_ms: started.elapsed().as_millis() as u64,
        connect_ms: None,
        first_event_ms: None,
        status: Some("error".into()),
        stop_reason: None,
        reply: None,
        thought: None,
        usage: None,
        summary: summary.into(),
        error: Some(error),
        data: None,
        events: Vec::new(),
    }
}
