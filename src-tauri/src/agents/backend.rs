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

/// The runtime that owns a chat now.
pub(crate) fn of(chat: &Chat) -> &'static dyn AgentBackend {
    let _ = adopt_leftover(chat);
    &remote::Remote
}

/// The runtime for a chat about to be used.
pub(crate) fn pick(_app: &AppHandle, chat: &Chat) -> Result<&'static dyn AgentBackend, String> {
    if !host::supports(chat.agent) {
        return Err(format!("{} is not a configured agent.", chat.agent));
    }
    adopt_leftover(chat)?;
    Ok(&remote::Remote)
}

pub(crate) fn adopt_leftover(chat: &Chat) -> Result<(), String> {
    if remote::open_chat(chat.project, chat.agent, chat.session).is_some() {
        return Ok(());
    }
    let Some(saved) = sessions_with_closed(chat.project, chat.agent, true)?.into_iter().find(|saved| saved.name == chat.session) else {
        return Ok(());
    };
    if chats::Owner::of(&saved.record_id).is_some() {
        return Ok(());
    }
    let record = read_session_file(&session_file(chat.agent, &saved.record_id)?)?;
    chats::adopt(chat.project, chat.agent, chat.session, &record)?;
    Ok(())
}

/// Starts a fresh chat under a name. An earlier one with that name is closed.
pub(crate) fn new(_app: &AppHandle, chat: &Chat, _simple: bool) -> Result<AgentSession, String> {
    if !host::supports(chat.agent) {
        return Err(format!("{} is not a configured agent.", chat.agent));
    }
    remote::close_chat(chat.project, chat.agent, chat.session)?;
    if sessions(chat.project, chat.agent)?.iter().any(|saved| saved.name == chat.session) {
        close_session(chat.project, chat.agent, chat.session)?;
    }
    remote::create_chat(chat.project, chat.agent, chat.session)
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

/// Call before a turn does anything. Unless the turn shares its checkout, waits while another chat edits it.
pub(crate) fn enter(app: &AppHandle, request: &PromptRequest) -> Result<Active, String> {
    let tag = chat_ids::id(&request.project, &request.agent, &request.session)
        .map(|chat| Tagged::new(Tag { chat, agent: request.agent.clone(), turn: request.turn_id.clone() }));
    let waiting = || {
        let _ = crate::windows::emit_turn(app, &request.turn_id, "agent-event", AgentEvent {
            turn_id: &request.turn_id,
            message: json!({"method":"session/update","params":{"update":{
                "sessionUpdate":"agent_thought_chunk",
                "content":{"type":"text","text":checkout::WAITING}
            }}}),
        });
    };
    let lease = checkout::acquire(request, waiting, prompt_stop::stopped)?;
    Ok(Active { _lease: lease, tag })
}

/// The last step of Cheap and Swarm: the visible reply, from the runtime that has the chat.
pub(super) fn finish(app: &AppHandle, request: PromptRequest) -> Result<TurnResult, String> {
    remote::Remote.send(app, request, false)
}

/// For Cheap and Swarm, which register their own stop handling once they start.
pub(crate) fn guarded(
    app: &AppHandle,
    mut request: PromptRequest,
    run: impl FnOnce(PromptRequest) -> Result<TurnResult, String>,
) -> Result<TurnResult, String> {
    let chat = Chat { project: &request.project, agent: &request.agent, session: &request.session };
    let runtime = AgentRuntime::Daemon;
    pick(app, &chat)?;
    request.record_id = Some(remote::Remote.start(app, &chat, false)?.record_id);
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
