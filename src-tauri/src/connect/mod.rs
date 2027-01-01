//! Connect lets one computer work on another one through a relay.
//!
//! Every computer runs the same daemon with one identity. An **Agent** shares projects and runs
//! the work. A **Controller** is a phone or another computer that uses them. A computer can be
//! both at once. Everything that is saved is in `connect.json`; see [`Config`].
//!
//! - `wire` holds the identity and the encryption.
//! - `relay` keeps a socket to the relay open.
//! - `host` is the Agent's side: pairing, permissions and requests.
//! - `control` is the Controller's side: joining and talking to an Agent.
//! - `desktop` is what the window and the command line call.
mod control;
pub(crate) mod desktop;
mod host;
mod relay;
mod wire;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use uuid::Uuid;

const VERSION: u32 = 1;
const INVITE: Duration = Duration::from_secs(300);
const DEVICES: usize = 24;
const PROJECTS: usize = 32;
/// How often the background check looks for expired codes and lost connections.
const SWEEP: Duration = Duration::from_secs(5);
/// The window asks again before its own request times out.
const POLL: Duration = Duration::from_secs(20);

/// What a Controller may do. Each level includes the ones before it.
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Access {
    /// Chat with agents, answer their requests and read files. Agents edit in their own worktrees.
    Chat,
    /// Also edit files in those worktrees, commit and sync.
    #[default]
    Edit,
    /// Also edit the original folder, run tasks and terminals, merge and publish.
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Role {
    Controller,
    Agent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Push {
    endpoint: String,
    auth: String,
    p256dh: String,
}

/// Another computer or phone, named by what it is to this one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    name: String,
    role: Role,
    key: String,
    /// For a Controller.
    #[serde(default)]
    access: Access,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    push: Option<Push>,
    /// For an Agent: its ID and where to reach it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    relay: Option<String>,
}

fn device_id(role: Role, key: &str) -> String {
    wire::digest(&format!("{role:?}:{key}"))[..16].to_owned()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Project {
    id: Uuid,
    path: PathBuf,
}

/// Everything Connect remembers. An unknown or missing field never stops the file from loading.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Config {
    version: u32,
    name: String,
    relay: String,
    /// Proves to the relay that its operator allowed this computer to host.
    #[serde(skip_serializing_if = "Option::is_none")]
    credential: Option<String>,
    hosting: bool,
    projects: Vec<Project>,
    devices: Vec<Device>,
}

/// Sharing the same folder again finds the worktrees that its agents made before.
fn project_id(path: &Path) -> Uuid {
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&wire::digest(&path.to_string_lossy()).as_bytes()[..16]);
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

fn computer_name() -> String {
    ["COMPUTERNAME", "HOSTNAME"].iter().find_map(|name| std::env::var(name).ok())
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|name| label(&name)).filter(|name| !name.is_empty()).unwrap_or_else(|| "My computer".into())
}

/// Names come from other devices. Keep them short and printable.
fn label(name: &str) -> String {
    name.trim().chars().filter(|c| !c.is_control()).take(40).collect()
}

fn write_private(path: &Path, value: &Value) -> Result<(), String> {
    let folder = path.parent().ok_or("Invalid Connect folder.")?;
    std::fs::create_dir_all(folder).map_err(|error| format!("Could not save Connect settings: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700));
    }
    crate::fs_edit::atomic_write(path, &serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn runtime() -> &'static tokio::runtime::Handle {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread().worker_threads(2).thread_name("connect").enable_all()
            .build().expect("the relay connection needs its threads")
    }).handle()
}

#[derive(Clone, Debug, Default, PartialEq)]
enum Status {
    #[default]
    Off,
    Connecting,
    Online,
    Offline,
    Unregistered,
    Failed(String),
}

struct Invite {
    /// Either of these reaches this computer through the relay.
    code: String,
    token: String,
    /// Only the QR code and the link contain this one. The relay never sees it.
    secret: String,
    access: Access,
    offered: bool,
    expires: Instant,
}

struct Joining {
    link: Arc<control::Link>,
    _connection: relay::Handle,
}

#[derive(Default)]
struct State {
    config: Config,
    revision: u64,
    status: Status,
    hub: Option<Hub>,
    host: Option<Arc<host::Host>>,
    sender: Option<relay::Sender>,
    /// Counts the connections, so an old one cannot speak for its replacement.
    generation: u64,
    sid: String,
    peers: HashMap<String, host::Peer>,
    invite: Option<Invite>,
    /// The peer that someone has to approve here.
    pending: Option<String>,
    joining: Option<Joining>,
    channels: HashMap<String, Joining>,
}

struct Hub {
    origin: String,
    credential: Option<String>,
    _connection: relay::Handle,
}

pub(crate) struct Service {
    home: PathBuf,
    /// Where the daemon that runs the agents listens. This process, except in tests.
    agents: PathBuf,
    identity: wire::Identity,
    state: Mutex<State>,
    changed: Condvar,
    applying: Mutex<()>,
}

static SERVICE: OnceLock<Result<Arc<Service>, String>> = OnceLock::new();

pub(crate) fn home() -> PathBuf {
    crate::app_settings::state_folder().join("connect")
}

/// Starts Connect inside the daemon. Hosting resumes when it was on.
pub(crate) fn start(agents: &Path) {
    let agents = agents.to_owned();
    std::thread::spawn(move || {
        let service = SERVICE.get_or_init(|| Service::open(home(), agents));
        if let Ok(service) = service {
            service.apply();
        }
    });
}

pub(crate) fn request(request: Value) -> Result<Value, String> {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        match SERVICE.get() {
            Some(service) => return service.clone()?.request(request),
            None if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)),
            None => return Err("Connect is still starting. Try again.".into()),
        }
    }
}

fn text<'a>(request: &'a Value, key: &str) -> Result<&'a str, String> {
    request[key].as_str().filter(|text| !text.is_empty()).ok_or_else(|| format!("The request has no {key}."))
}

impl Service {
    fn open(home: PathBuf, agents: PathBuf) -> Result<Arc<Self>, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        desktop::adopt_previous_host(&home)?;
        let identity = wire::Identity::load(&home)?;
        let file = home.join("connect.json");
        let mut config = match std::fs::read(&file) {
            Ok(bytes) => serde_json::from_slice::<Config>(&bytes)
                .map_err(|error| format!("Could not read {}: {error}", file.display()))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Config::default(),
            Err(error) => return Err(format!("Could not read {}: {error}", file.display())),
        };
        config.version = VERSION;
        if config.name.is_empty() {
            config.name = computer_name();
        }
        host::prune_receipts(&home);
        let service = Arc::new(Self {
            home, agents, identity, state: Mutex::new(State { config, ..Default::default() }),
            changed: Condvar::new(), applying: Mutex::default(),
        });
        let sweeping = Arc::downgrade(&service);
        runtime().spawn(async move {
            loop {
                tokio::time::sleep(SWEEP).await;
                let Some(service) = sweeping.upgrade() else { return };
                let _ = runtime().spawn_blocking(move || service.sweep()).await;
            }
        });
        Ok(service)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Tells whoever is watching that something visible changed.
    fn touch(&self, state: &mut State) {
        state.revision += 1;
        self.changed.notify_all();
    }

    /// Saves first, so a full disk never leaves access that the user believes is gone.
    fn save(&self, state: &mut State, next: Config) -> Result<(), String> {
        write_private(&self.home.join("connect.json"), &json!(next))?;
        state.config = next;
        self.touch(state);
        Ok(())
    }

    fn name(&self) -> String {
        self.state().config.name.clone()
    }

    /// Remembers a computer that let this one in.
    fn learn(&self, device: Device) -> Result<(), String> {
        let mut state = self.state();
        let mut next = state.config.clone();
        next.devices.retain(|known| known.id != device.id);
        next.devices.push(device);
        self.save(&mut state, next)
    }

    fn sweep(&self) {
        let mut state = self.state();
        state.channels.retain(|_, channel| !channel.link.abandoned());
        if let Some(host) = state.host.clone() {
            drop(state);
            host.check();
            state = self.state();
        }
        if state.invite.as_ref().is_some_and(|invite| invite.expires <= Instant::now()) {
            state.invite = None;
            if let Some(sid) = state.pending.take() {
                host::deny(&mut state, &sid);
            }
            self.touch(&mut state);
        }
    }

    /// Brings hosting in line with the settings. The settings are the only input, so this runs
    /// after every change and at startup.
    fn apply(self: &Arc<Self>) {
        let _applying = self.applying.lock().unwrap_or_else(|error| error.into_inner());
        let config = self.state().config.clone();
        if !config.hosting || config.relay.is_empty() {
            let mut state = self.state();
            host::disconnect(&mut state);
            state.host = None;
            state.status = Status::Off;
            self.touch(&mut state);
            return;
        }
        let current = self.state().host.clone();
        let shared = current.map_or_else(|| host::Host::open(self), Ok).and_then(|host| host.share(&config.projects).map(|()| host));
        match shared {
            Ok(host) => self.state().host = Some(host),
            Err(error) => {
                let mut state = self.state();
                host::disconnect(&mut state);
                state.host = None;
                state.status = Status::Failed(error);
                self.touch(&mut state);
                return;
            }
        }
        host::refresh(self);
        let mut state = self.state();
        let same = state.hub.as_ref().is_some_and(|hub| hub.origin == config.relay && hub.credential == config.credential);
        if !same || matches!(state.status, Status::Unregistered | Status::Failed(_)) {
            host::disconnect(&mut state);
            state.status = Status::Connecting;
            let connection = relay::open(&config.relay, Arc::new(host::Hub::new(self, &state)));
            state.hub = Some(Hub { origin: config.relay, credential: config.credential, _connection: connection });
        }
        self.touch(&mut state);
    }

    fn view(&self, state: &State) -> Value {
        let (status, error) = match &state.status {
            Status::Off => ("off", None),
            Status::Connecting => ("connecting", None),
            Status::Online => ("online", None),
            Status::Offline => ("offline", None),
            Status::Unregistered => ("unregistered", None),
            Status::Failed(error) => ("failed", Some(error)),
        };
        let config = &state.config;
        let now = UNIX_EPOCH.elapsed().map_or(0, |time| time.as_millis() as u64);
        json!({
            "revision": state.revision, "id": self.identity.id, "name": config.name, "relay": config.relay,
            "hosting": config.hosting, "status": status, "error": error,
            "projects": config.projects.iter().map(|project| crate::files::display_path(&project.path)).collect::<Vec<_>>(),
            "invite": state.invite.as_ref().filter(|invite| invite.offered).map(|invite| json!({
                "code": invite.code, "link": wire::link(&config.relay, &self.identity, &invite.secret), "access": invite.access,
                "expires": now + invite.expires.saturating_duration_since(Instant::now()).as_millis() as u64,
            })),
            "request": state.pending.as_ref().and_then(|sid| state.peers.get(sid)).map(host::Peer::request),
            "joining": state.joining.as_ref().map(|joining| joining.link.view()),
            "devices": config.devices.iter().map(|device| json!({
                "id": device.id, "name": device.name, "role": device.role,
                "access": (device.role == Role::Controller).then_some(device.access),
                "online": match device.role {
                    Role::Controller => state.peers.values().any(|peer| peer.is(&device.id)),
                    Role::Agent => state.channels.values().any(|channel| channel.link.serves(&device.id)),
                },
            })).collect::<Vec<_>>(),
        })
    }

    fn request(self: &Arc<Self>, request: Value) -> Result<Value, String> {
        let action = text(&request, "action")?;
        match action {
            "state" => {
                let mut state = self.state();
                if let Some(seen) = request["after"].as_u64() {
                    let (next, _) = self.changed.wait_timeout_while(state, POLL, |state| state.revision == seen)
                        .unwrap_or_else(|error| error.into_inner());
                    state = next;
                }
                return Ok(self.view(&state));
            }
            "open" => {
                let device = text(&request, "device")?;
                let mut state = self.state();
                let link = control::Link::saved(self, state.config.devices.iter()
                    .find(|saved| saved.id == device && saved.role == Role::Agent).ok_or("Pair that computer again.")?)?;
                let channel = Uuid::new_v4().to_string();
                state.channels.insert(channel.clone(), link.dial());
                return Ok(json!({"channel": channel}));
            }
            "send" | "receive" | "close" => {
                let id = text(&request, "channel")?;
                if action == "close" {
                    let mut state = self.state();
                    state.channels.remove(id);
                    self.touch(&mut state);
                    return Ok(json!({}));
                }
                let link = self.state().channels.get(id).map(|channel| channel.link.clone()).ok_or("The connection ended.")?;
                return if action == "send" { link.send(&request["packet"]) } else { Ok(link.receive(request["seen"].as_u64())) };
            }
            "configure" => self.configure(&request)?,
            "pair" => host::invite(self, serde_json::from_value(request["access"].clone()).unwrap_or_default())?,
            "cancelPairing" => {
                let mut state = self.state();
                host::cancel_invite(&mut state);
                self.touch(&mut state);
            }
            "approve" => host::approve(self, text(&request, "match")?)?,
            "join" => {
                let mut state = self.state();
                let link = control::Link::pairing(self, &state, text(&request, "code")?)?;
                state.joining = Some(link.dial());
                self.touch(&mut state);
            }
            "cancelJoin" => {
                let mut state = self.state();
                state.joining = None;
                self.touch(&mut state);
            }
            "update" => {
                let id = text(&request, "device")?;
                let mut state = self.state();
                let mut next = state.config.clone();
                let device = next.devices.iter_mut().find(|device| device.id == id).ok_or("That device is no longer paired.")?;
                if let Some(name) = request["name"].as_str().map(label).filter(|name| !name.is_empty()) {
                    device.name = name;
                }
                if request["access"].is_string() {
                    device.access = serde_json::from_value(request["access"].clone()).map_err(|_| "Unknown access level.")?;
                }
                self.save(&mut state, next)?;
                drop(state);
                host::refresh(self);
            }
            "forget" => {
                let id = text(&request, "device")?;
                let mut state = self.state();
                let mut next = state.config.clone();
                next.devices.retain(|device| device.id != id);
                self.save(&mut state, next)?;
                let gone: Vec<String> = state.peers.iter().filter(|(_, peer)| peer.is(id)).map(|(sid, _)| sid.clone()).collect();
                gone.iter().for_each(|sid| host::deny(&mut state, sid));
                state.channels.retain(|_, channel| !channel.link.belongs(id));
            }
            _ => return Err("Unknown Connect request.".into()),
        }
        Ok(self.view(&self.state()))
    }

    fn configure(self: &Arc<Self>, request: &Value) -> Result<(), String> {
        let mut state = self.state();
        let mut next = state.config.clone();
        if let Some(name) = request["name"].as_str() {
            next.name = Some(label(name)).filter(|name| !name.is_empty()).ok_or("Enter a name for this computer.")?;
        }
        if let Some(address) = request["relay"].as_str() {
            let address = relay::origin(address)?;
            if address != next.relay {
                // A proof is worth nothing to another relay's operator.
                next.credential = None;
            }
            next.relay = address;
        }
        if let Some(key) = request["relayKey"].as_str().map(str::trim).filter(|key| !key.is_empty()) {
            if key.len() < 32 {
                return Err("The relay key has at least 32 characters. Copy COMPANION_ENROLLMENT_KEY from your relay.".into());
            }
            next.credential = Some(wire::credential(&self.identity.id, key));
        }
        if let Some(paths) = request["projects"].as_array() {
            next.projects = self.projects(&next.projects, paths)?;
        }
        if let Some(hosting) = request["hosting"].as_bool() {
            next.hosting = hosting;
        }
        if next.hosting && next.relay.is_empty() {
            return Err("Enter your relay's address first.".into());
        }
        self.save(&mut state, next)?;
        drop(state);
        self.apply();
        Ok(())
    }

    fn projects(&self, known: &[Project], paths: &[Value]) -> Result<Vec<Project>, String> {
        if paths.len() > PROJECTS {
            return Err(format!("Share up to {PROJECTS} projects."));
        }
        let own = self.home.canonicalize().map_err(|error| error.to_string())?;
        let mut projects: Vec<Project> = Vec::new();
        for path in paths {
            let shown = path.as_str().ok_or("Choose a project folder.")?;
            let path = Path::new(shown);
            let path = path.canonicalize().ok().filter(|found| path.is_absolute() && found.is_dir() && found.parent().is_some())
                .ok_or_else(|| format!("Choose an existing project folder, not a drive: {shown}"))?;
            // An agent works inside these folders and must never find this computer's keys there.
            if own.starts_with(&path) {
                return Err(format!("{shown} contains ce-ade's own settings. Choose a project inside it."));
            }
            if projects.iter().all(|project| project.path != path) {
                let id = known.iter().find(|project| project.path == path).map_or_else(|| project_id(&path), |project| project.id);
                projects.push(Project { id, path });
            }
        }
        Ok(projects)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn service() -> (tempfile::TempDir, Arc<Service>) {
        let folder = tempfile::tempdir().unwrap();
        let service = Service::open(folder.path().join("connect"), folder.path().join("daemon")).unwrap();
        (folder, service)
    }

    #[test]
    fn levels_include_the_ones_below() {
        assert!(Access::Chat < Access::Edit && Access::Edit < Access::Full);
    }

    #[test]
    fn settings_load_with_missing_and_unknown_fields_and_keep_project_ids() {
        let config: Config = serde_json::from_value(json!({"name": "Office", "later": 1,
            "devices": [{"id": "a", "name": "Phone", "role": "controller", "key": "k"}]})).unwrap();
        assert_eq!((config.hosting, config.devices[0].access), (false, Access::Edit));

        let (folder, service) = service();
        let project = folder.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let set = |paths: Value| service.request(json!({"action": "configure", "projects": paths}));
        set(json!([project])).unwrap();
        let id = service.state().config.projects[0].id;
        set(json!([project, project])).unwrap();
        assert_eq!(service.state().config.projects, [Project { id, path: project.canonicalize().unwrap() }]);
        assert!(set(json!([folder.path()])).unwrap_err().contains("own settings"));
        assert!(set(json!(["missing"])).is_err());
    }

    #[test]
    fn secrets_stay_out_of_the_view_and_another_relay_gets_no_proof() {
        let (_folder, service) = service();
        let key = "operator-key-operator-key-operator-key";
        let view = service.request(json!({"action": "configure", "relay": "https://one.example/", "relayKey": key})).unwrap();
        let proof = service.state().config.credential.clone().unwrap();
        assert_eq!(view["relay"], "https://one.example");
        assert!(!view.to_string().contains(&proof));
        let saved = std::fs::read_to_string(service.home.join("connect.json")).unwrap();
        assert!(saved.contains(&proof) && !saved.contains(key));
        service.request(json!({"action": "configure", "relay": "https://two.example"})).unwrap();
        assert_eq!(service.state().config.credential, None);
        assert!(service.request(json!({"action": "configure", "relay": "http://two.example"})).is_err());
        assert!(service.request(json!({"action": "pair"})).unwrap_err().contains("Turn on"));
    }
}
