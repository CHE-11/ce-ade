//! The Controller's side. A link joins one Agent. While pairing it only learns who the Agent is.
//! Afterwards it carries a screen's requests there and the Agent's changes back.
use super::relay::{self, End, Sender, Session};
use super::wire::{self, Channel};
use super::{Device, Joining, POLL, Role, Service, State, device_id, label};
use serde_json::{Value, json};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// A closed screen stops asking. Its connection then ends too.
const ABANDONED: Duration = Duration::from_secs(60);
const INBOX: usize = 1024;

enum Target {
    /// Read from a screen by a person. Both sides have to compare the match code.
    Code(String),
    /// A pinned key and owner. The token in a scanned link works once.
    Known { key: String, owner: String, token: Option<String> },
}

#[derive(Default)]
struct Progress {
    channel: Option<Channel>,
    sender: Option<Sender>,
    sid: String,
    owner: String,
    commit: Option<String>,
    matching: Option<String>,
    awaiting: Option<Device>,
    status: String,
    connected: bool,
    /// Counts the times that the other computer let this one in.
    connection: u64,
    /// Nothing will change anymore. For pairing, `device` then tells whether it worked.
    closed: bool,
    device: Option<String>,
    inbox: Vec<Value>,
    revision: u64,
}

pub struct Link {
    service: Arc<Service>,
    origin: String,
    target: Target,
    pairing: bool,
    progress: Mutex<Progress>,
    changed: Condvar,
    polled: Mutex<Instant>,
}

impl Link {
    fn new(service: &Arc<Service>, origin: String, target: Target, device: Option<String>) -> Arc<Self> {
        Arc::new(Self {
            service: service.clone(), origin, target, pairing: device.is_none(),
            progress: Mutex::new(Progress { status: "Connecting…".into(), device, ..Default::default() }),
            changed: Condvar::new(), polled: Mutex::new(Instant::now()),
        })
    }

    pub fn saved(service: &Arc<Service>, device: &Device) -> Result<Arc<Self>, String> {
        let (Some(owner), Some(relay)) = (device.owner.clone(), device.relay.clone()) else { return Err("Pair that computer again.".into()) };
        Ok(Self::new(service, relay, Target::Known { key: device.key.clone(), owner, token: None }, Some(device.id.clone())))
    }

    /// Accepts the link from a QR code, or the nine digits when this computer knows the relay.
    pub fn pairing(service: &Arc<Service>, state: &State, code: &str) -> Result<Arc<Self>, String> {
        if let Some(pinned) = wire::read_link(code) {
            if pinned.owner == service.identity.id {
                return Err("This link is from this computer. Open it on the other one.".into());
            }
            if state.config.relay.is_empty() {
                return Err("Enter your relay's address before pairing.".into());
            }
            let site = relay::origin(&pinned.origin)?;
            if site == state.config.relay || (!state.config.companion.is_empty() && site != state.config.companion) {
                return Err("Use a link from your trusted Companion site.".into());
            }
            let target = Target::Known { key: pinned.key, owner: pinned.owner, token: Some(pinned.token) };
            return Ok(Self::new(service, state.config.relay.clone(), target, None));
        }
        let digits: String = code.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
        if digits.len() != 9 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("Enter the 9-digit code or paste the whole link from the other computer.".into());
        }
        if state.config.relay.is_empty() {
            return Err("Enter your relay's address before pairing.".into());
        }
        Ok(Self::new(service, state.config.relay.clone(), Target::Code(digits), None))
    }

    pub fn dial(self: &Arc<Self>) -> Joining {
        Joining { link: self.clone(), _connection: relay::open(&self.origin, self.clone()) }
    }

    fn progress(&self) -> MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Never called with `progress` locked, because the service looks at its links under its own lock.
    fn touch(&self) {
        self.changed.notify_all();
        self.service.touch(&mut self.service.state());
    }

    pub fn view(&self) -> Value {
        let progress = self.progress();
        json!({"status": progress.status, "match": progress.matching, "confirm": progress.awaiting.is_some(),
            "closed": progress.closed && progress.awaiting.is_none(),
            "device": progress.device.as_ref().filter(|_| progress.closed)})
    }

    /// Verify the displayed comparison locally before saving a numeric pairing.
    pub fn confirm(&self, state: &mut State, shown: &str) -> Result<(), String> {
        let mut progress = self.progress();
        let device = progress.awaiting.as_ref().filter(|_| progress.matching.as_deref() == Some(shown))
            .ok_or("The pairing request changed. Try again.")?.clone();
        self.service.learn(state, device.clone())?;
        progress.device = Some(device.id);
        progress.awaiting = None;
        progress.matching = None;
        Ok(())
    }

    pub fn belongs(&self, device: &str) -> bool {
        self.progress().device.as_deref() == Some(device)
    }

    pub fn serves(&self, device: &str) -> bool {
        let progress = self.progress();
        progress.connected && progress.device.as_deref() == Some(device)
    }

    pub fn abandoned(&self) -> bool {
        self.polled.lock().unwrap_or_else(|error| error.into_inner()).elapsed() > ABANDONED
    }

    pub fn send(&self, packet: &Value) -> Result<Value, String> {
        let mut progress = self.progress();
        let Progress { channel: Some(channel), sender: Some(sender), connected: true, .. } = &mut *progress else {
            return Err("Reconnect to the computer first.".into());
        };
        let frame = channel.seal("command", &json!({"kind": "computer", "version": 1, "value": packet}))?;
        sender.send(&frame)?;
        Ok(json!({}))
    }

    /// Waits for something newer than `seen` and hands over everything that arrived.
    pub fn receive(&self, seen: Option<u64>) -> Value {
        let polled = || *self.polled.lock().unwrap_or_else(|error| error.into_inner()) = Instant::now();
        polled();
        let (mut progress, _) = self.changed.wait_timeout_while(self.progress(), POLL, |progress| {
            progress.inbox.is_empty() && !progress.closed && seen == Some(progress.revision)
        }).unwrap_or_else(|error| error.into_inner());
        polled();
        json!({"revision": progress.revision, "status": progress.status, "connected": progress.connected, "closed": progress.closed,
            "connection": progress.connection, "packets": std::mem::take(&mut progress.inbox)})
    }

    /// Returns what the other side proved, once it let this computer in.
    fn step(&self, progress: &mut Progress, sender: &Sender, frame: &Value, name: Option<String>) -> Result<Option<Device>, String> {
        const REFUSED: &str = "The other computer could not prove its identity. Pair again.";
        let service = &self.service;
        match frame["type"].as_str().unwrap_or_default() {
            "challenge" => {
                if !progress.sid.is_empty() { return Err(REFUSED.into()); }
                progress.sid = frame["sid"].as_str().filter(|id| wire::valid_sid(id)).ok_or(REFUSED)?.to_owned();
                let (code, owner) = match &self.target {
                    Target::Code(code) => (Some(code), None),
                    Target::Known { owner, .. } => (None, Some(owner)),
                };
                sender.send(&json!({"type": "join", "key": service.identity.key, "code": code, "owner": owner}))?;
            }
            "host" => {
                let field = |name: &str| frame[name].as_str().ok_or(REFUSED);
                let (sid, key, owner) = (field("sid")?, field("key")?, field("owner")?);
                let expected = match &self.target {
                    Target::Known { key: known, owner: by, .. } => known == key && by == owner,
                    Target::Code(_) => key != service.identity.key,
                };
                if !expected || progress.channel.is_some() || owner.len() != 64 || !owner.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(REFUSED.into());
                }
                progress.owner = owner.to_owned();
                progress.channel = Some(Channel::new(&service.identity, &progress.sid, sid, key).ok_or(REFUSED)?);
            }
            kind @ ("proof" | "allow" | "update") => {
                let channel = progress.channel.as_mut().ok_or(REFUSED)?;
                if frame["from"] != channel.remote.as_str() {
                    return Ok(None);
                }
                let started = channel.started();
                let (nonce, mut data) = channel.open(frame).ok_or(REFUSED)?;
                match kind {
                    "proof" if !started => {
                        if !wire::valid_sid(&nonce) || data["owner"] != progress.owner {
                            return Err(REFUSED.into());
                        }
                        let hello = channel.answer(&service.identity, &progress.owner, &nonce, &data).ok_or(REFUSED)?;
                        let token = match &self.target {
                            Target::Known { token, .. } => token.as_deref(),
                            Target::Code(_) => {
                                let commit = data["commit"].as_str().ok_or("Update ce-ade on the other computer, then pair again.")?;
                                progress.commit = Some(commit.to_owned());
                                None
                            }
                        };
                        let code = match &self.target { Target::Code(code) => Some(code), _ => None };
                        sender.send(&hello)?;
                        let finish = channel.seal("finish", &json!({"computer": 1, "name": name, "token": token, "code": code}))?;
                        sender.send(&finish)?;
                    }
                    "proof" => {
                        let reveal = data["reveal"].as_str().ok_or(REFUSED)?;
                        if progress.matching.is_some() || progress.commit.as_deref() != Some(&wire::digest(reveal)) {
                            return Err(REFUSED.into());
                        }
                        progress.matching = Some(wire::match_code(channel, reveal, false));
                        progress.status = "Compare this code with the other computer and allow the connection there.".into();
                        progress.revision += 1;
                    }
                    "allow" if started && channel.established() && !progress.connected => {
                        if data["computer"] != 1 || (matches!(self.target, Target::Code(_)) && progress.matching.is_none()) {
                            return Err(REFUSED.into());
                        }
                        let key = channel.key.clone();
                        let name = Some(label(data["name"].as_str().unwrap_or_default())).filter(|name| !name.is_empty());
                        progress.connected = true;
                        progress.connection += 1;
                        progress.status = "Connected".into();
                        progress.revision += 1;
                        return Ok(Some(Device {
                            id: device_id(Role::Agent, &key), name: name.unwrap_or_else(|| "Computer".into()), role: Role::Agent, key,
                            controller_pin: None, access: Default::default(), push: None, owner: Some(progress.owner.clone()), relay: Some(self.origin.clone()),
                        }));
                    }
                    "update" if progress.connected && data["kind"] == "computer" && data["version"] == 1 => {
                        if progress.inbox.len() >= INBOX {
                            return Err("The connection fell behind.".into());
                        }
                        progress.inbox.push(data["value"].take());
                        self.changed.notify_all();
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        Ok(None)
    }
}

impl Session for Link {
    fn frame(&self, sender: &Sender, frame: Value) {
        // Service::view reads link progress with the service state locked. Never
        // acquire that state from inside step, especially during the handshake.
        let name = (frame["type"] == "proof").then(|| self.service.name());
        let (result, revision) = {
            let mut progress = self.progress();
            if progress.closed {
                return;
            }
            progress.sender = Some(sender.clone());
            let before = progress.revision;
            (self.step(&mut progress, sender, &frame, name), progress.revision != before)
        };
        let saved = match result {
            Ok(Some(device)) if matches!(self.target, Target::Code(_)) => {
                let mut progress = self.progress();
                progress.closed = true;
                progress.awaiting = Some(device);
                sender.close();
                Ok(None)
            }
            Ok(Some(device)) if self.pairing => {
                let id = device.id.clone();
                let mut state = self.service.state();
                if !state.joining.as_ref().is_some_and(|joining| std::ptr::eq(joining.link.as_ref(), self)) {
                    return;
                }
                self.service.learn(&mut state, device).map(|()| Some(id))
            }
            Ok(_) => Ok(None),
            Err(error) => Err(error),
        };
        if self.pairing && let Some(done) = saved.clone().transpose() {
            let mut progress = self.progress();
            progress.closed = true;
            match done {
                Ok(id) => progress.device = Some(id),
                Err(error) => progress.status = error,
            }
            progress.revision += 1;
            drop(progress);
            sender.close();
        } else if let Err(error) = saved {
            // A saved computer keeps its place. The next attempt starts from the beginning.
            self.progress().status = error;
            sender.close();
        } else if !revision {
            return;
        }
        self.touch();
    }

    fn ended(&self, end: End, attempt: u32) -> bool {
        let retry = {
            let mut progress = self.progress();
            progress.connected = false;
            progress.sid.clear();
            progress.channel = None;
            progress.sender = None;
            progress.commit = None;
            if progress.awaiting.is_none() { progress.matching = None; }
            progress.revision += 1;
            if progress.closed {
                false
            } else {
                // A code works for one connection. A link works until someone used it.
                let last = self.pairing && (matches!(self.target, Target::Code(_)) || attempt > 3);
                let (retry, status) = match end {
                    End::Refused | End::Unregistered if self.pairing => (false, "The code expired or the request was declined. Ask for a new one."),
                    End::Refused | End::Unregistered => (false, "This computer no longer has access. Pair again."),
                    End::HostOffline | End::Paused if self.pairing => (false, "That computer is offline, or remote access is turned off there."),
                    End::HostOffline | End::Paused => (true, "The computer is offline. Reconnecting…"),
                    _ if last => (false, "The connection was lost. Ask for a new code and try again."),
                    _ => (true, "The relay is not reachable. Reconnecting…"),
                };
                progress.status = status.into();
                progress.closed = !retry;
                retry
            }
        };
        self.touch();
        retry
    }
}
