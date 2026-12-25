//! One interface for every agent runtime. Commands from the chat screen go through here.
//!
//! A turn streams through `windows::emit_turn`, which marks each payload with the chat,
//! agent and turn it belongs to. A backend sends each approval to `access::decide`. When that
//! asks the user, it stores a `PendingPermission`, which `respond_permission` answers.
use super::*;

pub(crate) struct Chat<'a> {
    pub project: &'a str,
    pub agent: &'a str,
    pub session: &'a str,
}

pub(crate) trait AgentBackend: Sync {
    fn runtime(&self) -> AgentRuntime;

    /// Opens the chat's session, creating it when it does not exist.
    fn start(&self, app: &AppHandle, chat: &Chat, simple: bool) -> Result<AgentSession, String>;
    /// False when a saved record belongs to another backend. True without a record.
    fn owns(&self, record_id: Option<&str>) -> bool;
    /// Runs one turn. Returns when it ends.
    fn send(&self, app: &AppHandle, request: PromptRequest, profile: bool) -> Result<TurnResult, String>;
    fn cancel(&self, app: &AppHandle, chat: &Chat, turn: Option<&str>, cooperative: bool) -> Result<(), String>;
    /// Applies from the next turn.
    fn set_model(&self, app: &AppHandle, chat: &Chat, model: &str) -> Result<Value, String>;
}

struct Acpx;

impl AgentBackend for Acpx {
    fn runtime(&self) -> AgentRuntime {
        AgentRuntime::Acpx
    }

    fn owns(&self, record_id: Option<&str>) -> bool {
        record_id.is_none_or(|id| chats::Owner::of(id).is_none())
    }

    fn start(&self, app: &AppHandle, chat: &Chat, simple: bool) -> Result<AgentSession, String> {
        if simple {
            return simple_session(chat.project, chat.agent, chat.session, false);
        }
        ensure_session(app, chat.project, chat.agent, chat.session)
    }

    fn send(&self, app: &AppHandle, request: PromptRequest, profile: bool) -> Result<TurnResult, String> {
        profile_prompt(app, request, profile)
    }

    fn cancel(&self, app: &AppHandle, chat: &Chat, turn: Option<&str>, cooperative: bool) -> Result<(), String> {
        cancel(app, chat.project, chat.agent, chat.session, turn, cooperative)
    }

    fn set_model(&self, app: &AppHandle, chat: &Chat, model: &str) -> Result<Value, String> {
        set_model(app, chat.project, chat.agent, chat.session, model)
    }
}

/// The runtime that owns a chat now. A saved chat stays on the one it started with.
pub(crate) fn of(chat: &Chat) -> &'static dyn AgentBackend {
    if remote::open_chat(chat.project, chat.agent, chat.session).is_some() {
        return &remote::Remote;
    }
    if paseo::open_chat(chat.project, chat.agent, chat.session).is_some() { &paseo::Paseo } else { &Acpx }
}

/// The runtime for a chat about to be used. An empty chat follows the runtime chosen in Settings.
pub(crate) fn pick(app: &AppHandle, chat: &Chat) -> Result<&'static dyn AgentBackend, String> {
    if remote::open_chat(chat.project, chat.agent, chat.session).is_some() {
        return Ok(&remote::Remote);
    }
    let open = paseo::open_chat(chat.project, chat.agent, chat.session);
    if host::supports(chat.agent) {
        let saved = match &open {
            Some(open) => Some(open.record_id.clone()),
            None => sessions(chat.project, chat.agent)?.into_iter().find(|saved| saved.name == chat.session).map(|saved| saved.record_id),
        };
        // A chat with messages stays where they are.
        if saved.map_or(Ok(true), |id| discard_if_empty(chat, &id))? {
            return Ok(&remote::Remote);
        }
        return Ok(if open.is_some() { &paseo::Paseo } else { &Acpx });
    }
    let wanted = paseo::supports(chat.agent) && paseo::selected(app);
    if open.is_some() == wanted {
        return Ok(if wanted { &paseo::Paseo } else { &Acpx });
    }
    if let Some(open) = open {
        // acpx is selected. Only a chat with no messages can still move to it.
        return Ok(if discard_if_empty(chat, &open.record_id)? { &Acpx } else { &paseo::Paseo });
    }
    let Some(saved) = sessions(chat.project, chat.agent)?.into_iter().find(|saved| saved.name == chat.session) else {
        return Ok(&paseo::Paseo);
    };
    Ok(if discard_if_empty(chat, &saved.record_id)? { &paseo::Paseo } else { &Acpx })
}

fn discard_if_empty(chat: &Chat, record_id: &str) -> Result<bool, String> {
    let path = session_file(chat.agent, record_id)?;
    let record = read_session_file(&path)?;
    // An empty chat can already own a checkout. Switching runtimes would lose it.
    if record["cwd"].as_str().is_some_and(|cwd| !cwd.is_empty() && !same_dir(cwd, chat.project))
        || !record["messages"].as_array().is_some_and(Vec::is_empty) {
        return Ok(false);
    }
    remove_session_files(&path)?;
    Ok(true)
}

/// Starts a fresh chat under a name. An earlier one with that name is closed.
pub(crate) fn new(app: &AppHandle, chat: &Chat, simple: bool) -> Result<AgentSession, String> {
    remote::close_chat(chat.project, chat.agent, chat.session)?;
    if host::supports(chat.agent) {
        if !paseo::close_chat(chat.project, chat.agent, chat.session)?
            && sessions(chat.project, chat.agent)?.iter().any(|saved| saved.name == chat.session)
        {
            close_session(chat.project, chat.agent, chat.session)?;
        }
        return remote::create_chat(chat.project, chat.agent, chat.session);
    }
    if paseo::supports(chat.agent) && paseo::selected(app) {
        if sessions(chat.project, chat.agent)?.iter().any(|saved| saved.name == chat.session) {
            close_session(chat.project, chat.agent, chat.session)?;
        }
        return paseo::create_chat(app, chat.project, chat.agent, chat.session);
    }
    paseo::close_chat(chat.project, chat.agent, chat.session)?;
    if simple {
        return simple_session(chat.project, chat.agent, chat.session, true);
    }
    new_session(app, chat.project, chat.agent, chat.session)
}

#[derive(Clone, Debug)]
pub(crate) struct Tag {
    chat: String,
    agent: String,
    turn: String,
}

impl Tag {
    pub(crate) fn stamp(&self, payload: &mut Value) {
        let Some(fields) = payload.as_object_mut() else { return };
        fields.insert("chatId".into(), json!(self.chat));
        fields.insert("agent".into(), json!(self.agent));
        fields.insert("turnId".into(), json!(self.turn));
    }
}

static TAGS: Mutex<Option<HashMap<String, Tag>>> = Mutex::new(None);

pub(crate) fn tag(turn: &str) -> Option<Tag> {
    TAGS.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.get(turn).cloned()
}

struct Tagged(String);

impl Tagged {
    fn new(tag: Tag) -> Self {
        let turn = tag.turn.clone();
        TAGS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().insert(turn.clone(), tag);
        Self(turn)
    }
}

impl Drop for Tagged {
    fn drop(&mut self) {
        if let Some(tags) = TAGS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            tags.remove(&self.0);
        }
    }
}

/// Keeps a turn's identity and its checkout until the turn ends.
pub(crate) struct Active {
    _lease: checkout::Lease,
    tag: Result<Tagged, String>,
}

impl Active {
    // Chat identity is acquired before dispatch. Wait for the owning runtime to be known.
    pub(crate) fn report_tag_error(&self, turn: &str, runtime: AgentRuntime) {
        if let Err(error) = &self.tag {
            emit_log(runtime, turn, "ce-ade", error.clone());
        }
    }
}

/// Call before a turn does anything. Waits while another chat edits the same checkout.
pub(crate) fn enter(app: &AppHandle, request: &PromptRequest) -> Result<Active, String> {
    let tag = chat_ids::id(&request.project, &request.agent, &request.session)
        .map(|chat| Tagged::new(Tag { chat, agent: request.agent.clone(), turn: request.turn_id.clone() }));
    let waiting = || {
        let _ = crate::windows::emit_turn(app, &request.turn_id, "agent-event", AgentEvent {
            turn_id: &request.turn_id,
            message: json!({"method":"session/update","params":{"update":{
                "sessionUpdate":"agent_thought_chunk",
                "content":{"type":"text","text":"Waiting for another chat to finish editing this project.\n"}
            }}}),
        });
    };
    let lease = checkout::acquire(request, waiting, prompt_stop::stopped)?;
    Ok(Active { _lease: lease, tag })
}

/// The last step of Cheap and Swarm: the visible reply, from the runtime that has the chat.
pub(super) fn finish(app: &AppHandle, request: PromptRequest) -> Result<TurnResult, String> {
    if remote::open_chat(&request.project, &request.agent, &request.session).is_some() {
        return remote::Remote.send(app, request, false);
    }
    prompt(app, request)
}

/// For Cheap and Swarm, which register their own stop handling once they start.
pub(crate) fn guarded(
    app: &AppHandle,
    mut request: PromptRequest,
    run: impl FnOnce(PromptRequest) -> Result<TurnResult, String>,
) -> Result<TurnResult, String> {
    let chat = Chat { project: &request.project, agent: &request.agent, session: &request.session };
    let mut runtime = AgentRuntime::Acpx;
    if host::supports(chat.agent) && pick(app, &chat)?.runtime() == AgentRuntime::Daemon {
        runtime = AgentRuntime::Daemon;
        request.record_id = Some(remote::Remote.start(app, &chat, false)?.record_id);
    } else if let Some(open) = paseo::open_chat(chat.project, chat.agent, chat.session) {
        // Without the agent service, both modes drive acpx sessions themselves.
        if !discard_if_empty(&chat, &open.record_id)? {
            return Err("Cheap and Swarm cannot continue this chat. Start them in a new one.".into());
        }
        request.record_id = None;
    }
    let mut _active = None;
    let waited = prompt_stop::Guard::register(&request)?.run(|| {
        let active = enter(app, &request)?;
        active.report_tag_error(&request.turn_id, runtime);
        _active = Some(active);
        Ok(TurnResult {
            turn_id: request.turn_id.clone(), status: TurnStatus::Done, code: None, stop_reason: None,
            record_id: request.record_id.clone(), message: None, stderr: String::new(), argv: Vec::new(),
        })
    })?;
    if waited.status == TurnStatus::Cancelled {
        return Ok(waited);
    }
    run(request)
}

#[test]
fn events_carry_their_own_turn_until_it_ends() {
    let tagged = |turn: &str, chat: &str, agent: &str| Tagged::new(Tag { chat: chat.into(), agent: agent.into(), turn: turn.into() });
    let first = tagged("tag-a", "chat-1", "codex");
    let second = tagged("tag-b", "chat-2", "claude");
    let mut event = json!({"turnId": "tag-a", "message": {"method": "session/update"}});
    tag("tag-a").unwrap().stamp(&mut event);
    assert_eq!(event, json!({"turnId": "tag-a", "chatId": "chat-1", "agent": "codex", "message": {"method": "session/update"}}));
    drop(first);
    assert!(tag("tag-a").is_none());
    assert_eq!(tag("tag-b").unwrap().chat, "chat-2");
    drop(second);
}
