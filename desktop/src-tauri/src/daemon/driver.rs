//! What the daemon needs from a provider, and what it needs from ce-ade.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

/// One prepared turn. The window resolves files, rules and settings before it sends this.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Spec {
    pub turn: String,
    pub chat: String,
    pub provider: String,
    pub cwd: String,
    pub text: String,
    /// `{data, mimeType}` with base64 data.
    pub images: Vec<Value>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub fast: bool,
    /// MCP servers in ACP's format.
    pub servers: Vec<Value>,
    /// Folders outside `cwd` that the chat may edit.
    pub writable: Vec<String>,
    /// `none`, `read`, `edit`, `full` or `policy`. The provider's own sandbox follows it. With `none`, an
    /// agent that can work without its own tools gets only `servers`.
    pub access: String,
    /// Full access, except for what the user listed.
    pub ask_first: bool,
    /// Nobody can answer. A question or an approval is refused at once.
    pub unattended: bool,
    /// Never saved. The conversation ends with its process, and an unattended one after a single turn.
    pub temporary: bool,
    pub timeout_secs: u64,
    /// Where this chat's own tools reach the daemon. The daemon fills it in.
    pub tools: Tools,
    /// The settings that `Host::decide` reads. The daemon itself does not look inside.
    pub rules: Value,
    /// Custom ACP agent command. Empty for a built-in provider.
    pub launch: Vec<String>,
}

/// Lets ce-ade's MCP servers prove which chat they belong to. It opens nothing else.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tools {
    pub address: String,
    pub token: String,
}

/// One answer per question, in the provider's own wording. `None` marks a question left open.
pub type Answers = Vec<Option<String>>;

#[derive(Debug)]
pub enum Event {
    /// An ACP `session/update` body.
    Update(Value),
    /// The provider waits for `Driver::allow`. `call` is an ACP tool call.
    Permission { id: String, call: Value, preview: String },
    /// The provider waits for `Driver::answer`.
    Question { id: String, body: Value },
    /// The provider closed a request itself.
    Resolved(String),
    Done(Outcome),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Outcome {
    /// ACP's name, such as `end_turn` or `cancelled`.
    pub stop_reason: String,
    pub usage: Value,
    pub error: Option<String>,
}

/// One open conversation with a provider. A single thread owns it, so no call can overlap another.
/// Dropping it ends its processes.
pub trait Driver: Send {
    /// Starts a turn. An error means that the provider did not receive the prompt.
    fn start(&mut self, spec: &Spec) -> Result<(), String>;
    /// Waits for the next event. An error means that the conversation can no longer be used.
    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String>;
    fn allow(&mut self, id: &str, allow: bool) -> Result<(), String>;
    /// `None` when the user skipped.
    fn answer(&mut self, id: &str, answers: Option<Answers>) -> Result<(), String>;
    /// Asks the provider to end the turn. It still reports `Event::Done`.
    fn interrupt(&mut self) -> Result<(), String>;
    /// What `Host::open` needs to continue this conversation later.
    fn handle(&self) -> Option<Value>;
    /// The account's models as `[{id, name, fast, current, efforts}]`.
    fn models(&mut self) -> Result<Value, String> {
        Err("This agent does not list its models.".into())
    }
    /// False when `spec` needs a new process, for example because its access mode changed.
    fn fits(&self, spec: &Spec) -> bool;
    fn alive(&mut self) -> bool;
}

#[derive(Clone, Debug, PartialEq)]
pub enum Decision {
    Allow,
    /// Carries a notice for the chat when a protection rule blocked the call.
    Deny(Option<Value>),
    /// Carries what the user can choose to remember, and why the call is waiting.
    Ask { rule: Value, reason: String },
}

/// Saves one turn while it runs.
pub trait Record: Send {
    fn observe(&mut self, update: &Value);
    /// `handle` is `None` when the provider conversation did not change.
    fn finish(self: Box<Self>, handle: Option<Value>) -> Result<(), String>;
}

/// ce-ade's side of a turn. The daemon has no other way to reach the app's code.
pub trait Host: Send + Sync + 'static {
    /// Changes a turn before anything else sees it. The result must be the same for every turn.
    fn prepare(&self, _spec: &mut Spec) {}
    /// A chat-bound tool may stage a decision. Only the window executes it after a successful turn.
    fn coordinate(&self, _spec: &Spec, _pending: &mut Value, _body: Value) -> Result<(Value, Option<Value>), String> {
        Err("No coordinator for this turn".into())
    }
    /// Replace large tool payloads before both recording and publishing the update.
    fn prepare_update(&self, _spec: &Spec, _update: &mut Value) {}
    /// Opens a conversation, continuing `handle` when there is one.
    fn open(&self, spec: &Spec, handle: Option<&Value>) -> Result<Box<dyn Driver>, String>;
    /// Saves the user's message before the provider sees it. Returns the saved handle.
    fn record(&self, spec: &Spec) -> Result<(Box<dyn Record>, Option<Value>), String>;
    fn decide(&self, spec: &Spec, call: &Value, preview: &str) -> Decision;
    /// Saves an "always" or "never" choice, and applies it to the rest of this turn.
    fn remember(&self, spec: &mut Spec, rule: &Value, choice: &str) -> Result<(), String>;
    /// Waits until no other turn edits the same files. The result is held for the whole turn.
    fn reserve(&self, spec: &Spec, waiting: &dyn Fn(), stopped: &dyn Fn() -> bool) -> Result<Box<dyn std::any::Any>, String>;
    fn models(&self, provider: &str, launch: &[String]) -> Result<Value, String>;
    /// Provider IDs enabled in this daemon build.
    fn providers(&self) -> &'static [&'static str] {
        &[]
    }
    /// Called once at startup, for turns that a crash left open.
    fn recover(&self) {}
    /// Called once the daemon accepts connections.
    fn serving(&self) {}
    /// Wire version supported by this daemon's Connect service.
    fn connect_protocol(&self) -> u32 {
        0
    }
    /// Requests from this computer's own window about other computers.
    fn connect(&self, _request: Value) -> Result<Value, String> {
        Err("This daemon cannot connect to other computers.".into())
    }
}
