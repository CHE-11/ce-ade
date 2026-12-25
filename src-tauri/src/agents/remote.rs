//! The window's side of ce-ade's agent service. It prepares a turn, sends it to the daemon and
//! follows the events. The daemon keeps going when nobody follows, so a turn can be joined again.
use super::backend::{AgentBackend, Chat};
use super::*;
use crate::agent_permissions::Memory;
use crate::daemon::client::Client;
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

/// Connects, replacing a daemon of another build when it has nothing to do.
fn client(start: bool) -> Result<Arc<Client>, String> {
    let current = || with_link(|link| link.client.clone().filter(|client| client.alive()));
    if let Some(client) = current() {
        return Ok(client);
    }
    let _connecting = CONNECTING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(client) = current() {
        return Ok(client);
    }
    if CLOSING.load(Ordering::SeqCst) {
        return Err("ce-ade is closing.".into());
    }
    let mut client = connect(start)?;
    let build = std::env::current_exe().map_err(|error| error.to_string()).and_then(|exe| launch::build_id(&exe))?;
    if start && client.hello().build != build {
        // Refused while a turn runs. The old daemon then stays until the next idle connection.
        if client.call(json!({"op": "shutdown"}), CALL_WAIT).is_ok() {
            let end = Instant::now() + Duration::from_secs(25);
            while client.alive() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            drop(client);
            client = connect(true)?;
        }
    }
    let hello = client.hello().clone();
    if hello.protocol != PROTOCOL {
        return Err("Agents from another version of ce-ade are still working. Wait for them, or stop them in Settings > Agents.".into());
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
    Ok(client)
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
    /// Its build differs from this window's. It is replaced once it has nothing to do.
    outdated: bool,
    version: Option<String>,
    pid: Option<u32>,
    turns: usize,
    error: Option<String>,
    log: String,
    agents: &'static [&'static str],
}

pub fn status() -> ServiceStatus {
    let mut found = ServiceStatus {
        running: false, outdated: false, version: None, pid: None, turns: 0, error: None,
        log: home().join("daemon-error.txt").display().to_string(), agents: host::AGENTS,
    };
    let current = with_link(|link| link.client.clone().filter(|client| client.alive()));
    let answer = match current {
        Some(client) => client.call(json!({"op": "status"}), CALL_WAIT),
        // Looking must not start the daemon, and must not claim its events.
        None => Client::connect(&home(), |_| {}).and_then(|client| client.call(json!({"op": "status"}), CALL_WAIT)),
    };
    if let Ok(answer) = answer {
        let build = answer["hello"]["build"].as_str().unwrap_or_default();
        found.running = true;
        found.outdated = std::env::current_exe().ok().and_then(|exe| launch::build_id(&exe).ok()).is_some_and(|own| own != build);
        found.version = build.split('-').next().map(str::to_owned);
        found.pid = answer["hello"]["pid"].as_u64().map(|pid| pid as u32);
        found.turns = answer["turns"].as_array().map_or(0, Vec::len);
    } else {
        found.error = fs::read_to_string(&found.log).ok().filter(|text| !text.trim().is_empty());
    }
    found
}

/// Ends the daemon and every agent in it. The next message starts a new one.
pub fn stop() -> Result<(), String> {
    let client = match with_link(|link| link.client.clone().filter(|client| client.alive())) {
        Some(client) => client,
        None => match Client::connect(&home(), |_| {}) {
            Ok(client) => Arc::new(client),
            Err(_) => return Ok(()),
        },
    };
    client.call(json!({"op": "shutdown", "force": true}), CALL_WAIT)?;
    let end = Instant::now() + Duration::from_secs(25);
    while client.alive() {
        if Instant::now() >= end {
            return Err("The agents did not stop in time.".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// The window is closing. `keep` leaves the running turns to the daemon.
pub(crate) fn shutdown(keep: bool) {
    CLOSING.store(true, Ordering::SeqCst);
    if !keep && let Err(error) = stop() {
        eprintln!("{error}");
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
    let _registered = paseo::Registered::new(&rules.request);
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
pub(super) fn close_chat(project: &str, agent: &str, name: &str) -> Result<bool, String> {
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

/// Record IDs of the chats whose agent is open.
pub(super) fn live_chats() -> Vec<String> {
    let Ok(status) = call(json!({"op": "status"})) else { return Vec::new() };
    let turns = status["turns"].as_array().into_iter().flatten().filter_map(|turn| turn["chat"].as_str());
    turns.chain(status["open"].as_array().into_iter().flatten().filter_map(Value::as_str)).map(str::to_owned).collect()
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
    let mut pending = pending_permissions().lock().unwrap_or_else(|e| e.into_inner());
    if pending.get(turn).is_some_and(|known| *id == known.request_id.as_str()) {
        pending.remove(turn);
    }
    drop(pending);
    let _ = crate::windows::emit_turn(app, turn, "agent-permission-cleared", json!({"requestId": id}));
}

/// Follows one turn of the daemon.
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
            "waiting" => self.emit(session_update(&drivers::say("agent_thought_chunk", "Waiting for another chat to finish editing this project.\n"))),
            _ if self.app.is_none() => {}
            "permission" if open => {
                let app = self.app?;
                let id = data["id"].as_str().unwrap_or_default().to_owned();
                let rule = serde_json::from_value(data["rule"].clone()).unwrap_or_default();
                pending_permissions().lock().unwrap_or_else(|e| e.into_inner()).insert(turn.clone(), PendingPermission {
                    request_id: id.clone(), reply: PermissionReply::Daemon(self.source.to_owned()), project: request.project.clone(), rule,
                });
                self.emit(json!({"method": "session/request_permission", "params": {"toolCall": data["call"]}}));
                let _ = crate::windows::emit_turn(app, turn, "agent-permission-request", json!({
                    "turnId": turn, "requestId": id, "toolCall": data["call"], "prompt": data["preview"],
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
                    if let Some(finished) = events.iter().find_map(|event| self.show(event, &answered)) {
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
            let stop = || prompt_stop::stopped() || running_lock().get(&self.request.turn_id).is_some_and(|run| run.cancelled);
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

fn spec(app: Option<&AppHandle>, request: &PromptRequest, chat: &str, servers: Vec<Value>) -> Result<Spec, String> {
    let (text, images) = paseo::split_prompt(request)?;
    let access = access_name(request);
    let mut kept = request.clone();
    // The rules need neither. The prompt can be large, and a joining window shows only the user's words.
    kept.prompt = display_user_text(&request.project, &text);
    kept.attachments = Vec::new();
    Ok(Spec {
        turn: request.turn_id.clone(), chat: chat.to_owned(), provider: request.agent.clone(), cwd: request.cwd().to_owned(), text, images,
        model: named(&request.model), effort: named(&request.thinking), fast: request.fast == Some(true),
        servers,
        access: access.into(), ask_first: access == "full" && !request.always_ask.is_empty(), unattended: false, temporary: false,
        writable: if access == "edit" { request.additional_projects.iter().filter(|row| !row.read_only()).map(|row| row.path.clone()).collect() } else { Vec::new() },
        timeout_secs: request.timeout_secs.into(), tools: Default::default(),
        rules: json!(Rules { worktree: request.worktree.clone(), memory: Memory::of(app), request: kept }),
    })
}

fn servers(app: &AppHandle, request: &PromptRequest) -> Result<Vec<Value>, String> {
    Ok(paseo::mcp_servers(app, request, AgentRuntime::Daemon)?.as_array().cloned().unwrap_or_default())
}

/// ACPX needs the policy rewritten. The daemon applies it as the user wrote it.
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
    let _registered = paseo::Registered::new(request);
    let _scope = crate::codemode::enter(app, request, false);
    private(Some(app), request, spec(Some(app), request, chat, servers(app, request)?)?)
}

/// One Swarm worker. It gets the given tools, and nothing of its provider's own when there are any.
pub(super) fn worker(app: &AppHandle, request: &PromptRequest, servers: Vec<Value>) -> Result<(Attempt, String), String> {
    let _registered = paseo::Registered::new(request);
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
}

/// Asks the provider which models the account can use, and keeps the answer for the next start.
pub(super) fn models(agent: &str) -> Result<Vec<Model>, String> {
    let list = client(true)?.call(json!({"op": "models", "provider": agent}), MODELS_WAIT)?;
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
        options.push(AdvertisedConfig { id: "reasoning_effort".into(), current: None, values: row.efforts.clone() });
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
        let request = &request;
        let _registered = paseo::Registered::new(request);
        let _scope = (request.work_mode.as_deref() != Some("simple")).then(|| crate::codemode::enter(app, request, false));
        begin(request, &spec(Some(app), request, &saved.record_id, servers(app, request)?)?)?;
        emit(app, request, session_update(&json!({"sessionUpdate": "ce_ade_rules", "rules": rules})));
        report_launch(app, request);
        let mut result = follow(app, request)?;
        result.record_id = Some(saved.record_id);
        Ok(result)
    }

    fn cancel(&self, app: &AppHandle, chat: &Chat, turn: Option<&str>, cooperative: bool) -> Result<(), String> {
        if let Some(turn) = turn {
            // The turn can still be at a step before the chat's own reply.
            cheap::cancel(turn, chat.project, chat.agent, chat.session)?;
            swarm::stop(turn);
        }
        paseo::Paseo.cancel(app, chat, turn, cooperative)
    }

    // Every prompt carries its model, so the next one applies the change.
    fn set_model(&self, _app: &AppHandle, _chat: &Chat, model: &str) -> Result<Value, String> {
        validate_token(model, "model")?;
        Ok(Value::Null)
    }
}
