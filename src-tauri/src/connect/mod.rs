mod certificate;
mod devices;
mod lan;
mod pairing;
mod server;

use devices::{Device, Records};
use pairing::{Offer, Pending};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    net::{Shutdown, TcpListener, TcpStream},
    path::PathBuf,
    sync::{Arc, Mutex, mpsc::SyncSender},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Peer {
    device: String,
    socket: TcpStream,
    send: SyncSender<String>,
}
#[derive(Default)]
struct State {
    path: PathBuf,
    records: Option<Records>,
    trust: Option<certificate::Trust>,
    run: String,
    offer: Option<Offer>,
    pending: Option<Pending>,
    peers: HashMap<String, Peer>,
    commands: VecDeque<Value>,
}
type Shared = Arc<Mutex<State>>;
static STATE: std::sync::LazyLock<Shared> = std::sync::LazyLock::new(Shared::default);
impl State {
    fn disconnect(&mut self, device: &str) {
        self.peers.retain(|_, peer| {
            if device.is_empty() || peer.device == device {
                let _ = peer.socket.shutdown(Shutdown::Both);
                false
            } else {
                true
            }
        });
        self.commands.retain(|item| {
            item["session"]
                .as_str()
                .is_some_and(|s| self.peers.contains_key(s))
        });
    }
    fn stop(&mut self) {
        self.run.clear();
        self.trust = None;
        self.offer = None;
        self.pending = None;
        self.disconnect("");
    }
    fn records(&self) -> &Records {
        self.records.as_ref().unwrap()
    }
    fn commit(&mut self, next: Records) -> Result<(), String> {
        next.save(&self.path)?;
        self.records = Some(next);
        Ok(())
    }
    fn view(&self) -> Value {
        let devices = self
            .records()
            .devices
            .iter()
            .map(|d| {
                json!({
                    "id":d.id,"name":d.name,"lastSeen":d.last_seen,
                    "connected":self.peers.values().any(|p|p.device==d.id)
                })
            })
            .collect::<Vec<_>>();
        json!({"run":self.run,"trust":self.trust.as_ref().map(certificate::Trust::view),"origin":self.records().origin,"port":self.records().port,"devices":devices,
            "offer":self.offer.as_ref().and_then(|o|o.view(&self.records().origin)),
            "pending":self.pending.as_ref().filter(|p|p.expires>now() && !p.approved).map(|p|json!({"id":p.id,"name":p.name}))})
    }
    fn act(&mut self, action: &str, data: &Value) -> Result<Value, String> {
        let target = data["id"].as_str().unwrap_or("");
        let name = data["name"].as_str().unwrap_or("").trim();
        match action {
            "status" => {}
            "start" if self.run.is_empty() => {
                let origin = data["origin"].as_str().unwrap_or("");
                let url = url::Url::parse(origin)
                    .map_err(|_| "Enter your phone-facing HTTPS address.")?;
                if url.scheme() != "https"
                    || url.origin().ascii_serialization() != origin
                    || matches!(
                        url.host_str(),
                        None | Some("localhost" | "[::1]" | "0.0.0.0")
                    )
                    || url.host_str().unwrap().starts_with("127.")
                {
                    return Err(
                        "Enter the HTTPS origin of your proxy, without a path or localhost.".into(),
                    );
                }
                if !self.records().devices.is_empty() && self.records().origin != origin {
                    return Err("Revoke paired devices before changing the HTTPS address.".into());
                }
                let port = data["port"]
                    .as_u64()
                    .filter(|v| (1024..=65535).contains(v))
                    .ok_or("Use a port from 1024 to 65535.")? as u16;
                let lan = data["lan"]
                    .as_str()
                    .map(|ip| {
                        lan::Lan::bind(
                            self.path.parent().unwrap(),
                            ip,
                            port,
                            origin,
                            data["managed"] == true,
                        )
                    })
                    .transpose()?;
                let listener =
                    TcpListener::bind(("127.0.0.1", if lan.is_some() { 0 } else { port }))
                        .map_err(|e| {
                            format!("Cannot listen on {port}. Choose another port. {e}")
                        })?;
                listener.set_nonblocking(true).map_err(|e| e.to_string())?;
                self.commit(Records {
                    origin: origin.into(),
                    port,
                    ..self.records().clone()
                })?;
                self.run = id();
                if let Some(lan) = lan {
                    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
                    self.trust = lan.trust.clone();
                    lan.serve(port, self.run.clone(), STATE.clone());
                }
                server::serve(listener, self.run.clone(), STATE.clone());
            }
            "stop" => self.stop(),
            "rename" | "disconnect" | "revoke" | "revokeAll" => {
                let mut next = self.records().clone();
                if action == "revokeAll" {
                    next.devices.clear();
                    self.pending = None;
                    self.offer = None;
                } else {
                    let item = next
                        .devices
                        .iter_mut()
                        .find(|d| d.id == target)
                        .ok_or("Device is no longer paired.")?;
                    if action == "rename" {
                        if name.is_empty() || name.len() > 80 {
                            return Err("Enter a shorter device name.".into());
                        }
                        item.name = name.into();
                    } else if action == "revoke" {
                        next.devices.retain(|d| d.id != target)
                    }
                }
                self.commit(next)?;
                if action == "disconnect" {
                    for peer in self.peers.values().filter(|p| p.device == target) {
                        if peer
                            .send
                            .try_send(json!({"type":"pause"}).to_string())
                            .is_err()
                        {
                            let _ = peer.socket.shutdown(Shutdown::Both);
                        }
                    }
                } else if action != "rename" {
                    self.disconnect(if action == "revokeAll" { "" } else { target });
                }
            }
            _ if self.run.is_empty() || data["run"] != self.run => {
                return Err("Server changed. Refresh Connect.".into());
            }
            "resetPeers" => self.disconnect(""),
            "invite" => {
                self.pending = None;
                self.offer = Some(Offer::new());
            }
            "approve" | "reject" => {
                let pending = self
                    .pending
                    .as_mut()
                    .filter(|p| p.id == target && p.expires > now())
                    .ok_or("Pairing request expired.")?;
                if action == "approve" {
                    pending.approved = true
                } else {
                    self.pending = None
                }
            }
            "poll" => {
                let peers = self
                    .peers
                    .iter()
                    .map(|(session, p)| json!({"session":session,"device":p.device}))
                    .collect::<Vec<_>>();
                return Ok(
                    json!({"peers":peers,"commands":self.commands.drain(..).collect::<Vec<_>>() }),
                );
            }
            "send" => {
                let message = data["message"].to_string();
                if message.len() > 8_000_000 {
                    return Err("Shared content is too large.".into());
                }
                let peer = self.peers.get(target).ok_or("Device offline.")?;
                peer.send.try_send(message).map_err(|_| "Device busy.")?;
                return Ok(Value::Null);
            }
            _ => return Err("Unknown Connect action.".into()),
        }
        Ok(self.view())
    }
}

#[tauri::command]
pub(crate) async fn direct_connect(
    window: tauri::Webview,
    action: String,
    data: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Use Connect in the main window.".into());
    }
    if action == "check" {
        let (origin, run, trust) = {
            let s = STATE.lock().map_err(|_| "Connect unavailable.")?;
            if s.run.is_empty() || data["run"] != s.run {
                return Err("Start the server first.".into());
            }
            (s.records().origin.clone(), s.run.clone(), s.trust.clone())
        };
        let mut builder = reqwest::Client::builder();
        if let Some(trust) = trust {
            let root = reqwest::Certificate::from_der(trust.root.as_ref())
                .map_err(|_| "Invalid local trust anchor.")?;
            builder = builder.no_proxy().add_root_certificate(root);
        }
        let client = builder
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(6))
            .build()
            .map_err(|_| "Cannot check HTTPS.")?;
        let response = client
            .get(format!("{origin}/ready"))
            .send()
            .await
            .map_err(|_| "Cannot reach this address. Check HTTPS, DNS and proxy forwarding.")?;
        if !response.status().is_success()
            || response
                .headers()
                .get("x-ce-instance")
                .and_then(|v| v.to_str().ok())
                != Some(run.as_str())
        {
            return Err("This address did not reach this desktop. Check proxy routing.".into());
        }
        let s = STATE.lock().map_err(|_| "Connect unavailable.")?;
        if s.run != run {
            return Err("Server changed. Check again.".into());
        }
        return Ok(s.view());
    }
    let dir = window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?;
    crate::blocking(move || {
        if action == "interfaces" {
            return Ok(json!({"addresses":lan::addresses(),"folder":dir,"canIssue":cfg!(windows)}));
        }
        let mut state = STATE.lock().map_err(|_| "Connect unavailable.")?;
        if state.records.is_none() {
            state.path = dir.join("connect-v1.json");
            state.records = Some(Records::load(&state.path)?);
        }
        state.act(&action, &data)
    })
    .await
}
pub(crate) fn shutdown() {
    if let Ok(mut state) = STATE.lock() {
        state.stop();
    }
}
