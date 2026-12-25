//! Runs chats on a private Paseo daemon.
//!
//! `bridge.mjs` owns the daemon and speaks its protocol. This side decides: every approval goes
//! through `access::decide`, and the user answers what that leaves open. The daemon has its own
//! folder, port and password, so Paseo Desktop and other agents never share it.
use super::*;
use super::backend::{AgentBackend, Chat};
use chats::{Link, Owner, Turn};
use std::collections::VecDeque;
use std::process::ChildStdin;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};

/// The daemon and its client must be the same version. Change it only after the checks in
/// `scripts/paseo-gate.mjs` pass on the new one.
const VERSION: &str = "0.22.4";
const BRIDGE: &str = include_str!("paseo/bridge.mjs");
/// Pi runs tools without asking. It is started through this file, which makes it ask.
const PI_GATE: &str = include_str!("paseo/pi-gate.mjs");
/// Providers whose approvals were checked against their real CLI. Everything else stays on acpx.
/// The frontend keeps the same list in `PASEO_AGENTS`.
const AGENTS: &[&str] = &["codex", "claude", "copilot", "opencode", "grok-build", "antigravity", "pi"];
/// How long the bridge may take to end a stopped turn before the chat moves on.
const STOP_WAIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(50);

pub(crate) fn supports(agent: &str) -> bool {
    AGENTS.contains(&agent)
}

pub(super) fn selected(app: &AppHandle) -> bool {
    crate::app_settings::app_settings(app).is_ok_and(|s| s.agents.chat_runtime == crate::app_settings::AgentRuntime::Paseo)
}

// ---------- Install ----------

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("paseo"))
}

fn sdk(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(folder(app)?.join(format!("sdk-{VERSION}")))
}

fn installed(sdk: &Path) -> bool {
    // npm can stop halfway. The marker is written only after it finished.
    sdk.join("installed").is_file() && sdk.join("node_modules/@getpaseo/cli/dist/index.js").is_file()
}

const MISSING: &str = "Paseo is not installed. Install it in Settings > Agents, or switch the runtime to ACPX.";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoStatus {
    version: &'static str,
    installed: bool,
    running: bool,
    agents: &'static [&'static str],
}

pub fn status(app: &AppHandle) -> Result<PaseoStatus, String> {
    Ok(PaseoStatus {
        version: VERSION,
        installed: installed(&sdk(app)?),
        running: HOST.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|host| host.alive()),
        agents: AGENTS,
    })
}

pub fn install(app: &AppHandle) -> Result<PaseoStatus, String> {
    static INSTALLING: Mutex<()> = Mutex::new(());
    let _guard = INSTALLING.try_lock().map_err(|_| "Paseo is already being installed.")?;
    let sdk = sdk(app)?;
    if !installed(&sdk) {
        let npm = crate::editor::resolve_program("npm").map_err(|_| "Install Node.js first. Paseo needs node and npm.")?;
        fs::create_dir_all(&sdk).map_err(|e| format!("Could not create {}: {e}", sdk.display()))?;
        // Without a package.json here, npm would install into the nearest parent that has one.
        fs::write(sdk.join("package.json"), b"{\"private\":true}\n").map_err(|e| e.to_string())?;
        let packages = [format!("@getpaseo/cli@{VERSION}"), format!("@getpaseo/client@{VERSION}")];
        let mut command = crate::agent_cli::cli_command(&npm, &["install", "--save-exact", "--no-audit", "--no-fund", &packages[0], &packages[1]]);
        command.current_dir(&sdk).stdin(Stdio::null());
        hide_window(&mut command);
        let output = command.output().map_err(|e| format!("Could not run npm: {e}"))?;
        if !output.status.success() {
            let text = String::from_utf8_lossy(&output.stderr);
            let tail: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).rev().take(4).collect();
            return Err(format!("npm could not install Paseo. {}", tail.into_iter().rev().collect::<Vec<_>>().join(" ")));
        }
        fs::write(sdk.join("installed"), VERSION).map_err(|e| e.to_string())?;
        if !installed(&sdk) {
            return Err("npm finished, but Paseo is incomplete. Try again.".into());
        }
    }
    status(app)
}

// ---------- Bridge process ----------

/// How to start the providers that Paseo cannot find by itself.
fn launch_commands(node: &Path, pi_gate: &Path) -> Value {
    let found: [(&str, Option<PathBuf>, &[&str]); 3] = [
        ("opencode", crate::agent_cli::opencode_program(), &[]),
        ("grok-build", crate::agent_cli::grok_program(), &["agent", "stdio"]),
        ("antigravity", crate::agent_cli::antigravity_program(), &["acp"]),
    ];
    let commands = found.into_iter().filter_map(|(agent, program, args)| {
        let argv: Vec<String> = std::iter::once(program?.display().to_string()).chain(args.iter().map(|arg| arg.to_string())).collect();
        Some((agent.to_owned(), json!(argv)))
    });
    let pi = crate::agent_cli::pi_program().map(|program| ("pi".to_owned(), json!([node, pi_gate, program])));
    Value::Object(commands.chain(pi).collect())
}

enum Reply {
    Event(Value),
    Done(Result<Value, String>),
}

type Calls = Arc<Mutex<HashMap<String, Sender<Reply>>>>;

struct Host {
    input: Mutex<Option<ChildStdin>>,
    calls: Calls,
    alive: Arc<AtomicBool>,
    child: crate::agent_cli::OwnedCatalogChild,
}

static HOST: Mutex<Option<Arc<Host>>> = Mutex::new(None);
static CLOSED: AtomicBool = AtomicBool::new(false);
const GONE: &str = "Paseo stopped. Send the message again to restart it.";

impl Host {
    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    fn start(app: &AppHandle) -> Result<Self, String> {
        let sdk = sdk(app)?;
        if !installed(&sdk) {
            return Err(MISSING.into());
        }
        let folder = folder(app)?;
        let script = folder.join(if cfg!(debug_assertions) { "bridge-dev.mjs" } else { "bridge.mjs" });
        let pi_gate = folder.join(if cfg!(debug_assertions) { "pi-gate-dev.mjs" } else { "pi-gate.mjs" });
        for (path, text) in [(&script, BRIDGE), (&pi_gate, PI_GATE)] {
            fs::write(path, text).map_err(|e| format!("Could not prepare Paseo: {e}"))?;
        }
        let node = crate::editor::resolve_program("node").map_err(|_| "Install Node.js first. Paseo needs it.")?;
        let mut command = Command::new(&node);
        command.arg(&script).arg("--sdk").arg(&sdk)
            .arg("--home").arg(folder.join(if cfg!(debug_assertions) { "home-dev" } else { "home" }))
            .arg("--providers").arg(launch_commands(&node, &pi_gate).to_string())
            .current_dir(&folder)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        // Paseo looks for the providers on PATH. ce-ade can find installs that PATH misses.
        let found = AGENTS.iter().filter_map(|agent| crate::agent_cli::usage_program(agent)).chain(crate::agent_cli::codex_program());
        let mut paths: Vec<PathBuf> = found.filter_map(|program| program.parent().map(Path::to_path_buf)).filter(|dir| dir.is_absolute()).collect();
        paths.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
        if let Ok(path) = std::env::join_paths(paths) {
            command.env("PATH", path);
        }
        hide_window(&mut command);
        Self::spawn(command)
    }

    fn spawn(mut command: Command) -> Result<Self, String> {
        let mut child = command.spawn().map_err(|e| format!("Could not start Paseo: {e}"))?;
        let input = child.stdin.take().ok_or("Could not start Paseo.")?;
        let output = child.stdout.take().ok_or("Could not start Paseo.")?;
        let calls = Calls::default();
        let alive = Arc::new(AtomicBool::new(true));
        let (reader_calls, reader_alive) = (calls.clone(), alive.clone());
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                let Ok(mut message) = serde_json::from_str::<Value>(&line) else { continue };
                let Some(id) = message["id"].as_str().map(str::to_owned) else { continue };
                let mut calls = reader_calls.lock().unwrap_or_else(|e| e.into_inner());
                if message.get("event").is_some() {
                    if let Some(call) = calls.get(&id) {
                        let _ = call.send(Reply::Event(message["event"].take()));
                    }
                } else if let Some(call) = calls.remove(&id) {
                    let result = match message["error"].as_str() {
                        Some(error) => Err(error.to_owned()),
                        None => Ok(message["result"].take()),
                    };
                    let _ = call.send(Reply::Done(result));
                }
            }
            // Mark it first. A caller that still gets in is failed by the drain.
            reader_alive.store(false, Ordering::SeqCst);
            for (_, call) in reader_calls.lock().unwrap_or_else(|e| e.into_inner()).drain() {
                let _ = call.send(Reply::Done(Err(GONE.into())));
            }
        });
        Ok(Self {
            input: Mutex::new(Some(input)), calls, alive,
            child: crate::agent_cli::OwnedCatalogChild(Arc::new(Mutex::new(child))),
        })
    }

    fn call(&self, id: &str, mut message: Value) -> Result<Receiver<Reply>, String> {
        let (tx, rx) = channel();
        {
            let mut calls = self.calls.lock().unwrap_or_else(|e| e.into_inner());
            if !self.alive() {
                return Err(GONE.into());
            }
            calls.insert(id.to_owned(), tx);
        }
        message["id"] = json!(id);
        let mut input = self.input.lock().unwrap_or_else(|e| e.into_inner());
        let sent = input.as_mut().ok_or(()).and_then(|input| writeln!(input, "{message}").and_then(|()| input.flush()).map_err(|_| ()));
        if sent.is_err() {
            self.calls.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
            return Err(GONE.into());
        }
        Ok(rx)
    }

    /// Sends an operation whose result nobody waits for.
    fn post(&self, message: Value) {
        let _ = self.call(&format!("post-{}", MEDIA_SEQ.fetch_add(1, Ordering::Relaxed)), message);
    }
}

fn host(app: &AppHandle) -> Result<Arc<Host>, String> {
    let mut current = HOST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(host) = current.as_ref().filter(|host| host.alive()) {
        return Ok(host.clone());
    }
    if CLOSED.load(Ordering::SeqCst) {
        return Err("ce-ade is closing.".into());
    }
    let host = Arc::new(Host::start(app)?);
    *current = Some(host.clone());
    Ok(host)
}

fn running_host() -> Option<Arc<Host>> {
    HOST.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|host| host.alive()).cloned()
}

pub(crate) fn shutdown() {
    CLOSED.store(true, Ordering::SeqCst);
    let Some(host) = HOST.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
    // The bridge stops its daemon when its input closes.
    host.input.lock().unwrap_or_else(|e| e.into_inner()).take();
    let end = Instant::now() + Duration::from_secs(5);
    while host.alive() && Instant::now() < end {
        std::thread::sleep(POLL);
    }
    crate::agent_cli::stop_catalog_child(&host.child.0);
}

// ---------- Chats ----------

/// The saved Paseo chat with this name, if it is open.
pub(super) fn open_chat(project: &str, agent: &str, name: &str) -> Option<AgentSession> {
    supports(agent).then(|| chats::find(&Owner::Paseo.dir(), project, agent, name)).flatten()
}

pub(super) fn create_chat(app: &AppHandle, project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    validate_token(name, "session name")?;
    if !installed(&sdk(app)?) {
        return Err(MISSING.into());
    }
    let chat = chats::create(Owner::Paseo, &Owner::Paseo.dir(), project, agent, name)?;
    crate::project_identity::remember_chat(project, &chat.record_id)?;
    warm(app);
    Ok(chat)
}

/// The daemon takes seconds to start. Begin while the user is still typing.
fn warm(app: &AppHandle) {
    if running_host().is_some() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Ok(host) = host(&app) {
            host.post(json!({"op": "status"}));
        }
    });
}

/// Marks a chat closed. Its provider conversation stays, so reopening it continues.
pub(super) fn close_chat(project: &str, agent: &str, name: &str) -> Result<bool, String> {
    let Some(chat) = open_chat(project, agent, name) else { return Ok(false) };
    let path = session_file(agent, &chat.record_id)?;
    crate::fs_edit::atomic_write(&path.with_extension("ce-ade-closed"), b"true").map_err(|e| format!("Could not close the chat: {e}"))?;
    release(&chat.record_id, &chats::link(&path));
    Ok(true)
}

/// Ends the agent process behind a chat.
pub(super) fn release(record_id: &str, link: &Link) {
    if let Some(host) = running_host() {
        host.post(json!({"op": "delete", "chat": record_id, "agentId": link.agent_id}));
    }
}

/// Record IDs of the chats whose agent the daemon has open. Never starts the daemon.
pub(super) fn live_chats() -> Result<Vec<String>, String> {
    let Some(host) = running_host() else { return Ok(Vec::new()) };
    let id = format!("live-{}", MEDIA_SEQ.fetch_add(1, Ordering::Relaxed));
    let reply = host.call(&id, json!({"op": "live"}))?.recv_timeout(Duration::from_secs(3));
    let Ok(Reply::Done(result)) = reply else {
        host.calls.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        return Err("Paseo did not answer.".into());
    };
    serde_json::from_value(result?["chats"].take()).map_err(|e| e.to_string())
}

// ---------- One turn ----------

fn access_name(mode: &str) -> &'static str {
    match mode {
        "full-access" => "full",
        "edit-project-ask" | "read-anywhere-edit-project" => "edit",
        "policy" => "policy",
        _ => "read",
    }
}

/// True when an always-ask rule names this tool or any command in a chain.
fn must_ask(request: &PromptRequest, call: &Value) -> bool {
    let named = |word: &str| request.always_ask.iter().any(|token| token.eq_ignore_ascii_case(word));
    let command = call.pointer("/rawInput/command").and_then(Value::as_str).unwrap_or_default();
    [call["kind"].as_str(), call["title"].as_str(), call.pointer("/rawInput/name").and_then(Value::as_str)]
        .into_iter().flatten().any(named)
        || !command.is_empty() && (named("bash") || named("shell"))
        || command.split(|c: char| c.is_whitespace() || "|&;()\"'`{}$".contains(c)).any(|word| {
            let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
            named(name) || name.rsplit_once('.').is_some_and(|(stem, ext)| matches!(ext, "exe" | "cmd" | "bat" | "ps1") && named(stem))
        })
}

/// ce-ade's own question tool, as Codex and Claude name it. The provider sets this name, not the model.
pub(super) fn is_question_tool(call: &Value) -> bool {
    call["kind"] == "other" && matches!(call.pointer("/rawInput/name").and_then(Value::as_str),
        Some("ce-ade-questions.ask_question" | "mcp__ce-ade-questions__ask_question"))
}

fn decide(app: Option<&AppHandle>, request: &PromptRequest, call: &Value, preview: &str) -> access::Access {
    // Asking the user something is safe in every mode.
    if is_question_tool(call) {
        return access::Access::Allow;
    }
    let decision = access::decide(&crate::agent_permissions::Memory::of(app), request, Some(call), preview);
    // Full Access asks only about what the user listed. acpx approves the rest the same way.
    if matches!(decision, access::Access::Ask(_)) && request.permission_mode == "full-access" && !must_ask(request, call) {
        return access::Access::Allow;
    }
    decision
}

/// Paseo takes text and images. Attachments turn the prompt into ACP blocks.
pub(super) fn split_prompt(request: &PromptRequest) -> Result<(String, Vec<Value>), String> {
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

pub(super) fn mcp_servers(app: &AppHandle, request: &PromptRequest, runtime: AgentRuntime) -> Result<Value, String> {
    if request.work_mode.as_deref() == Some("simple") {
        return Ok(json!([]));
    }
    prepare_dev_servers(app, request, runtime)?;
    let args = mcp_args(app, &request.project, &request.agent, &request.session)?;
    let Some(path) = args.get(1) else { return Ok(json!([])) };
    Ok(read_session_file(Path::new(path))?["mcpServers"].take())
}

struct Asked {
    /// The provider's request.
    provider_id: String,
    /// The request the user sees.
    shown_id: String,
    answer: Receiver<bool>,
}

struct Running<'a> {
    app: &'a AppHandle,
    request: &'a PromptRequest,
    host: Arc<Host>,
    asked: Option<Asked>,
    waiting: VecDeque<(String, Value, String, crate::app_settings::PermissionRule)>,
}

impl Running<'_> {
    fn emit(&self, message: Value) {
        note_tool_events(&self.request.turn_id, &message);
        let _ = crate::windows::emit_turn(self.app, &self.request.turn_id, "agent-event", AgentEvent { turn_id: &self.request.turn_id, message });
    }

    fn update(&self, update: Value) {
        self.emit(json!({"method": "session/update", "params": {"update": update}}));
    }

    fn answer(&self, provider_id: &str, allow: bool) {
        self.host.post(json!({"op": "answer", "turn": self.request.turn_id, "requestId": provider_id, "allow": allow}));
    }

    fn permission(&mut self, event: &mut Value) {
        let id = event["requestId"].as_str().unwrap_or_default().to_owned();
        let call = event["call"].take();
        let preview = event["prompt"].as_str().unwrap_or_default().to_owned();
        match decide(Some(self.app), self.request, &call, &preview) {
            access::Access::Allow => self.answer(&id, true),
            access::Access::Deny(notice) => {
                if let Some(notice) = notice {
                    self.update(notice);
                }
                self.answer(&id, false);
            }
            access::Access::Ask(rule) => {
                self.waiting.push_back((id, call, preview, rule));
                self.show_next();
            }
        }
    }

    // The chat shows one request at a time. An agent can raise several at once.
    fn show_next(&mut self) {
        if self.asked.is_some() {
            return;
        }
        let Some((provider_id, call, preview, rule)) = self.waiting.pop_front() else { return };
        let shown_id = format!("permission-{}", MEDIA_SEQ.fetch_add(1, Ordering::Relaxed));
        let (tx, answer) = channel();
        pending_permissions().lock().unwrap_or_else(|e| e.into_inner()).insert(self.request.turn_id.clone(), PendingPermission {
            request_id: shown_id.clone(), reply: PermissionReply::Native(tx), project: self.request.project.clone(), rule,
        });
        self.update_permission(&shown_id, &call, &preview);
        self.asked = Some(Asked { provider_id, shown_id, answer });
    }

    fn update_permission(&self, shown_id: &str, call: &Value, preview: &str) {
        self.emit(json!({"method": "session/request_permission", "params": {"toolCall": call}}));
        let _ = crate::windows::emit_turn(self.app, &self.request.turn_id, "agent-permission-request", json!({
            "turnId": self.request.turn_id, "requestId": shown_id, "toolCall": call, "prompt": preview,
        }));
    }

    fn poll_answer(&mut self) {
        let Some(asked) = &self.asked else { return };
        let allow = match asked.answer.try_recv() {
            Ok(allow) => allow,
            Err(std::sync::mpsc::TryRecvError::Empty) => return,
            Err(std::sync::mpsc::TryRecvError::Disconnected) => false,
        };
        self.answer(&asked.provider_id, allow);
        self.asked = None;
        self.show_next();
    }

    /// The provider closed a request on its own, for example because the turn ended.
    fn resolved(&mut self, provider_id: &str) {
        self.waiting.retain(|(id, ..)| id != provider_id);
        if self.asked.as_ref().is_some_and(|asked| asked.provider_id == provider_id) {
            self.withdraw();
            self.show_next();
        }
    }

    fn withdraw(&mut self) {
        let Some(asked) = self.asked.take() else { return };
        let mut pending = pending_permissions().lock().unwrap_or_else(|e| e.into_inner());
        if pending.get(&self.request.turn_id).is_some_and(|p| p.request_id == asked.shown_id) {
            pending.remove(&self.request.turn_id);
        }
    }

    // The user can take an hour to answer, so this waits on its own thread.
    fn question(&self, event: Value) {
        let owner = QuestionOwner {
            project: self.request.project.clone(), agent: self.request.agent.clone(),
            session: self.request.session.clone(), turn_id: self.request.turn_id.clone(),
        };
        let host = self.host.clone();
        std::thread::spawn(move || {
            let answers = crate::agent_questions::ask_turn(&owner, &event).ok();
            host.post(json!({"op": "answer", "turn": owner.turn_id, "requestId": event["requestId"], "answers": answers}));
        });
    }
}

/// Lets the question, task and usage tools find the chat a call came from.
pub(super) struct Registered(String);

impl Registered {
    pub(super) fn new(request: &PromptRequest) -> Self {
        running_lock().insert(request.turn_id.clone(), super::Running {
            #[cfg(windows)]
            pid: None,
            child: RunningChild::Paseo, cancelled: false,
            project: request.project.clone(), agent: request.agent.clone(), session: request.session.clone(),
            task_tool_seen_at: None, task_usage: Arc::new(()),
        });
        Self(request.turn_id.clone())
    }
}

impl Drop for Registered {
    fn drop(&mut self) {
        running_lock().remove(&self.0);
        pending_permissions().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
        crate::agent_questions::cancel_for_turn(&self.0);
        crate::tasks::cancel_approvals_for_turn(&self.0);
    }
}

/// The agent log's line for a turn, where acpx shows its command.
fn turn_line(request: &PromptRequest, resumed: bool) -> String {
    let named = |value: &Option<String>| value.as_deref().map(str::trim).filter(|v| !v.is_empty()).unwrap_or("default").to_owned();
    format!("Paseo {VERSION} {} --model {} --thinking {} --access {}{}", request.agent, named(&request.model), named(&request.thinking),
        access_name(&request.permission_mode), if resumed { " --resume" } else { "" })
}

fn log_turn(request: &PromptRequest, resumed: bool) {
    emit_log(AgentRuntime::Paseo, &request.turn_id, "sent", turn_line(request, resumed));
    // Prompts are logged only in Full Access, as on acpx.
    if request.permission_mode == "full-access" {
        emit_log(AgentRuntime::Paseo, &request.turn_id, "sent", format!("stdin\n{}", clip_payload(&request.prompt)));
    }
}

pub(super) struct Paseo;

impl AgentBackend for Paseo {
    fn runtime(&self) -> AgentRuntime {
        AgentRuntime::Paseo
    }

    fn owns(&self, record_id: Option<&str>) -> bool {
        record_id.is_some_and(|id| Owner::of(id) == Some(Owner::Paseo))
    }

    fn start(&self, app: &AppHandle, chat: &Chat, _simple: bool) -> Result<AgentSession, String> {
        if let Some(saved) = open_chat(chat.project, chat.agent, chat.session) {
            warm(app);
            return Ok(saved);
        }
        create_chat(app, chat.project, chat.agent, chat.session)
    }

    fn send(&self, app: &AppHandle, mut request: PromptRequest, _profile: bool) -> Result<TurnResult, String> {
        let saved = open_chat(&request.project, &request.agent, &request.session).ok_or("This chat was closed. Reopen it to continue.")?;
        if request.record_id.as_deref().is_some_and(|id| !id.is_empty() && id != saved.record_id) {
            return Err("This chat changed. Reopen it and try again.".into());
        }
        let rules = prepare_prompt(app, &mut request)?;
        let request = &request;
        let _registered = Registered::new(request);
        let _scope = (request.work_mode.as_deref() != Some("simple")).then(|| crate::codemode::enter(app, request, false));
        let (text, images) = split_prompt(request)?;
        let servers = mcp_servers(app, request, AgentRuntime::Paseo)?;
        prompt_stop::check()?;
        let mut record = Turn::begin(session_file(&request.agent, &saved.record_id)?, &text, &request.turn_id)?;
        let link = record.link().clone();
        let given = |value: &Option<String>| value.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
        let sent = host(app).and_then(|host| {
            let access = access_name(&request.permission_mode);
            let events = host.call(&request.turn_id, json!({
                "op": "prompt", "chat": saved.record_id, "provider": request.agent, "cwd": request.cwd(),
                "agentId": link.agent_id, "handle": link.handle, "text": text, "images": images,
                "model": given(&request.model), "thinking": given(&request.thinking), "fast": request.fast == Some(true),
                "access": access, "askFirst": access == "full" && !request.always_ask.is_empty(), "mcpServers": servers,
            }))?;
            Ok((host, events))
        });
        let (host, events) = match sent {
            Ok(sent) => {
                log_turn(request, link.handle.is_some());
                sent
            }
            Err(error) => {
                emit_log(AgentRuntime::Paseo, &request.turn_id, "ce-ade", format!("Paseo: {error}"));
                record.finish(None)?;
                return Err(error);
            }
        };
        let mut turn = Running { app, request, host, asked: None, waiting: VecDeque::new() };
        turn.update(json!({"sessionUpdate": "ce_ade_rules", "rules": rules}));
        let deadline = (request.timeout_secs > 0).then(|| Instant::now() + Duration::from_secs(request.timeout_secs.into()));
        let mut stop: Option<(Instant, TurnStatus)> = None;
        let outcome = loop {
            match events.recv_timeout(POLL) {
                Ok(Reply::Event(mut event)) => match event["type"].as_str().unwrap_or_default() {
                    "update" => {
                        let update = event["update"].take();
                        record.observe(&update);
                        turn.update(update);
                    }
                    "permission" => turn.permission(&mut event),
                    "question" => turn.question(event),
                    "resolved" => turn.resolved(event["requestId"].as_str().unwrap_or_default()),
                    "sent" => report_launch(app, request),
                    _ => {}
                },
                Ok(Reply::Done(outcome)) => break outcome,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break Err(GONE.into()),
            }
            turn.poll_answer();
            if stop.is_none() {
                let status = if prompt_stop::stopped() { Some(TurnStatus::Cancelled) }
                    else if deadline.is_some_and(|end| Instant::now() >= end) { Some(TurnStatus::Timeout) }
                    else { None };
                if let Some(status) = status {
                    turn.withdraw();
                    turn.waiting.clear();
                    crate::agent_questions::cancel_for_turn(&request.turn_id);
                    turn.host.post(json!({"op": "cancel", "turn": request.turn_id}));
                    stop = Some((Instant::now(), status));
                }
            } else if stop.as_ref().is_some_and(|(since, _)| since.elapsed() > STOP_WAIT) {
                break Ok(json!({"stopReason": "cancelled"}));
            }
        };
        turn.withdraw();
        let stopped = stop.map(|(_, status)| status);
        let (result, failure) = match outcome {
            Ok(result) => {
                let failure = (result["stopReason"] == "error").then(|| result["error"].as_str().unwrap_or("The agent stopped with an error.").to_owned());
                (result, failure)
            }
            Err(error) => (Value::Null, Some(error)),
        };
        let next = result.get("handle").map(|handle| Link { agent_id: result["agentId"].as_str().map(str::to_owned), handle: Some(handle.clone()) });
        record.finish(next)?;
        if result["usage"].is_object() {
            turn.emit(json!({"result": {"stopReason": result["stopReason"], "usage": result["usage"]}}));
        }
        let status = match (&stopped, &failure) {
            (Some(TurnStatus::Timeout), _) => TurnStatus::Timeout,
            (Some(_), _) => TurnStatus::Cancelled,
            (None, Some(_)) => TurnStatus::Error,
            (None, None) if result["stopReason"] == "cancelled" => TurnStatus::Cancelled,
            (None, None) => TurnStatus::Done,
        };
        emit_log(AgentRuntime::Paseo, &request.turn_id, "ce-ade", match &failure {
            Some(error) => format!("← Paseo: {error}"),
            None => format!("← Paseo {}", match status { TurnStatus::Done => "done", TurnStatus::Timeout => "timed out", _ => "cancelled" }),
        });
        let message = match status {
            TurnStatus::Timeout => Some("The agent did not finish before the timeout.".into()),
            TurnStatus::Error => failure,
            _ => None,
        };
        Ok(TurnResult {
            turn_id: request.turn_id.clone(),
            code: Some(match status { TurnStatus::Done => 0, TurnStatus::Cancelled => 130, _ => 1 }),
            status, stop_reason: result["stopReason"].as_str().map(str::to_owned),
            record_id: Some(saved.record_id), message, stderr: String::new(), argv: Vec::new(),
        })
    }

    fn cancel(&self, _app: &AppHandle, chat: &Chat, turn: Option<&str>, _cooperative: bool) -> Result<(), String> {
        let turns: Vec<String> = match turn {
            Some(turn) => vec![turn.to_owned()],
            None => running_lock().iter()
                .filter(|(_, run)| run.project == chat.project && run.agent == chat.agent && run.session == chat.session)
                .map(|(id, _)| id.clone()).collect(),
        };
        // `send` watches for the stop and passes it on.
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

#[cfg(test)]
mod tests {
    use super::*;

    fn request(mode: &str, always_ask: &[&str]) -> PromptRequest {
        serde_json::from_value(json!({"turnId": "t", "project": env!("CARGO_MANIFEST_DIR"), "agent": "codex", "session": "s",
            "prompt": "p", "permissionMode": mode, "alwaysAsk": always_ask})).unwrap()
    }
    fn run(command: &str) -> Value {
        json!({"kind": "execute", "title": command, "rawInput": {"command": command}})
    }

    #[test]
    fn full_access_asks_only_about_listed_commands() {
        let full = request("full-access", &["doppler", "delete"]);
        for command in ["cargo test", "echo redoppler"] {
            assert!(matches!(decide(None, &full, &run(command), ""), access::Access::Allow), "{command}");
        }
        for command in ["doppler run", "cd x && doppler run", "C:\\bin\\doppler.exe run", "echo $(doppler secrets)"] {
            assert!(matches!(decide(None, &full, &run(command), ""), access::Access::Ask(_)), "{command}");
        }
        assert!(matches!(decide(None, &full, &json!({"kind": "delete", "title": "Delete a"}), ""), access::Access::Ask(_)));
    }

    // What bridge.mjs sends for a patch it cannot describe as one file.
    #[test]
    fn unclear_requests_are_refused_outside_full_access() {
        for mode in ["read-project-strict", "edit-project-ask", "policy"] {
            for call in [
                json!({"kind": "edit", "title": "Apply file changes", "rawInput": {"path": ["src/lib.rs", "../x"]}}),
                json!({"kind": "edit", "title": "Apply file changes", "rawInput": {"path": []}}),
                json!({"kind": "other", "title": "MCP approval: mail", "rawInput": {"name": "mail.send"}}),
                run("cargo test"), json!({}),
            ] {
                assert!(matches!(decide(None, &request(mode, &[]), &call, ""), access::Access::Deny(_)), "{mode}: {call}");
            }
        }
    }

    #[test]
    fn only_the_built_in_question_tool_runs_in_every_mode() {
        let tool = |kind: &str, name: &str| json!({"kind": kind, "title": "MCP approval", "rawInput": {"name": name}});
        for mode in ["read-project-strict", "edit-project-ask", "policy", "full-access"] {
            for name in ["ce-ade-questions.ask_question", "mcp__ce-ade-questions__ask_question"] {
                assert!(matches!(decide(None, &request(mode, &[]), &tool("other", name), ""), access::Access::Allow), "{mode}");
            }
        }
        for call in [tool("other", "mail.ask_question"), tool("edit", "ce-ade-questions.ask_question"), tool("other", "ce-ade-questions.other")] {
            assert!(matches!(decide(None, &request("read-project-strict", &[]), &call, ""), access::Access::Deny(_)), "{call}");
        }
    }

    #[test]
    fn the_log_names_the_runtime_and_never_the_prompt() {
        let mut request = request("edit-project-ask", &[]);
        request.prompt = "private words".into();
        request.model = Some("gpt-x".into());
        assert_eq!(turn_line(&request, true), format!("Paseo {VERSION} codex --model gpt-x --thinking default --access edit --resume"));
    }

    #[test]
    fn chats_of_every_provider_are_found_again() {
        for agent in AGENTS {
            assert!(owns_session(agent, &format!("paseo {agent}"), None), "{agent}");
            for other in AGENTS.iter().filter(|other| *other != agent) {
                assert!(!owns_session(agent, &format!("paseo {other}"), None), "{agent} {other}");
            }
        }
    }

    // Requests as bridge.mjs passed them on from the real CLIs.
    #[test]
    fn acp_requests_are_limited_to_the_project() {
        let inside = |path: &str| Path::new(env!("CARGO_MANIFEST_DIR")).join(path).display().to_string();
        let outside = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("package.json").display().to_string();
        let edit = |path: &str| json!({"kind": "edit", "title": "Create file", "rawInput": {"path": path, "content": "hi"}});
        let allows = |mode: &str, call: &Value| matches!(decide(None, &request(mode, &[]), call, ""), access::Access::Allow);
        assert!(allows("edit-project-ask", &edit(&inside("src/new.txt"))));
        assert!(!allows("read-project-strict", &edit(&inside("src/new.txt"))));
        assert!(allows("read-project-strict", &json!({"kind": "read", "title": "Read src/lib.rs", "rawInput": {"path": inside("src/lib.rs")}})));
        for mode in ["read-project-strict", "edit-project-ask", "policy"] {
            for call in [
                edit(&inside(".env")),
                json!({"kind": "delete", "title": "Delete", "rawInput": {"path": inside("src/lib.rs")}}),
                // OpenCode does not say where a search or a command runs.
                json!({"kind": "search", "title": "Search x", "rawInput": {"pattern": "x", "path": []}}),
                json!({"kind": "execute", "title": "rg x src", "rawInput": {"command": "rg x src", "note": "unknown folder"}}),
                json!({"kind": "other", "title": "external_directory", "rawInput": {"name": "external_directory", "scope": "C:/*"}}),
                // A field the bridge does not know may hold a second target.
                json!({"kind": "edit", "title": "Edit", "rawInput": {"path": inside("src/new.txt"), "alsoWrite": "../x"}}),
            ] {
                assert!(matches!(decide(None, &request(mode, &[]), &call, ""), access::Access::Deny(_)), "{mode}: {call}");
            }
        }
        for mode in ["read-project-strict", "edit-project-ask"] {
            assert!(!allows(mode, &edit(&outside)), "{mode}");
        }
    }

    // Requests as pi-gate.mjs and bridge.mjs passed them on from the real Pi.
    #[test]
    fn pi_requests_follow_the_access_mode() {
        let root = env!("CARGO_MANIFEST_DIR");
        let inside = |path: &str| Path::new(root).join(path).display().to_string();
        let allows = |mode: &str, call: &Value| matches!(decide(None, &request(mode, &[]), call, ""), access::Access::Allow);
        let edit = json!({"kind": "edit", "title": "Edit", "rawInput": {"path": inside("src/lib.rs"), "old_string": "a", "new_string": "b"}});
        let search = json!({"kind": "search", "title": "grep x", "rawInput": {"pattern": "x", "path": inside("src/agents")}});
        assert!(allows("edit-project-ask", &edit) && !allows("read-project-strict", &edit));
        assert!(allows("read-project-strict", &search));
        assert!(allows("read-project-strict", &json!({"kind": "execute", "title": "rg", "rawInput": {"command": "rg -n Paseo src/agents/paseo.rs", "cwd": root}})));
        for call in [
            json!({"kind": "execute", "title": "cargo test", "rawInput": {"command": "cargo test", "cwd": root}}),
            json!({"kind": "search", "title": "grep x", "rawInput": {"pattern": "x", "path": inside("src"), "follow": true}}),
            json!({"kind": "other", "title": "deploy", "rawInput": {"path": "src/lib.rs", "name": "deploy"}}),
            json!({"kind": "other", "title": "unknown", "rawInput": {"name": "unknown"}}),
        ] {
            for mode in ["read-project-strict", "edit-project-ask", "policy"] {
                assert!(!allows(mode, &call), "{mode}: {call}");
            }
        }
    }

    #[test]
    fn unknown_modes_read_only() {
        for mode in ["", "deny-all", "read-project-strict", "something-new"] {
            assert_eq!(access_name(mode), "read");
        }
    }

    // A stand-in bridge, so this covers the pipe and not Paseo.
    #[test]
    fn a_dead_bridge_fails_its_calls_and_takes_no_more() {
        let Ok(node) = crate::editor::resolve_program("node") else { return };
        let script = "let s='';process.stdin.on('data',d=>{s+=d;let i;while((i=s.indexOf('\\n'))>=0){const m=JSON.parse(s.slice(0,i));s=s.slice(i+1);\
            if(m.op==='die')process.exit(1);console.log(JSON.stringify({id:m.id,event:{n:1}}));if(m.op==='echo')console.log(JSON.stringify({id:m.id,result:m.op}))}})";
        let mut command = Command::new(node);
        command.args(["-e", script]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let host = Host::spawn(command).unwrap();
        let wait = Duration::from_secs(20);
        let done = host.call("a", json!({"op": "echo"})).unwrap();
        assert!(matches!(done.recv_timeout(wait), Ok(Reply::Event(event)) if event["n"] == 1));
        assert!(matches!(done.recv_timeout(wait), Ok(Reply::Done(Ok(value))) if value == "echo"));
        let open = host.call("b", json!({"op": "hang"})).unwrap();
        assert!(matches!(open.recv_timeout(wait), Ok(Reply::Event(_))));
        host.post(json!({"op": "die"}));
        assert!(matches!(open.recv_timeout(wait), Ok(Reply::Done(Err(error))) if error == GONE));
        assert!(host.call("c", json!({"op": "echo"})).is_err());
    }
}
