//! Connect lets one computer work on another one through a relay.
//!
//! Every computer runs the same daemon with one identity. A **Host** shares projects and runs
//! the work. A **Pilot** is a phone or another computer that uses them. A computer can be
//! both at once. Everything that is saved is in `connect.json`; see [`Config`].
//!
//! - `wire` holds the identity and the encryption.
//! - `relay` keeps a socket to the relay open.
//! - `host` handles pairing, permissions and requests on the Host.
//! - `pilot` joins a Host and sends requests from the Pilot.
//! - `desktop` is what the window and the command line call.
pub(crate) mod desktop;
mod host;
mod pilot;
mod relay;
mod wire;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use uuid::Uuid;

pub(crate) const VERSION: u32 = 5;
const INVITE: Duration = Duration::from_secs(300);
const DEVICES: usize = 24;
const PROJECTS: usize = 32;
/// How often the background check looks for expired codes and lost connections.
const SWEEP: Duration = Duration::from_secs(5);
/// The window asks again before its own request times out.
const POLL: Duration = Duration::from_secs(20);

/// What a Pilot may do. Each level includes the ones before it.
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Access {
    /// Phone can participate in chats but has no workspace tools.
    Phone,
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
    #[serde(alias = "controller")]
    Pilot,
    #[serde(alias = "agent")]
    Host,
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
    /// SHA-256 of the paired Pilot’s ML-DSA public key.
    #[serde(default, alias = "controllerPin", skip_serializing_if = "Option::is_none")]
    pilot_pin: Option<String>,
    /// For a Pilot.
    #[serde(default)]
    access: Access,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    push: Option<Push>,
    /// For a Host: its ID and where to reach it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    relay: Option<String>,
}

fn device_id(role: Role, key: &str) -> String {
    // These original v5 prefixes are part of the ID, not display names.
    let prefix = match role { Role::Pilot => "Controller", Role::Host => "Agent" };
    wire::digest(&format!("{prefix}:{key}"))[..16].to_owned()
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
    companion: String,
    #[serde(rename = "credential", skip_serializing)]
    retired_proof: Option<String>,
    hosting: bool,
    /// Explicit shares survive switching to and from the Projects list.
    projects: Vec<Project>,
    #[serde(skip_serializing_if = "Option::is_none")]
    all_projects: Option<Vec<Project>>,
    devices: Vec<Device>,
}

impl Config {
    fn shared(&self) -> &[Project] {
        self.all_projects.as_deref().unwrap_or(&self.projects)
    }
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
    link: Arc<pilot::Link>,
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

/// A busy daemon can outlive an upgrade. Keep revocation available without
/// letting a new window open a legacy session or display an obsolete ID.
pub(crate) fn check_protocol(protocol: u32, request: &Value) -> Result<(), String> {
    if protocol == VERSION || request["action"] == "forget"
        || request == &json!({"action": "configure", "hosting": false})
    {
        return Ok(());
    }
    Err(format!("Update and restart the daemon in Settings > Agents > Agent runtime to use Connect v{VERSION}."))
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
        // Upgrading the wire protocol retires grants. Removing a registration proof does not.
        let remove_proof = config.retired_proof.take().is_some();
        if config.version != VERSION || remove_proof {
            if config.version != VERSION {
                config.devices.clear();
                config.version = VERSION;
            }
            if file.is_file() {
                write_private(&file, &json!(config))?;
            }
        }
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
        let removed = state.config.shared().iter().any(|project| !next.shared().contains(project));
        for peer in state.peers.values_mut() {
            if removed || state.config.devices.iter().any(|old| peer.is(&old.id)
                && next.devices.iter().any(|new| new.id == old.id && new.access < old.access)) {
                peer.restrict();
            }
        }
        state.config = next;
        self.touch(state);
        Ok(())
    }

    fn name(&self) -> String {
        self.state().config.name.clone()
    }

    /// Remembers a computer that let this one in.
    fn learn(&self, state: &mut State, device: Device) -> Result<(), String> {
        let mut next = state.config.clone();
        next.devices.retain(|known| known.id != device.id);
        next.devices.push(device);
        self.save(state, next)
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
        let shared = current.map_or_else(|| host::Host::open(self), Ok).and_then(|host| host.share(config.shared()).map(|()| host));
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
        let same = state.hub.as_ref().is_some_and(|hub| hub.origin == config.relay);
        if !same || matches!(state.status, Status::Unregistered | Status::Failed(_)) {
            host::disconnect(&mut state);
            state.status = Status::Connecting;
            let connection = relay::open(&config.relay, Arc::new(host::Hub::new(self, &state)));
            state.hub = Some(Hub { origin: config.relay, _connection: connection });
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
            "revision": state.revision, "id": self.identity.id, "name": config.name, "relay": config.relay, "companion": config.companion,
            "hosting": config.hosting, "status": status, "error": error,
            "shareAll": config.all_projects.is_some(),
            "projects": config.shared().iter().map(|project| crate::files::display_path(&project.path)).collect::<Vec<_>>(),
            "invite": state.invite.as_ref().filter(|invite| invite.offered).map(|invite| json!({
                "code": invite.code, "link": wire::link(&config.companion, &self.identity, &invite.secret), "access": invite.access,
                "expires": now + invite.expires.saturating_duration_since(Instant::now()).as_millis() as u64,
            })),
            "request": state.pending.as_ref().and_then(|sid| state.peers.get(sid)).map(host::Peer::request),
            "joining": state.joining.as_ref().map(|joining| joining.link.view()),
            "devices": config.devices.iter().map(|device| json!({
                "id": device.id, "name": device.name, "role": device.role,
                "access": (device.role == Role::Pilot).then_some(device.access),
                "online": match device.role {
                    Role::Pilot => state.peers.values().any(|peer| peer.is(&device.id)),
                    Role::Host => state.channels.values().any(|channel| channel.link.serves(&device.id)),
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
                let link = pilot::Link::saved(self, state.config.devices.iter()
                    .find(|saved| saved.id == device && saved.role == Role::Host).ok_or("Pair that computer again.")?)?;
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
            "configure" | "syncProjects" => self.configure(&request)?,
            "pair" => {
                let access = match request.get("access") {
                    Some(value) => serde_json::from_value(value.clone()).map_err(|_| "Unknown access level.")?,
                    None => Access::Phone,
                };
                host::invite(self, access)?;
            }
            "cancelPairing" => {
                let mut state = self.state();
                host::cancel_invite(&mut state);
                self.touch(&mut state);
            }
            "approve" => host::approve(self, text(&request, "match")?)?,
            "join" => {
                let mut state = self.state();
                let link = pilot::Link::pairing(self, &state, text(&request, "code")?)?;
                state.joining = Some(link.dial());
                self.touch(&mut state);
            }
            "confirmJoin" => {
                let mut state = self.state();
                let link = state.joining.as_ref().ok_or("The pairing request ended.")?.link.clone();
                link.confirm(&mut state, text(&request, "match")?)?;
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
            next.relay = relay::origin(address)?;
        }
        if let Some(site) = request["companion"].as_str() {
            next.companion = if site.trim().is_empty() { String::new() } else {
                relay::origin(site).map_err(|_| "Enter the Companion site's HTTPS address without a path.")?
            };
        }
        if !next.companion.is_empty() && next.companion == next.relay {
            return Err("Use separate addresses for Companion and the relay.".into());
        }
        let sync = request["action"] == "syncProjects";
        if sync && state.config.all_projects.is_none() {
            // A delayed Projects update must never turn automatic sharing back on.
            return Ok(());
        }
        if sync || request["shareAll"] == true {
            let paths = request["localProjects"].as_array().ok_or("The local project list is missing.")?;
            let projects = self.projects(&next.projects, paths, true)?;
            if next.all_projects.as_ref() == Some(&projects) && sync {
                return Ok(());
            }
            next.all_projects = Some(projects);
        } else if request["shareAll"] == false || request["projects"].is_array() {
            next.all_projects = None;
            if let Some(paths) = request["projects"].as_array() {
                next.projects = self.projects(&next.projects, paths, false)?;
            }
        }
        if let Some(hosting) = request["hosting"].as_bool() {
            next.hosting = hosting;
        }
        if next.hosting && next.relay.is_empty() {
            return Err("Enter your relay's address first.".into());
        }
        let moved = next.companion != state.config.companion || next.relay != state.config.relay;
        self.save(&mut state, next)?;
        if moved {
            host::cancel_invite(&mut state);
        }
        drop(state);
        self.apply();
        Ok(())
    }

    fn projects(&self, known: &[Project], paths: &[Value], automatic: bool) -> Result<Vec<Project>, String> {
        if !automatic && paths.len() > PROJECTS {
            return Err(format!("Share up to {PROJECTS} projects."));
        }
        let own = self.home.canonicalize().map_err(|error| error.to_string())?;
        let mut projects: Vec<Project> = Vec::new();
        for path in paths {
            let shown = path.as_str().ok_or("Choose a project folder.")?;
            let path = Path::new(shown);
            let Some(path) = path.canonicalize().ok().filter(|found| path.is_absolute() && found.is_dir() && found.parent().is_some()) else {
                if automatic { continue; }
                return Err(format!("Choose an existing project folder, not a drive: {shown}"));
            };
            // An agent works inside these folders and must never find this computer's keys there.
            if own.starts_with(&path) || path.starts_with(&own) {
                if automatic { continue; }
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
        assert!(Access::Phone < Access::Chat && Access::Chat < Access::Edit && Access::Edit < Access::Full);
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
    fn v5_pairings_keep_device_ids_and_trust_across_the_role_rename() {
        let old = json!({"version": 5, "devices": [
            {"id": &wire::digest("Controller:p")[..16], "name": "Laptop", "role": "controller",
             "key": "p", "controllerPin": "pin", "access": "chat"},
            {"id": &wire::digest("Agent:h")[..16], "name": "Office", "role": "agent",
             "key": "h", "owner": "office", "relay": "https://relay.example"}
        ]});
        let config: Config = serde_json::from_value(old).unwrap();
        assert_eq!(config.devices[0].id, device_id(Role::Pilot, "p"));
        assert_eq!(config.devices[1].id, device_id(Role::Host, "h"));
        let saved = json!(config);
        assert_eq!(saved["devices"][0]["role"], "pilot");
        assert_eq!(saved["devices"][0]["pilotPin"], "pin");
        assert_eq!(saved["devices"][0]["access"], "chat");
        assert_eq!(saved["devices"][1]["role"], "host");
        assert_eq!(serde_json::from_value::<Config>(saved).unwrap().devices, config.devices);
    }

    #[test]
    fn stale_daemon_cannot_open_sessions_or_supply_old_ids() {
        let old: crate::daemon::Hello = serde_json::from_value(json!({"protocol": 1})).unwrap();
        for version in [old.connect_protocol, 4, VERSION + 1] {
            for action in ["state", "open", "join", "send", "receive", "pair", "update", "configure"] {
                let request = json!({"action": action});
                assert!(check_protocol(version, &request).is_err());
                assert!(check_protocol(VERSION, &request).is_ok());
            }
            assert!(check_protocol(version, &json!({"action": "forget", "device": "old"})).is_ok());
            assert!(check_protocol(version, &json!({"action": "configure", "hosting": false})).is_ok());
            assert!(check_protocol(version, &json!({"action": "configure", "hosting": false, "projects": []})).is_err());
        }
    }

    #[test]
    fn a_v5_upgrade_retires_grants_once_and_keeps_host_settings() {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path().join("connect");
        let file = home.join("connect.json");
        let old = json!({"version": 4, "name": "Office", "relay": "https://relay.example", "credential": "proof",
            "devices": [{"id": "a", "name": "Phone", "role": "controller", "key": "k", "access": "full"}]});
        write_private(&file, &old).unwrap();
        let load = || Service::open(home.clone(), folder.path().join("daemon")).unwrap();
        let service = load();
        assert!(service.state().config.devices.is_empty());
        let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["version"], VERSION);
        assert_eq!(saved["devices"], json!([]));
        assert!(saved.get("credential").is_none());
        assert_eq!(saved["name"], "Office");
        assert!(service.request(json!({"action":"configure","companion":"https://relay.example/"})).is_err());
        assert!(service.request(json!({"action":"configure","companion":"https://phone.example/path"})).is_err());
        let view = service.request(json!({"action":"configure","companion":"https://phone.example/"})).unwrap();
        assert_eq!(view["companion"], "https://phone.example");
        saved["devices"] = old["devices"].clone();
        saved["devices"][0]["controllerPin"] = json!("b".repeat(64));
        saved["credential"] = old["credential"].clone();
        write_private(&file, &saved).unwrap();
        assert_eq!(load().state().config.devices.len(), 1);
        assert!(!std::fs::read_to_string(file).unwrap().contains("credential"));
    }

    #[test]
    fn relay_configuration_requires_a_secure_address() {
        let (_folder, service) = service();
        let view = service.request(json!({"action": "configure", "relay": "https://one.example/"})).unwrap();
        assert_eq!(view["relay"], "https://one.example");
        assert!(service.request(json!({"action": "configure", "relay": "http://two.example"})).is_err());
        assert!(service.request(json!({"action": "pair"})).unwrap_err().contains("Turn on"));
    }
}
