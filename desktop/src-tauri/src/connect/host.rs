//! The Agent's side. It decides who may connect, and answers each request with the access that
//! the device has at that moment.
use super::relay::{self, End, Sender};
use super::wire::{self, Channel};
use super::{Access, DEVICES, Device, INVITE, Invite, Project, Push, Role, Service, State, Status, device_id, label};
use crate::agents::sharing::{Hosting, controller_message};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak, mpsc};
use std::time::{Duration, Instant, SystemTime};
use uuid::Uuid;

/// How often a stale registration may answer first, for example after the computer slept.
const DUPLICATES: u32 = 7;
const HISTORY: usize = 256;
const QUEUED: usize = 20;
const QUEUES: usize = 64;
const SLOW: usize = 3;
/// A device completes the automatic part of the handshake within this time.
const HANDSHAKE: Duration = Duration::from_secs(30);
/// Encrypted and encoded, this still fits into one frame.
const ANSWER: usize = 1_200_000;
const RECEIPTS: Duration = Duration::from_secs(14 * 24 * 60 * 60);
/// These change something, so each one carries an ID and never runs twice.
const MUTATIONS: &[&str] = &["create", "send", "cancel", "archive", "permission", "question", "save", "newFile", "moveFile", "removeFile",
    "newFolder", "movePath", "removePath", "place", "launch", "control", "integrate"];
const TRACKED: &[&str] = &["save", "newFile", "moveFile", "removeFile", "newFolder", "movePath", "removePath", "place", "launch", "control", "integrate"];

/// One connected device. It can do nothing until `active`.
pub struct Peer {
    channel: Channel,
    sender: Sender,
    code: String,
    reveal: String,
    name: String,
    device: Option<String>,
    finished: bool,
    active: bool,
    transfers: Transfers,
    scope_revision: u64,
    opened: Instant,
}

impl Peer {
    pub fn is(&self, device: &str) -> bool {
        self.active && self.device.as_deref() == Some(device)
    }

    /// Invalidate partial downloads and slow replies authorized before a downgrade.
    pub fn restrict(&mut self) {
        self.transfers = Transfers::default();
        self.scope_revision += 1;
    }

    pub fn request(&self) -> Value {
        json!({"name": self.name, "match": wire::match_code(&self.channel, &self.reveal, true)})
    }

    fn send(&mut self, kind: &str, data: &Value) -> Result<(), String> {
        let frame = self.channel.seal(kind, data)?;
        self.sender.send(&frame)
    }
}

/// A slow phone asks for a large answer piece by piece, so an approval never waits behind it.
#[derive(Default)]
struct Transfers(HashMap<u64, Transfer>);

struct Transfer {
    token: String,
    parts: VecDeque<String>,
    offset: usize,
    expires: Instant,
}

const PART: usize = 32 * 1024;
const WHOLE: usize = 1024 * 1024;

/// Cuts text where JavaScript would: into pieces of exactly `PART` UTF-16 units.
fn parts(text: &str) -> VecDeque<String> {
    let mut parts = VecDeque::from([String::new()]);
    let mut size = 0;
    let mut add = |c: char| {
        if size == PART {
            parts.push_back(String::new());
            size = 0;
        }
        parts.back_mut().expect("there is always a part").push(c);
        size += c.len_utf16();
        size
    };
    let mut size = 0;
    for c in text.chars() {
        if size < PART && size + c.len_utf16() > PART {
            // Half of a pair cannot be sent. Inside JSON, its escape means the same.
            for unit in c.encode_utf16(&mut [0; 2]) {
                size = format!("\\u{unit:04x}").chars().map(&mut add).last().unwrap_or(size);
            }
        } else {
            size = add(c);
        }
    }
    parts
}

impl Transfers {
    fn start(&mut self, id: u64, result: Value) -> Result<Value, String> {
        let text = result.to_string();
        if text.len() <= PART {
            return Ok(json!({"id": id, "result": result}));
        }
        self.0.retain(|_, transfer| transfer.expires > Instant::now());
        let parts = parts(&text);
        if parts.len() > WHOLE / PART {
            return Err("Response too large. Narrow the request.".into());
        }
        if self.0.len() >= 4 || self.0.contains_key(&id) {
            return Err("Host busy. Retry the file request.".into());
        }
        let token = Uuid::new_v4().to_string();
        self.0.insert(id, Transfer { token: token.clone(), parts, offset: 0, expires: Instant::now() + Duration::from_secs(25) });
        self.take(id, &token, 0)
    }

    fn take(&mut self, id: u64, token: &str, offset: u64) -> Result<Value, String> {
        let transfer = self.0.get_mut(&id)
            .filter(|transfer| transfer.token == token && transfer.offset as u64 == offset && transfer.expires > Instant::now())
            .ok_or("Transfer expired. Refresh the workspace.")?;
        let text = transfer.parts.pop_front().unwrap_or_default();
        transfer.offset += PART;
        let more = !transfer.parts.is_empty();
        if !more {
            self.0.remove(&id);
        }
        Ok(json!({"id": id, "part": {"token": token, "offset": offset, "text": text, "more": more}}))
    }
}

pub fn deny(state: &mut State, sid: &str) {
    if state.pending.as_deref() == Some(sid) {
        state.pending = None;
    }
    if let Some(peer) = state.peers.remove(sid) {
        relay::close_peer(&peer.sender, "deny", sid);
    }
}

/// Leaves the relay. Devices see that this computer went offline and keep their pairing.
pub fn disconnect(state: &mut State) {
    state.generation += 1;
    state.sid.clear();
    for (sid, peer) in std::mem::take(&mut state.peers) {
        relay::close_peer(&peer.sender, "pause", &sid);
    }
    state.pending = None;
    state.invite = None;
    if let Some(sender) = state.sender.take() {
        sender.close();
        // The socket closes after its last frames. Dropping the hub at once would lose them.
        if let Some(hub) = state.hub.take() {
            super::runtime().spawn(async move {
                tokio::time::sleep(Duration::from_millis(500)).await;
                drop(hub);
            });
        }
    }
    state.hub = None;
}

pub fn cancel_invite(state: &mut State) {
    if state.invite.take().is_some() && let Some(sender) = &state.sender {
        let _ = sender.send(&json!({"type": "cancel"}));
    }
    if let Some(sid) = state.pending.take() {
        deny(state, &sid);
    }
}

fn offer(state: &mut State) {
    let Some(invite) = state.invite.as_mut() else { return };
    let digits = u64::from_le_bytes(wire::random::<8>()) % 900_000_000 + 100_000_000;
    invite.code = digits.to_string();
    invite.token = Uuid::new_v4().to_string();
    invite.offered = false;
    let frame = json!({"type": "invite", "code": invite.code, "token": invite.token});
    if let Some(sender) = &state.sender {
        let _ = sender.send(&frame);
    }
}

/// A new invitation replaces the one before it. Each works once and for five minutes.
pub fn invite(service: &Service, access: Access) -> Result<(), String> {
    let mut state = service.state();
    if !state.config.hosting {
        return Err("Turn on remote access for this computer first.".into());
    }
    if state.status != Status::Online {
        return Err("Wait until this computer is connected to the relay.".into());
    }
    cancel_invite(&mut state);
    state.invite = Some(Invite {
        code: String::new(), token: String::new(), secret: wire::secret(), access, offered: false, expires: Instant::now() + INVITE,
    });
    offer(&mut state);
    service.touch(&mut state);
    Ok(())
}

fn add_device(service: &Service, state: &mut State, sid: &str) -> Result<(), String> {
    let access = state.invite.as_ref().filter(|invite| invite.expires > Instant::now())
        .ok_or("That invitation expired. Show a new code.")?.access;
    let peer = state.peers.get(sid).ok_or("That device disconnected.")?;
    let id = device_id(Role::Controller, &peer.channel.key);
    let mut next = state.config.clone();
    next.devices.retain(|device| device.id != id);
    if next.devices.iter().filter(|device| device.role == Role::Controller).count() >= DEVICES {
        return Err("Remove a device before pairing another one.".into());
    }
    next.devices.push(Device {
        id: id.clone(), name: peer.name.clone(), role: Role::Controller, key: peer.channel.key.clone(), access,
        controller_pin: peer.channel.controller_pin.clone(), push: None, owner: None, relay: None,
    });
    service.save(state, next)?;
    cancel_invite(state);
    admit(service, state, sid, id)
}

fn admit(service: &Service, state: &mut State, sid: &str, device: String) -> Result<(), String> {
    let name = state.config.name.clone();
    let peer = state.peers.get_mut(sid).ok_or("That device disconnected.")?;
    peer.send("allow", &json!({"computer": 1, "name": name}))?;
    peer.device = Some(device);
    peer.active = true;
    service.touch(state);
    Ok(())
}

/// Someone compared the codes on both screens and confirmed them here.
pub fn approve(service: &Service, shown: &str) -> Result<(), String> {
    let mut state = service.state();
    let sid = state.pending.clone().filter(|sid| state.peers.get(sid).is_some_and(|peer| peer.request()["match"] == shown))
        .ok_or("That request ended. Show a new code and try again.")?;
    state.pending = None;
    let added = add_device(service, &mut state, &sid);
    if added.is_err() {
        deny(&mut state, &sid);
        service.touch(&mut state);
    }
    added
}

/// Lets open clients see new projects and permissions.
pub fn refresh(service: &Service) {
    let event = json!({"changes": [{"changed": "", "list": true, "history": true, "files": true, "reset": true}]});
    broadcast(service, &event);
}

fn broadcast(service: &Service, event: &Value) {
    let mut state = service.state();
    let mut lost = Vec::new();
    for (sid, peer) in state.peers.iter_mut().filter(|(_, peer)| peer.active) {
        if peer.send("update", &json!({"kind": "computer", "version": 1, "value": event})).is_err() {
            lost.push(sid.clone());
        }
    }
    lost.iter().for_each(|sid| deny(&mut state, sid));
}

/// The registered connection. One that was replaced can still report its end, which nobody wants to
/// hear anymore.
pub struct Hub {
    service: Arc<Service>,
    generation: u64,
}

impl Hub {
    pub fn new(service: &Arc<Service>, state: &State) -> Self {
        Self { service: service.clone(), generation: state.generation }
    }

    fn join(&self, state: &mut State, sender: &Sender, frame: &Value) -> Option<()> {
        let (sid, key) = (frame["sid"].as_str()?, frame["key"].as_str()?);
        if state.sender.is_none() || !wire::valid_sid(sid) || state.peers.contains_key(sid) { return None; }
        let code = frame["code"].as_str().unwrap_or_default();
        // Anyone can join while an invitation is open. Free the slots of peers that never finished the handshake.
        let stale: Vec<String> = state.peers.iter()
            .filter(|(_, peer)| !peer.finished && peer.opened.elapsed() > HANDSHAKE)
            .map(|(sid, _)| sid.clone()).collect();
        for stale in stale {
            deny(state, &stale);
        }
        let invited = state.invite.as_ref().is_some_and(|invite| invite.expires > Instant::now()
            && (code.is_empty() || invite.code == code));
        let known = state.config.devices.iter().any(|device| device.role == Role::Controller && device.key == key);
        if state.peers.len() >= DEVICES || !(invited || (code.is_empty() && known)) {
            relay::close_peer(sender, "deny", sid);
            return None;
        }
        let Some(channel) = Channel::new(&self.service.identity, &state.sid, sid, key) else {
            relay::close_peer(sender, "deny", sid);
            return None;
        };
        let mut peer = Peer {
            channel, sender: sender.clone(), code: code.to_owned(), reveal: wire::secret(), name: String::new(), device: None,
            finished: false, active: false, transfers: Transfers::default(), scope_revision: 0, opened: Instant::now(),
        };
        let commit = wire::digest(&peer.reveal);
        let Some(proof) = peer.channel.offer(&self.service.identity, &commit) else {
            relay::close_peer(sender, "deny", sid);
            return None;
        };
        let sent = peer.send("proof", &proof);
        state.peers.insert(sid.to_owned(), peer);
        sent.ok()
    }

    fn finish(&self, state: &mut State, sid: &str, data: &Value) -> Result<(), String> {
        const REFUSED: &str = "refused";
        let config = state.config.clone();
        let peer = state.peers.get_mut(sid).ok_or(REFUSED)?;
        if peer.finished || !peer.channel.established() || peer.channel.controller_pin.is_none()
            || data["computer"] != 1 || data["code"].as_str().unwrap_or_default() != peer.code {
            return Err(REFUSED.into());
        }
        peer.finished = true;
        peer.name = Some(label(data["name"].as_str().unwrap_or_default())).filter(|name| !name.is_empty()).unwrap_or_else(|| "Device".into());
        if !peer.code.is_empty() {
            // The code passed through the relay, so a person has to compare both screens.
            if state.pending.is_some() || !state.invite.as_ref().is_some_and(|invite|
                invite.expires > Instant::now() && invite.code == peer.code) {
                return Err(REFUSED.into());
            }
            let reveal = json!({"reveal": peer.reveal});
            peer.send("proof", &reveal)?;
            state.pending = Some(sid.to_owned());
            self.service.touch(state);
            return Ok(());
        }
        if let Some(token) = data["token"].as_str() {
            // The scanned link holds a secret that the relay never saw. It proves both sides at once.
            return match &state.invite {
                Some(invite) if invite.expires > Instant::now() && wire::digest(&invite.secret) == wire::digest(token) =>
                    add_device(&self.service, state, sid),
                _ => Err(REFUSED.into()),
            };
        }
        let device = config.devices.iter().find(|device| device.role == Role::Controller
            && device.key == peer.channel.key && device.controller_pin == peer.channel.controller_pin).ok_or(REFUSED)?;
        admit(&self.service, state, sid, device.id.clone())
    }
}

impl relay::Session for Hub {
    fn frame(&self, sender: &Sender, frame: Value) {
        let service = &self.service;
        let mut state = service.state();
        if state.generation != self.generation {
            return;
        }
        match frame["type"].as_str().unwrap_or_default() {
            "challenge" if state.sid.is_empty() => {
                let Some(sid) = frame["sid"].as_str().filter(|sid| wire::valid_sid(sid)) else { return sender.close() };
                state.sid = sid.to_owned();
                match service.identity.register(&state.sid) {
                    Ok(frame) => { let _ = sender.send(&frame); }
                    Err(error) => {
                        state.status = Status::Failed(error);
                        service.touch(&mut state);
                        sender.close();
                    }
                }
            }
            "registered" if !state.sid.is_empty() && state.sender.is_none() => {
                state.status = Status::Online;
                state.sender = Some(sender.clone());
                service.touch(&mut state);
            }
            "offered" => {
                if let Some(invite) = state.invite.as_mut().filter(|invite| frame["token"] == invite.token) {
                    invite.offered = true;
                    service.touch(&mut state);
                }
            }
            "collision" if state.pending.is_none() && state.invite.as_ref().is_some_and(|i| !i.offered) => offer(&mut state),
            "join" => drop(self.join(&mut state, sender, &frame)),
            "leave" => {
                let sid = frame["sid"].as_str().unwrap_or_default();
                if state.pending.as_deref() == Some(sid) {
                    state.pending = None;
                }
                state.peers.remove(sid);
                service.touch(&mut state);
            }
            kind @ ("hello" | "finish" | "command") => {
                let Some(sid) = frame["from"].as_str().map(str::to_owned) else { return };
                let Some(peer) = state.peers.get_mut(&sid) else { return };
                let started = peer.channel.started();
                let Some((nonce, mut data)) = peer.channel.open(&frame) else { return deny(&mut state, &sid) };
                if kind == "hello" && !started {
                    if peer.channel.accept(nonce, &data).is_none() {
                        deny(&mut state, &sid);
                    }
                } else if kind == "finish" && started {
                    if self.finish(&mut state, &sid, &data).is_err() {
                        deny(&mut state, &sid);
                    }
                } else if kind == "command" && peer.active && data["kind"] == "computer" && data["version"] == 1 {
                    let device = peer.device.clone().unwrap_or_default();
                    let host = state.host.clone();
                    drop(state);
                    if let Some(host) = host {
                        host.receive(sid, device, data["value"].take());
                    }
                } else {
                    deny(&mut state, &sid);
                }
            }
            _ => {}
        }
    }

    fn ended(&self, end: End, attempt: u32) -> bool {
        let mut state = self.service.state();
        if state.generation != self.generation {
            return false;
        }
        state.sid.clear();
        state.sender = None;
        state.peers.clear();
        state.pending = None;
        state.invite = None;
        let retry = match end {
            _ if matches!(state.status, Status::Failed(_)) => false,
            End::Unregistered => {
                state.status = Status::Unregistered;
                false
            }
            End::Duplicate if attempt > DUPLICATES => {
                state.status = Status::Failed("Another ce-ade with this computer's identity is already connected.".into());
                false
            }
            End::Refused if attempt > DUPLICATES => {
                state.status = Status::Failed("The relay refused the connection. Check its address and try again.".into());
                false
            }
            _ => {
                state.status = Status::Offline;
                true
            }
        };
        self.service.touch(&mut state);
        retry
    }
}

enum Job {
    Packet { sid: String, device: String, packet: Value },
    Finished { chat: String, workspace: Value, cancelled: bool },
}

struct Queued {
    request: Value,
    device: String,
    workspace: Value,
    failed: bool,
}

struct Events {
    instance: String,
    sequence: u64,
    history: VecDeque<Value>,
    pending: Vec<Value>,
    armed: bool,
}

/// The shared projects and everything that happens in them.
pub struct Host {
    service: Arc<Service>,
    sharing: Hosting,
    lane: mpsc::Sender<Job>,
    slow: AtomicUsize,
    events: Mutex<Events>,
}

impl Host {
    pub fn open(service: &Arc<Service>) -> Result<Arc<Self>, String> {
        let known: Arc<Mutex<Weak<Self>>> = Arc::default();
        let target = known.clone();
        let sharing = Hosting::new(&service.agents, &service.home, move |event| {
            let host = target.lock().unwrap_or_else(|error| error.into_inner()).upgrade();
            if let Some(host) = host {
                host.changed(event);
            }
        });
        let (lane, jobs) = mpsc::channel();
        let host = Arc::new(Self {
            service: service.clone(), sharing, lane, slow: AtomicUsize::new(0),
            events: Mutex::new(Events { instance: Uuid::new_v4().to_string(), sequence: 0, history: VecDeque::new(), pending: Vec::new(), armed: false }),
        });
        *known.lock().unwrap_or_else(|error| error.into_inner()) = Arc::downgrade(&host);
        let working = Arc::downgrade(&host);
        std::thread::Builder::new().name("connect-host".into()).spawn(move || {
            // One request at a time, so a chat's messages, queue and approvals stay in order.
            let mut queues = Queues::default();
            for job in jobs {
                let Some(host) = working.upgrade() else { return };
                match job {
                    Job::Packet { sid, device, packet } => host.answer(Some(&mut queues), &sid, &device, packet),
                    Job::Finished { chat, workspace, cancelled } => host.advance(&mut queues, &chat, &workspace, cancelled),
                }
            }
        }).map_err(|error| error.to_string())?;
        Ok(host)
    }

    pub fn share(&self, projects: &[Project]) -> Result<(), String> {
        self.sharing.share(&projects.iter().map(|project| (project.id, project.path.clone())).collect::<Vec<_>>())
    }

    /// Following the agents again after the daemon hung up also keeps the daemon running.
    pub fn check(&self) {
        let _ = self.sharing.connect();
    }

    fn receive(self: Arc<Self>, sid: String, device: String, packet: Value) {
        if packet["id"].as_u64().is_none() {
            return;
        }
        // Reading a large folder or a diff must not hold up an approval.
        if matches!(packet["request"]["op"].as_str(), Some("models" | "pickerQuota" | "search" | "fileIndex" | "worktrees" | "changes" | "diff" | "review" | "inspect")) {
            if self.slow.fetch_add(1, Ordering::SeqCst) >= SLOW {
                self.slow.fetch_sub(1, Ordering::SeqCst);
                return self.reply(&sid, &device, &packet, None, Err("The host is busy. Try again.".into()));
            }
            std::thread::spawn(move || {
                self.answer(None, &sid, &device, packet);
                self.slow.fetch_sub(1, Ordering::SeqCst);
            });
            return;
        }
        let _ = self.lane.send(Job::Packet { sid, device, packet });
    }

    fn reply(&self, sid: &str, device: &str, packet: &Value, revision: Option<u64>, result: Result<Value, String>) {
        let id = packet["id"].as_u64().unwrap_or_default();
        let request = &packet["request"];
        let mut state = self.service.state();
        // Access can end while the request runs. Its answer then goes nowhere.
        let Some(peer) = state.peers.get_mut(sid).filter(|peer| peer.is(device)) else { return };
        let value = match result {
            Ok(_) if revision != Some(peer.scope_revision) => Err("Access changed. Refresh and try again.".into()),
            Ok(_) if request["op"] == "nextPart" =>
                peer.transfers.take(id, request["token"].as_str().unwrap_or_default(), request["offset"].as_u64().unwrap_or_default()),
            Ok(result) if packet["parts"] == 1 && request["op"] != "mutation" => peer.transfers.start(id, result),
            Ok(result) => Ok(json!({"id": id, "result": result})),
            Err(error) => Err(error),
        };
        let value = match value {
            Ok(value) if value.to_string().len() > ANSWER => json!({"id": id, "error": "This response is too large. Narrow the request."}),
            Ok(value) => value,
            Err(error) => json!({"id": id, "error": error.chars().take(600).collect::<String>()}),
        };
        if peer.send("update", &json!({"kind": "computer", "version": 1, "value": value})).is_err() {
            deny(&mut state, sid);
        }
    }

    fn answer(self: &Arc<Self>, queues: Option<&mut Queues>, sid: &str, device: &str, packet: Value) {
        let revision = self.service.state().peers.get(sid).filter(|peer| peer.is(device)).map(|peer| peer.scope_revision);
        if revision.is_none() { return; }
        let result = self.respond(queues, device, &packet["request"]);
        self.reply(sid, device, &packet, revision, result);
    }

    fn device(&self, id: &str) -> Result<Device, String> {
        self.service.state().config.devices.iter().find(|device| device.id == id).cloned().ok_or_else(|| "Device access revoked.".into())
    }

    fn respond(self: &Arc<Self>, queues: Option<&mut Queues>, id: &str, envelope: &Value) -> Result<Value, String> {
        let op = envelope["op"].as_str().unwrap_or_default();
        let device = self.device(id)?;
        match op {
            "nextPart" => Ok(Value::Null),
            "notifications" => self.subscribe(&device, &envelope["subscription"]),
            "receipt" => Ok(json!({"status": Receipt::new(&self.service.home, id, &envelope["operation"])?.status()})),
            "resume" => Ok(self.resume(envelope)),
            "mutation" => {
                let request = &envelope["request"];
                if envelope["version"] != 1 || !request["op"].as_str().is_some_and(|op| MUTATIONS.contains(&op)) {
                    return Err("Invalid workspace mutation.".into());
                }
                // A previous Desktop grant may have cached a successful workspace mutation.
                if device.access == Access::Phone && request["op"].as_str().is_some_and(|op| TRACKED.contains(&op)) {
                    return Err("This device's access does not include workspace changes.".into());
                }
                Receipt::new(&self.service.home, id, &envelope["operation"])?.run(request, || self.execute(queues, &device, request))
            }
            _ if TRACKED.contains(&op) => Err("Operation ID required.".into()),
            _ => {
                let mut result = self.execute(queues, &device, envelope)?;
                if op == "list" {
                    let events = self.events.lock().unwrap_or_else(|error| error.into_inner());
                    result["protocol"] = json!(1);
                    result["daemonVersion"] = json!(env!("CARGO_PKG_VERSION"));
                    result["receipts"] = json!(true);
                    result["instance"] = json!(events.instance);
                    result["sequence"] = json!(events.sequence);
                    result["pushKey"] = json!(self.service.identity.push_key);
                    result["access"] = json!(device.access);
                }
                Ok(result)
            }
        }
    }

    fn execute(self: &Arc<Self>, queues: Option<&mut Queues>, device: &Device, request: &Value) -> Result<Value, String> {
        let call = |request: Value| self.sharing.request(request, &device.id, device.access);
        let (op, chat) = (request["op"].as_str().unwrap_or_default(), request["chat"].as_str().unwrap_or_default());
        let Some(queues) = queues else { return call(request.clone()) };
        match op {
            "read" => {
                let mut page = call(request.clone())?;
                page["queue"] = queues.0.get(chat).into_iter().flatten().filter(|item| item.workspace["id"] == page["workspace"])
                    .map(|item| json!({"turn": item.request["turn"], "failed": item.failed,
                        "text": controller_message(item.request["text"].as_str().unwrap_or_default()).1.chars().take(4000).collect::<String>()})).collect();
                Ok(page)
            }
            "cancel" if request["queued"] == true => {
                let page = call(json!({"op": "read", "chat": chat, "before": 0}))?;
                let queue = queues.0.entry(chat.to_owned()).or_default();
                let at = queue.iter().position(|item| item.request["turn"] == request["turn"] && item.workspace["id"] == page["workspace"])
                    .ok_or("This message is no longer queued.")?;
                let removed = queue.remove(at);
                self.queue_changed(queues, chat, &removed.workspace);
                if removed.failed && page["turn"].is_null() {
                    self.advance(queues, chat, &removed.workspace, false);
                }
                Ok(json!({"stopped": true}))
            }
            "send" if request["queue"] == true => {
                let checked = call(request.clone())?;
                let full = queues.0.len() >= QUEUES && !queues.0.contains_key(chat);
                let queue = queues.0.entry(chat.to_owned()).or_default();
                if full || queue.len() >= QUEUED {
                    return Err("Queue full. Wait for a message to finish.".into());
                }
                if queue.iter().any(|item| item.request["turn"] == checked["turn"]) {
                    return Err("This message is already queued.".into());
                }
                if queue.first().is_some_and(|item| item.workspace["id"] != checked["audience"]["id"]) {
                    return Err("The workspace changed.".into());
                }
                let workspace = checked["audience"].clone();
                queue.push(Queued { request: request.clone(), device: device.id.clone(), workspace: workspace.clone(), failed: false });
                self.queue_changed(queues, chat, &workspace);
                Ok(json!({"turn": checked["turn"], "queued": true}))
            }
            "send" if queues.0.get(chat).is_some_and(|queue| !queue.is_empty()) => Err("Check the queued messages before sending.".into()),
            "archive" if queues.0.get(chat).is_some_and(|queue| !queue.is_empty()) => Err("Cancel queued messages before archiving.".into()),
            _ => call(request.clone()),
        }
    }

    fn queue_changed(self: &Arc<Self>, queues: &mut Queues, chat: &str, workspace: &Value) {
        queues.0.retain(|_, queue| !queue.is_empty());
        self.changed(json!({"changed": chat, "audience": workspace, "history": true, "list": false}));
    }

    /// Follow-ups stay on this computer, so they run even when the phone is gone.
    fn advance(self: &Arc<Self>, queues: &mut Queues, chat: &str, workspace: &Value, cancelled: bool) {
        let Some(queue) = queues.0.get_mut(chat).filter(|queue| queue.first().is_some_and(|item| item.workspace["id"] == workspace["id"]))
            else { return };
        if cancelled {
            queue.clear();
        }
        while let Some(item) = queue.first_mut().filter(|item| !item.failed) {
            let Ok(device) = self.device(&item.device) else {
                queue.remove(0);
                continue;
            };
            let mut request = item.request.clone();
            request["queue"] = json!(false);
            request["workspace"] = workspace["id"].clone();
            match self.sharing.request(request, &device.id, device.access) {
                Ok(_) => drop(queue.remove(0)),
                // Never retry a message that may have arrived, or let a later one jump ahead.
                Err(_) => item.failed = true,
            }
            break;
        }
        self.queue_changed(queues, chat, workspace);
    }

    fn subscribe(&self, device: &Device, subscription: &Value) -> Result<Value, String> {
        let push = if subscription.is_null() { None } else {
            let field = |value: &Value, size: std::ops::Range<usize>| value.as_str().filter(|text| size.contains(&text.len())).map(str::to_owned);
            let safe = |text: &String| text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte));
            let keys = &subscription["keys"];
            Some((|| Some(Push {
                endpoint: field(&subscription["endpoint"], 9..4096).filter(|text| text.starts_with("https://"))?,
                auth: field(&keys["auth"], 22..23).filter(safe)?,
                p256dh: field(&keys["p256dh"], 87..88).filter(safe)?,
            }))().ok_or("Invalid notification subscription.")?)
        };
        let mut state = self.service.state();
        let mut next = state.config.clone();
        let saved = next.devices.iter_mut().find(|saved| saved.id == device.id).ok_or("Device access revoked.")?;
        if saved.push != push {
            saved.push = push;
            self.service.save(&mut state, next)?;
        }
        Ok(json!({}))
    }

    fn resume(&self, request: &Value) -> Value {
        let events = self.events.lock().unwrap_or_else(|error| error.into_inner());
        let first = events.sequence - events.history.len() as u64;
        let after = request["sequence"].as_u64().filter(|after| request["instance"] == events.instance.as_str()
            && (first..=events.sequence).contains(after));
        let missed: Vec<&Value> = events.history.iter().filter(|event| after.is_some_and(|after| event["sequence"].as_u64() > Some(after))).collect();
        json!({"instance": events.instance, "sequence": events.sequence, "reset": after.is_none(), "events": missed})
    }

    /// Collects changes for a moment, because a streaming reply reports many of them.
    fn changed(self: &Arc<Self>, mut event: Value) {
        let notice = event["notice"].take();
        let workspace = event["audience"].take();
        if let Some(chat) = event["changed"].as_str().filter(|_| notice.is_string()).map(str::to_owned) {
            if matches!(notice.as_str(), Some("done" | "failed" | "cancelled")) {
                let _ = self.lane.send(Job::Finished { chat: chat.clone(), workspace, cancelled: notice == "cancelled" });
            }
            self.notify(notice.as_str().unwrap_or_default(), &chat);
        }
        if let Some(event) = event.as_object_mut() {
            event.retain(|_, value| !value.is_null());
        }
        let mut events = self.events.lock().unwrap_or_else(|error| error.into_inner());
        match events.pending.iter_mut().find(|known| known["changed"] == event["changed"]) {
            Some(known) => for flag in ["list", "history", "files"] {
                if event[flag] == true {
                    known[flag] = json!(true);
                }
            },
            None => events.pending.push(event),
        }
        if !std::mem::replace(&mut events.armed, true) {
            let host = Arc::downgrade(self);
            super::runtime().spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                if let Some(host) = host.upgrade() {
                    host.publish();
                }
            });
        }
    }

    fn publish(&self) {
        let event = {
            let mut events = self.events.lock().unwrap_or_else(|error| error.into_inner());
            events.armed = false;
            events.sequence += 1;
            let event = json!({"changes": std::mem::take(&mut events.pending), "instance": events.instance, "sequence": events.sequence});
            events.history.push_back(event.clone());
            if events.history.len() > HISTORY {
                events.history.pop_front();
            }
            event
        };
        broadcast(&self.service, &event);
    }

    fn notify(&self, notice: &str, chat: &str) {
        let state = self.service.state();
        let Some(sender) = state.sender.clone() else { return };
        let devices: Vec<Push> = state.config.devices.iter().filter_map(|device| device.push.clone()).collect();
        let origin = state.config.relay.clone();
        drop(state);
        for push in devices {
            let payload = json!({"event": notice, "id": Uuid::new_v4().to_string(), "chat": chat});
            if let Ok(frame) = self.service.identity.push(&push.endpoint, &push.auth, &push.p256dh, &origin, &payload) {
                let _ = sender.send(&frame);
            }
        }
    }
}

#[derive(Default)]
struct Queues(HashMap<String, Vec<Queued>>);

/// Written before a change runs. After a crash in between, the outcome stays unknown and the
/// change never runs a second time.
struct Receipt(PathBuf);

impl Receipt {
    fn new(home: &Path, device: &str, operation: &Value) -> Result<Self, String> {
        let operation = operation.as_str().filter(|id| id.len() == 36 && Uuid::parse_str(id).is_ok()).ok_or("Invalid operation ID.")?;
        Ok(Self(home.join("receipts").join(wire::digest(&format!("{device}:{operation}")) + ".json")))
    }

    fn read(&self) -> Option<Value> {
        serde_json::from_slice(&std::fs::read(&self.0).ok()?).ok()
    }

    fn status(&self) -> &'static str {
        match self.read() {
            None if self.0.exists() => "interrupted",
            None => "missing",
            Some(receipt) if receipt["done"] == true => "completed",
            Some(receipt) if receipt["error"].is_string() => "rejected",
            // Requests from one device run in order, so nothing else can still be running it.
            Some(_) => "interrupted",
        }
    }

    fn run(&self, request: &Value, execute: impl FnOnce() -> Result<Value, String>) -> Result<Value, String> {
        let hash = wire::digest(&request.to_string());
        if let Some(receipt) = self.read() {
            if receipt["hash"] != hash.as_str() {
                return Err("Operation ID already used for a different request.".into());
            }
            if let Some(error) = receipt["error"].as_str() {
                return Err(error.into());
            }
            if receipt["done"] != true {
                return Err("Host interrupted. Outcome unknown. Review the workspace before continuing.".into());
            }
            return Ok(receipt["result"].clone());
        }
        super::write_private(&self.0, &json!({"hash": hash}))?;
        let result = execute();
        match &result {
            Ok(value) => super::write_private(&self.0, &json!({"hash": hash, "result": value, "done": true}))?,
            // Without an answer nobody knows whether the change happened.
            Err(error) if crate::daemon::client::unanswered(error) => {}
            Err(error) => super::write_private(&self.0, &json!({"hash": hash, "error": error}))?,
        }
        result
    }
}

/// A device that comes back after two weeks reviews the workspace instead of a receipt.
pub fn prune_receipts(home: &Path) {
    let old = |entry: &std::fs::DirEntry| entry.metadata().and_then(|meta| meta.modified())
        .is_ok_and(|time| SystemTime::now().duration_since(time).is_ok_and(|age| age > RECEIPTS));
    for entry in std::fs::read_dir(home.join("receipts")).into_iter().flatten().flatten().filter(old) {
        let _ = std::fs::remove_file(entry.path());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(transfers: &mut Transfers, first: Value) -> String {
        let mut part = first["part"].clone();
        let mut text = part["text"].as_str().unwrap().to_owned();
        while part["more"] == true {
            assert_eq!(part["text"].as_str().unwrap().encode_utf16().count(), PART);
            let offset = text.encode_utf16().count() as u64;
            part = transfers.take(1, part["token"].as_str().unwrap(), offset).unwrap()["part"].take();
            assert_eq!(part["offset"], offset);
            text += part["text"].as_str().unwrap();
        }
        text
    }

    #[test]
    fn large_answers_arrive_in_pieces_that_javascript_can_join() {
        let mut transfers = Transfers::default();
        assert_eq!(transfers.start(9, json!("small")).unwrap(), json!({"id": 9, "result": "small"}));
        // An odd prefix puts emoji across every boundary.
        for prefix in ["", "a", "ab"] {
            let value = json!({"text": format!("{prefix}{}\n\"ä\"", "👋".repeat(40_000))});
            let first = transfers.start(1, value.clone()).unwrap();
            let text = collect(&mut transfers, first);
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), value);
        }
        assert!(transfers.start(2, json!("x".repeat(WHOLE + 1))).unwrap_err().contains("too large"));
        let first = transfers.start(3, json!("x".repeat(PART * 2))).unwrap();
        let token = first["part"]["token"].as_str().unwrap().to_owned();
        assert!(transfers.take(3, &token, 0).is_err() && transfers.take(3, "other", PART as u64).is_err());
        assert!(Transfers::default().take(3, &token, PART as u64).is_err());
    }

    #[test]
    fn a_change_runs_once_and_an_unknown_outcome_never_repeats() {
        let folder = tempfile::tempdir().unwrap();
        let receipt = |operation: &str| Receipt::new(folder.path(), "device", &json!(operation)).unwrap();
        let id = Uuid::new_v4().to_string();
        let request = json!({"op": "create"});
        assert_eq!(receipt(&id).status(), "missing");
        assert_eq!(receipt(&id).run(&request, || Ok(json!(1))).unwrap(), 1);
        assert_eq!(receipt(&id).run(&request, || panic!("ran twice")).unwrap(), 1);
        assert_eq!(receipt(&id).status(), "completed");
        assert!(receipt(&id).run(&json!({"op": "send"}), || Ok(json!(2))).unwrap_err().contains("different request"));
        let lost = Uuid::new_v4().to_string();
        assert!(receipt(&lost).run(&request, || Err(crate::daemon::client::GONE.into())).is_err());
        assert_eq!(receipt(&lost).status(), "interrupted");
        assert!(receipt(&lost).run(&request, || panic!("ran twice")).unwrap_err().contains("Outcome unknown"));
        let failed = Uuid::new_v4().to_string();
        assert!(receipt(&failed).run(&request, || Err("No".into())).is_err());
        assert_eq!(receipt(&failed).status(), "rejected");
        assert!(Receipt::new(folder.path(), "device", &json!("../escape")).is_err());
    }
}
