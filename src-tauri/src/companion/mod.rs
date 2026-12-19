mod push;
use sha2::{Digest, Sha256};
mod assets;
mod history;
mod metadata;
mod projects;
use metadata::allowed_devices;
fn binding(path: &str, body: &Value, key: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(json!([path, body, key]).to_string().as_bytes())
    )
}
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode as Code, header},
    response::{
        IntoResponse, Response,
        sse::{Event, Sse},
    },
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use tokio::sync::oneshot;
use webauthn_rs::prelude::*;
type Shared = Arc<Mutex<Service>>;
static LIVE: LazyLock<Mutex<Option<Shared>>> = LazyLock::new(Default::default);
struct Service {
    push: Option<push::Push>,
    owner: String,
    origin: String,
    project: String,
    paths: projects::Registry,
    auth: Webauthn,
    db: rusqlite::Connection,
    keys: Vec<AttestedPasskey>,
    trust: Option<AttestationCaList>,
    expiry: Option<String>,
    action: Option<(String, AttestedPasskeyAuthentication, Instant)>,
    pairing: Option<(String, Instant)>,
    registration: Option<(AttestedPasskeyRegistration, Instant)>,
    login: Option<(AttestedPasskeyAuthentication, Instant)>,
    session: Option<(String, Instant, Instant)>,
    rate: (Instant, u32),
    stop: Option<oneshot::Sender<()>>,
    snapshot: Value,
    seq: u64,
    last: Instant,
    queue: Vec<Value>,
    pending: HashMap<String, oneshot::Sender<Value>>,
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn recent(t: Instant, secs: u64) -> bool {
    t.elapsed().as_secs() < secs
}
impl Service {
    fn expire(&mut self) {
        if self
            .session
            .as_ref()
            .is_some_and(|(_, start, idle)| !recent(*start, 28800) || !recent(*idle, 900))
        {
            self.reset();
        }
        let today = jiff::Timestamp::now()
            .to_zoned(jiff::tz::TimeZone::UTC)
            .date()
            .to_string();
        if self.expiry.as_ref().is_some_and(|date| date <= &today) && self.trust.take().is_some() {
            self.reset();
            if let Some(push) = self.push.as_mut() {
                let _ = push.clear();
            }
        }
    }
    fn allowed(&mut self, h: &HeaderMap, touch: bool) -> bool {
        self.expire();
        if self.stop.is_none() || !recent(self.last, 5) {
            return false;
        }
        let Some((id, start, idle)) = &mut self.session else {
            return false;
        };
        if !recent(*start, 28800) || !recent(*idle, 900) {
            return false;
        }
        let ok = h
            .get(header::COOKIE)
            .and_then(|x| x.to_str().ok())
            .unwrap_or("")
            .split(';')
            .any(|s| s.trim().strip_prefix("__Host-ceade=") == Some(id.as_str()));
        if ok && touch {
            *idle = Instant::now()
        }
        ok
    }
    fn reset(&mut self) {
        self.session = None;
        self.login = None;
        self.action = None;
        self.pairing = None;
        self.registration = None;
        self.pending.clear();
        self.queue.clear()
    }
}
fn storage(window: &tauri::Webview) -> Result<PathBuf, String> {
    let root = window
        .app_handle()
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    Ok(if cfg!(debug_assertions) {
        root.join("ce-ade-dev")
    } else {
        root
    })
}

pub fn closed(label: &str) {
    let mut live = LIVE.lock().unwrap();
    if live
        .as_ref()
        .is_some_and(|shared| shared.lock().unwrap().owner == label)
    {
        let shared = live.take().unwrap();
        let mut s = shared.lock().unwrap();
        s.reset();
        s.stop.take();
    }
}

#[tauri::command]
pub async fn companion(
    window: tauri::Webview,
    action: String,
    data: Value,
) -> Result<Value, String> {
    if action == "refresh" {
        return metadata::refresh(storage(&window)?).await;
    }
    tauri::async_runtime::spawn_blocking(move || control(window, action, data))
        .await
        .map_err(|e| e.to_string())?
}

fn control(window: tauri::Webview, action: String, data: Value) -> Result<Value, String> {
    let mut live = LIVE.lock().map_err(|_| "Companion unavailable")?;
    if action == "network" {
        #[cfg(not(windows))]
        let mut cmd = std::process::Command::new("tailscale");
        #[cfg(windows)]
        let mut cmd = std::process::Command::new(r"C:\Program Files\Tailscale\tailscale.exe");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let out = cmd
            .args(["status", "--json"])
            .output()
            .map_err(|_| "Install Tailscale first")?;
        let status: Value =
            serde_json::from_slice(&out.stdout).map_err(|_| "Sign in to Tailscale")?;
        if status["BackendState"] != "Running" {
            return Err("Connect Tailscale first".into());
        }
        let host = status["Self"]["DNSName"]
            .as_str()
            .ok_or("Enable MagicDNS")?
            .trim_end_matches('.');
        return Ok(json!(format!("https://{host}")));
    }
    if action == "install" {
        if live.is_some() {
            return Err("Disable mobile chat before repair".into());
        }
        let root = storage(&window)?;
        assets::install(&root)?;
        return Ok(
            json!({"version":assets::version(),"expiry":metadata::cached(&root).map(|m|m.next_update)}),
        );
    }
    if action == "start" {
        if live.is_some() {
            return Err("Already active".into());
        }
        let origin = data["origin"].as_str().ok_or("Missing origin")?;
        let url = Url::parse(origin).map_err(|_| "Invalid origin")?;
        let host = url.host_str().ok_or("Missing hostname")?;
        if url.scheme() != "https"
            || !host.ends_with(".ts.net")
            || url.origin().ascii_serialization() != origin
        {
            return Err("Use the exact private HTTPS origin".into());
        }
        let auth = WebauthnBuilder::new(host, &url)
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
        let root = storage(&window)?;
        let assets = assets::install(&root)?;
        let project = data["project"]
            .as_str()
            .filter(|p| !p.is_empty())
            .ok_or("Open a project first")?
            .to_string();
        let db =
            rusqlite::Connection::open(root.join("companion.sqlite")).map_err(|e| e.to_string())?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS credentials(origin TEXT, body TEXT); CREATE TABLE IF NOT EXISTS audit(at TEXT DEFAULT CURRENT_TIMESTAMP, operation TEXT)").map_err(|e|e.to_string())?;
        let keys = db
            .prepare("SELECT body FROM credentials WHERE origin=?")
            .map_err(|e| e.to_string())?
            .query_map([origin], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .map(|row| {
                serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string())
            })
            .collect::<Result<Vec<_>, String>>()?;
        let trust = std::fs::read_to_string(root.join("companion-mds.jwt"))
            .ok()
            .and_then(|blob| allowed_devices(&blob));
        db.execute_batch("CREATE TABLE IF NOT EXISTS companion_receipts(id TEXT PRIMARY KEY, binding TEXT NOT NULL, response TEXT, created INTEGER DEFAULT(unixepoch()))").map_err(|e|e.to_string())?;
        let tcp = std::net::TcpListener::bind("127.0.0.1:41731").map_err(|e| e.to_string())?;
        tcp.set_nonblocking(true).map_err(|e| e.to_string())?;
        let (stop, rx) = oneshot::channel();
        let now = Instant::now();
        let state = Arc::new(Mutex::new(Service {
            owner: window.label().into(),
            origin: origin.into(),
            project,
            paths: projects::Registry::new(&data["paths"])?,
            auth,
            db,
            keys,
            trust,
            expiry: metadata::cached(&root).map(|m| m.next_update),
            action: None,
            pairing: None,
            registration: None,
            login: None,
            push: push::Push::load(origin),
            session: None,
            rate: (now, 0),
            stop: Some(stop),
            snapshot: Value::Null,
            seq: 0,
            last: now,
            queue: vec![],
            pending: HashMap::new(),
        }));
        *live = Some(state.clone());
        tauri::async_runtime::spawn(serve(tcp, state, assets, rx));
        return Ok(json!(true));
    }
    let shared = live.as_ref().ok_or("Companion disabled")?.clone();
    let mut s = shared.lock().map_err(|_| "Unavailable")?;
    if window.label() != s.owner {
        return Err("Different desktop window".into());
    }
    s.expire();
    if matches!(action.as_str(), "pending" | "history" | "sync") && !s.paths.valid() {
        s.reset();
        return Err("A shared project moved or is unavailable".into());
    }
    match action.as_str() {
        "testPush" => {
            let push = s
                .push
                .as_ref()
                .ok_or("Configure CE_ADE_PUSH_CONTACT and restart the desktop")?;
            push.test(&shared, &s.snapshot)?;
        }
        "pending" => {
            return Ok(json!(
                data["id"]
                    .as_str()
                    .is_some_and(|id| s.pending.get(id).is_some_and(|tx| !tx.is_closed()))
                    && s.session.is_some()
            ));
        }
        "history" => {
            if !s.paths.contains(&data["path"]) || data["project"] != s.project {
                return Err("Project changed".into());
            }
            drop(s);
            drop(live);
            return history::page(&data);
        }
        "stop" => {
            s.reset();
            s.stop.take();
            *live = None;
        }
        "details" => {
            let qr = qrcode::QrCode::new(s.origin.as_bytes())
                .map_err(|e| e.to_string())?
                .render::<qrcode::render::svg::Color>()
                .build();
            let rows =
                s.db.prepare("SELECT at,operation FROM audit ORDER BY rowid DESC LIMIT 20")
                    .map_err(|e| e.to_string())?
                    .query_map([], |r| {
                        Ok(format!(
                            "{} UTC · {}",
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?
                        ))
                    })
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
            return Ok(
                json!({"origin":s.origin,"expiry":s.expiry,"version":assets::version(),"idle":s.session.as_ref().map(|(_,_,t)|t.elapsed().as_secs()),"notifications":s.push.as_ref().map(|p|p.summary()),"trust":s.trust.is_some(),"qr":qr,"keys":s.keys.iter().map(key_label).collect::<Vec<_>>(),"audit":rows,"connected":s.session.as_ref().is_some_and(|(_,start,idle)|recent(*start,28800)&&recent(*idle,900))}),
            );
        }
        "removeKey" => {
            forget(&mut s, Some(data["id"].as_str().ok_or("Missing key")?))?;
        }
        "recover" => {
            if data["confirmation"] != s.origin {
                return Err("Enter the exact active origin".into());
            }
            forget(&mut s, None)?;
        }
        "revoke" => {
            s.reset();
            if let Some(push) = s.push.as_mut() {
                push.clear()?;
            }
            s.db.execute(
                "INSERT INTO audit(operation) VALUES ('session revoked')",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        "pair" => {
            if s.trust.is_none() {
                return Err("Refresh trust metadata before registering a security key".into());
            }
            if s.keys.len() >= 2 {
                return Err("Two keys already enrolled".into());
            }
            s.registration = None;
            let token = uid();
            s.pairing = Some((token.clone(), Instant::now()));
            return Ok(json!(token));
        }
        "sync" => {
            if data["project"] != s.project {
                return Err("Project changed".into());
            }
            s.last = Instant::now();
            if let Some(id) = data["reply"].as_str() {
                if let Some(tx) = s.pending.remove(id) {
                    let result = data["result"].clone();
                    s.db.execute(
                        "UPDATE companion_receipts SET response=? WHERE id=?",
                        [
                            if result.get("messages").is_some() {
                                "null".to_owned()
                            } else {
                                result.to_string()
                            },
                            id.to_string(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;

                    let _ = tx.send(result);
                }
                return Ok(Value::Null);
            }
            if !data["snapshot"].is_null() {
                s.seq += 1;
                if let Some(push) = &s.push {
                    push.notify(&shared, &s.snapshot, &data["snapshot"]);
                }
                s.snapshot = data["snapshot"].clone();
                if let Some(public) = s.push.as_ref().map(|p| p.public.clone()) {
                    s.snapshot["pushKey"] = json!(public);
                }
                s.snapshot["capabilities"] = json!({"actionVerification":true,"history":true,"historyPages":true,"projects":true});
                s.snapshot["epoch"] = json!(s.project);
                s.snapshot["desktop"] = json!(s.origin);
                s.snapshot["sequence"] = json!(s.seq);
            }
            return Ok(
                json!({"commands":std::mem::take(&mut s.queue),"keys":s.keys.len(),"connected":s.session.as_ref().is_some_and(|(_,start,idle)|recent(*start,28800)&&recent(*idle,900))}),
            );
        }
        _ => return Err("Unknown operation".into()),
    }
    Ok(Value::Null)
}
async fn serve(
    tcp: std::net::TcpListener,
    state: Shared,
    assets: PathBuf,
    rx: oneshot::Receiver<()>,
) {
    let Ok(listener) = tokio::net::TcpListener::from_std(tcp) else {
        return;
    };
    let app = Router::new()
        .route("/api/v1/push/subscriptions", get(push_get).post(push_post))
        .route("/api/v1/snapshot", get(snapshot))
        .route("/api/v1/events", get(events))
        .route("/api/v1/{*path}", post(command))
        .with_state(state)
        .fallback_service(tower_http::services::ServeDir::new(assets))
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                response.headers_mut().insert(
                    header::CACHE_CONTROL,
                    header::HeaderValue::from_static("no-store"),
                );
                response.headers_mut().insert(
                    header::REFERRER_POLICY,
                    header::HeaderValue::from_static("no-referrer"),
                );
                response
            },
        ));
    let _ = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = rx.await;
        })
        .await;
}
async fn snapshot(State(state): State<Shared>, h: HeaderMap) -> Result<Response, Code> {
    let mut s = state.lock().unwrap();
    if !s.allowed(&h, false) {
        return Err(Code::UNAUTHORIZED);
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(s.snapshot.clone()),
    )
        .into_response())
}
async fn events(State(state): State<Shared>, h: HeaderMap) -> Result<Response, Code> {
    if !state.lock().unwrap().allowed(&h, false) {
        return Err(Code::UNAUTHORIZED);
    }
    let stream = futures::stream::unfold((state, h, 0), |(state, h, mut seq)| async move {
        loop {
            tokio::time::sleep(Duration::from_millis(400)).await;
            let data = {
                let mut s = state.lock().unwrap();
                if !s.allowed(&h, false) {
                    return None;
                }
                if s.seq == seq {
                    continue;
                }
                seq = s.seq;
                s.snapshot.to_string()
            };
            return Some((
                Ok::<_, std::convert::Infallible>(Event::default().data(data)),
                (state, h, seq),
            ));
        }
    });
    Ok(Sse::new(stream)
        .keep_alive(Default::default())
        .into_response())
}
async fn command(
    State(state): State<Shared>,
    Path(path): Path<String>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, Code> {
    let rx = {
        let mut s = state.lock().unwrap();
        if s.stop.is_none()
            || !recent(s.last, 5)
            || h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(s.origin.as_str())
        {
            return Err(Code::FORBIDDEN);
        }
        if !recent(s.rate.0, 60) {
            s.rate = (Instant::now(), 0)
        }
        s.rate.1 = s.rate.1.saturating_add(1);
        if s.rate.1 > 90 {
            return Err(Code::TOO_MANY_REQUESTS);
        }
        if path.starts_with("auth/") {
            s.expire();
            return auth(&mut s, &path, &h, body);
        }
        if !s.allowed(&h, true) {
            return Err(Code::UNAUTHORIZED);
        }
        let parts: Vec<_> = path.split('/').collect();
        if !matches!(
            parts.as_slice(),
            ["chats"]
                | ["chats", _, "messages"]
                | ["chats", _, "history"]
                | ["turns", _, "cancel"]
                | ["approvals", _]
                | ["questions", _]
        ) {
            return Err(Code::NOT_FOUND);
        }
        let id = h
            .get("idempotency-key")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| Uuid::parse_str(v).ok())
            .ok_or(Code::BAD_REQUEST)?
            .to_string();
        let mut body = body;
        let proof = body
            .as_object_mut()
            .ok_or(Code::BAD_REQUEST)?
            .remove("proof");
        let digest = binding(&path, &body, &id);
        use rusqlite::OptionalExtension;
        let prior: Option<(String, Option<String>, i64)> =
            s.db.query_row(
                "SELECT binding,response,unixepoch()-created FROM companion_receipts WHERE id=?",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        if parts.last() == Some(&"history") && prior.is_some() {
            return Err(Code::CONFLICT);
        }
        if let Some((hash, response, age)) = prior {
            if hash != digest {
                return Err(Code::CONFLICT);
            }
            if age >= 86400 {
                return Err(Code::GONE);
            }
            return result(
                serde_json::from_str(&response.ok_or(Code::CONFLICT)?)
                    .map_err(|_| Code::INTERNAL_SERVER_ERROR)?,
            );
        }
        if s.pending.len() >= 8 {
            return Err(Code::TOO_MANY_REQUESTS);
        }
        let decision = body["decision"].as_str().unwrap_or("");
        if parts[0] == "approvals" {
            if !matches!(
                decision,
                "once" | "deny" | "alwaysProject" | "alwaysAny" | "never"
            ) {
                return Err(Code::BAD_REQUEST);
            }
            if !matches!(decision, "once" | "deny") {
                let (hash, state, t) = s.action.take().ok_or(Code::FORBIDDEN)?;
                if hash != digest || !recent(t, 60) {
                    return Err(Code::FORBIDDEN);
                }
                let credential = serde_json::from_value(proof.ok_or(Code::FORBIDDEN)?)
                    .map_err(|_| Code::FORBIDDEN)?;
                let verified = s
                    .auth
                    .finish_attested_passkey_authentication(&credential, &state)
                    .map_err(|_| Code::FORBIDDEN)?;
                if !verified.user_verified() || verified.backup_eligible() {
                    return Err(Code::FORBIDDEN);
                }
            }
        }
        let txdb =
            s.db.transaction()
                .map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        txdb.execute(
            "INSERT INTO companion_receipts(id,binding) VALUES (?,?)",
            [&id, &digest],
        )
        .map_err(|_| Code::CONFLICT)?;
        let label = if parts[0] == "approvals" {
            decision
        } else {
            ""
        };
        txdb.execute(
            "INSERT INTO audit(operation) VALUES (?)",
            [format!("{} {}", parts[0], label)],
        )
        .map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        txdb.commit().map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        let (tx, rx) = oneshot::channel();
        s.pending.insert(id.clone(), tx);
        s.queue.push(json!({"id":id,"path":path,"body":body}));
        rx
    };
    result(
        tokio::time::timeout(Duration::from_secs(12), rx)
            .await
            .map_err(|_| Code::GATEWAY_TIMEOUT)?
            .map_err(|_| Code::CONFLICT)?,
    )
}
fn result(value: Value) -> Result<Response, Code> {
    if value.is_null() {
        Err(Code::CONFLICT)
    } else {
        Ok(Json(value).into_response())
    }
}
fn auth(s: &mut Service, path: &str, h: &HeaderMap, body: Value) -> Result<Response, Code> {
    let now = Instant::now();
    let deny = Code::FORBIDDEN;
    match path {
        "auth/register/options" => {
            let (code, t) = s.pairing.take().ok_or(deny)?;
            if body["code"] != code || !recent(t, 120) || s.keys.len() >= 2 {
                return Err(deny);
            }
            let (o, state) = s
                .auth
                .start_attested_passkey_registration(
                    Uuid::new_v4(),
                    "owner",
                    "Owner",
                    Some(s.keys.iter().map(|k| k.cred_id().clone()).collect()),
                    s.trust.clone().ok_or(deny)?,
                    Some(AuthenticatorAttachment::CrossPlatform),
                )
                .map_err(|_| deny)?;
            s.registration = Some((state, now));
            Ok(Json(o.public_key).into_response())
        }
        "auth/register/verify" => {
            let (state, t) = s.registration.take().ok_or(deny)?;
            if !recent(t, 120) {
                return Err(deny);
            }
            let key = s
                .auth
                .finish_attested_passkey_registration(
                    &serde_json::from_value(body).map_err(|_| deny)?,
                    &state,
                )
                .map_err(|_| deny)?;
            if s.keys.iter().any(|k| k.cred_id() == key.cred_id()) {
                return Err(deny);
            }
            let value = serde_json::to_string(&key).map_err(|_| deny)?;
            s.db.execute("INSERT INTO credentials VALUES (?,?)", [&s.origin, &value])
                .map_err(|_| deny)?;
            s.keys.push(key);
            Ok(Code::NO_CONTENT.into_response())
        }
        "auth/action/options" if s.allowed(h, false) => {
            let digest = binding(
                body["path"].as_str().ok_or(deny)?,
                &body["body"],
                body["key"].as_str().ok_or(deny)?,
            );
            let (o, state) = s
                .auth
                .start_attested_passkey_authentication(&s.keys)
                .map_err(|_| deny)?;
            s.action = Some((digest, state, now));
            Ok(Json(o.public_key).into_response())
        }
        "auth/login/options" => {
            if s.keys.len() != 2
                || s.keys.iter().any(|key| {
                    s.trust
                        .as_ref()
                        .is_none_or(|ca| key.verify_attestation(ca).is_err())
                })
            {
                return Err(deny);
            }
            let (o, state) = s
                .auth
                .start_attested_passkey_authentication(&s.keys)
                .map_err(|_| deny)?;
            s.login = Some((state, now));
            Ok(Json(o.public_key).into_response())
        }
        "auth/login/verify" => {
            let (state, t) = s.login.take().ok_or(deny)?;
            if !recent(t, 60) {
                return Err(deny);
            }
            let r = s
                .auth
                .finish_attested_passkey_authentication(
                    &serde_json::from_value(body).map_err(|_| deny)?,
                    &state,
                )
                .map_err(|_| deny)?;
            if !r.user_verified() || r.backup_eligible() {
                return Err(deny);
            }
            let id = uid();
            s.reset();
            if let Some(push) = s.push.as_mut() {
                push.clear().map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
            }
            s.session = Some((id.clone(), now, now));
            Ok((
                [(
                    header::SET_COOKIE,
                    format!("__Host-ceade={id}; Secure; HttpOnly; SameSite=Strict; Path=/"),
                )],
                Code::NO_CONTENT,
            )
                .into_response())
        }
        "auth/logout" if s.allowed(h, false) => {
            s.reset();
            if let Some(push) = s.push.as_mut() {
                push.clear().map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
            }
            Ok(Code::NO_CONTENT.into_response())
        }
        _ => Err(deny),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_pairing_is_rejected() {
        assert!(!recent(Instant::now() - Duration::from_secs(121), 120));
        assert!(recent(Instant::now(), 60));
    }
    #[test]
    fn missing_owner_reply_is_conflict() {
        assert_eq!(result(Value::Null).unwrap_err(), Code::CONFLICT);
        assert_eq!(result(json!({"accepted":true})).unwrap().status(), Code::OK);
    }
}

#[cfg(test)]
mod policy_tests {
    use super::*;
    #[test]
    fn binds_key_path_and_body() {
        let payload = json!({"decision":"alwaysProject","turn":"1"});
        let id = binding("approvals/1", &payload, "a");
        assert_ne!(id, binding("approvals/2", &payload, "a"));
        assert_ne!(id, binding("approvals/1", &payload, "b"));
        assert_ne!(
            id,
            binding(
                "approvals/1",
                &json!({"decision":"alwaysAny","turn":"1"}),
                "a"
            )
        );
    }
    #[test]
    fn invalid_metadata_fails_closed() {
        assert!(allowed_devices("invalid").is_none())
    }
}

#[cfg(test)]
mod http_tests {
    use super::*;

    #[test]
    fn loopback_lifecycle() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                tcp.set_nonblocking(true).unwrap();
                let base = format!("http://{}", tcp.local_addr().unwrap());
                let (stop, rx) = oneshot::channel();
                let now = Instant::now();
                let origin = "https://test.example.ts.net";
                let auth =
                    WebauthnBuilder::new("test.example.ts.net", &Url::parse(origin).unwrap())
                        .unwrap()
                        .build()
                        .unwrap();
                let state = Arc::new(Mutex::new(Service {
                    owner: "test".into(),
                    origin: origin.into(),
                    project: "test".into(),
                    paths: Default::default(),
                    auth,
                    db: rusqlite::Connection::open_in_memory().unwrap(),
                    keys: vec![],
                    trust: None,
                    expiry: None,
                    action: None,
                    pairing: None,
                    registration: None,
                    login: None,
                    push: None,
                    session: Some(("fixture".into(), now, now)),
                    rate: (now, 0),
                    stop: Some(stop),
                    snapshot: json!({"version":1,"sequence":1}),
                    seq: 1,
                    last: now,
                    queue: vec![],
                    pending: HashMap::new(),
                }));
                let assets = std::env::var_os("CE_ADE_TEST_ASSETS").map(PathBuf::from);
                let verify_assets = assets.is_some();
                let server = tokio::spawn(serve(
                    tcp,
                    state.clone(),
                    assets.unwrap_or_else(|| PathBuf::from("nonexistent-companion-fixture")),
                    rx,
                ));
                let http = reqwest::Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(4))
                    .build()
                    .unwrap();
                if verify_assets {
                    let page = http
                        .get(format!("{base}/"))
                        .send()
                        .await
                        .unwrap()
                        .text()
                        .await
                        .unwrap();
                    assert!(page.contains("CE-ADE Companion"));
                    let worker = http.get(format!("{base}/sw.js")).send().await.unwrap();
                    assert!(worker.status().is_success());
                    assert!(
                        worker.headers()["content-type"]
                            .to_str()
                            .unwrap()
                            .contains("javascript")
                    );
                }
                let snapshot_url = format!("{base}/api/v1/snapshot");
                assert_eq!(http.get(&snapshot_url).send().await.unwrap().status(), 401);
                let get = || {
                    http.get(&snapshot_url)
                        .header("Cookie", "__Host-ceade=fixture")
                };
                let data = get().send().await.unwrap();
                assert_eq!(data.status(), 200);
                assert_eq!(data.headers()["cache-control"], "no-store");
                let post = |site: &str| {
                    http.post(format!("{base}/api/v1/chats"))
                        .header("Origin", site)
                        .header("Cookie", "__Host-ceade=fixture")
                        .json(&json!({}))
                };
                assert_eq!(
                    post("https://wrong.example.ts.net")
                        .send()
                        .await
                        .unwrap()
                        .status(),
                    403
                );
                state.lock().unwrap().rate = (Instant::now(), 90);
                assert_eq!(post(origin).send().await.unwrap().status(), 429);
                state.lock().unwrap().reset();
                assert_eq!(get().send().await.unwrap().status(), 401);
                state.lock().unwrap().stop.take();
                drop(http);
                tokio::time::timeout(Duration::from_secs(4), server)
                    .await
                    .unwrap()
                    .unwrap();
            });
    }
}

fn key_label(key: &AttestedPasskey) -> String {
    let id: &[u8] = key.cred_id().as_ref();
    format!("{:x}", Sha256::digest(id))[..16].to_string()
}

fn forget(s: &mut Service, label: Option<&str>) -> Result<(), String> {
    if let Some(push) = s.push.as_mut() {
        push.clear()?;
    }
    let mut retained = Vec::new();
    for key in &s.keys {
        if label.is_some_and(|id| id != key_label(key)) {
            retained.push(serde_json::to_string(key).map_err(|e| e.to_string())?);
        }
    }
    if label.is_some() && retained.len() + 1 != s.keys.len() {
        return Err("Credential changed. Refresh status.".into());
    }
    let tx = s.db.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM credentials WHERE origin=?", [&s.origin])
        .map_err(|e| e.to_string())?;
    for entry in retained {
        tx.execute(
            "INSERT INTO credentials(origin,body) VALUES (?,?)",
            [&s.origin, &entry],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "INSERT INTO audit(operation) VALUES (?)",
        [if label.is_some() {
            "credential revoked"
        } else {
            "local recovery"
        }],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    s.keys
        .retain(|k| label.is_some_and(|id| id != key_label(k)));
    s.reset();
    Ok(())
}

fn verify_assets(folder: &std::path::Path, manifest: &[u8]) -> Result<(), String> {
    let doc: Value = serde_json::from_slice(manifest).map_err(|_| "Invalid companion inventory")?;
    if doc["version"] != 1 {
        return Err("Incompatible companion export".into());
    }
    let expected = doc["files"].as_object().ok_or("Missing inventory")?;
    for required in ["index.html", "manifest.webmanifest", "sw.js"] {
        if !expected.contains_key(required) {
            return Err(format!("Missing {required}"));
        }
    }
    let mut todo = vec![folder.to_path_buf()];
    let mut count = 0;
    while let Some(path) = todo.pop() {
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        if meta.is_symlink() {
            return Err("Linked asset rejected".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Reparse point rejected".into());
            }
        }
        if meta.is_dir() {
            for child in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
                todo.push(child.map_err(|e| e.to_string())?.path())
            }
            continue;
        }
        let name = path
            .strip_prefix(folder)
            .map_err(|_| "Invalid asset")?
            .to_str()
            .ok_or("Invalid asset path")?
            .replace('\\', "/");
        if !meta.is_file() || !expected.contains_key(&name) || meta.len() > 64 * 1024 * 1024 {
            return Err(format!("Unexpected asset {name}"));
        }
        let digest = format!(
            "{:x}",
            Sha256::digest(std::fs::read(&path).map_err(|e| e.to_string())?)
        );
        if expected[&name] != digest {
            return Err(format!("Changed asset {name}"));
        }
        count += 1;
    }
    if count != expected.len() {
        return Err("Incomplete companion export".into());
    }
    Ok(())
}

fn staged_assets(root: &std::path::Path) -> Result<PathBuf, String> {
    let inventory = root.join("companion-assets.json");
    let bytes = std::fs::read(&inventory)
        .map_err(|_| format!("Stage the verified companion export in {}", root.display()))?;
    let folder = root.join(format!("companion-ui-{:x}", Sha256::digest(&bytes)));
    verify_assets(&folder, &bytes)?;
    Ok(folder)
}

#[cfg(test)]
mod installation_tests {
    use super::*;
    #[test]
    fn rejects_invalid_assets() {
        assert!(verify_assets(std::path::Path::new("."), br#"{"version":2}"#).is_err());
        assert!(verify_assets(std::path::Path::new("."), br#"{"version":1,"files":{}}"#).is_err());
        if let Some(folder) = std::env::var_os("CE_ADE_TEST_ASSETS") {
            let folder = PathBuf::from(folder);
            let bytes = std::fs::read(folder.parent().unwrap().join(".next/companion-assets.json"))
                .unwrap();
            verify_assets(&folder, &bytes).unwrap();
            let mut doc: Value = serde_json::from_slice(&bytes).unwrap();
            doc["files"]["index.html"] = json!("tampered");
            assert!(verify_assets(&folder, &serde_json::to_vec(&doc).unwrap()).is_err());
        }
    }
}

async fn push_get(State(state): State<Shared>, h: HeaderMap) -> Result<Response, Code> {
    let mut s = state.lock().map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
    if !s.allowed(&h, false) {
        return Err(Code::UNAUTHORIZED);
    }
    let push = s.push.as_ref().ok_or(Code::NOT_FOUND)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(push.summary())).into_response())
}
async fn push_post(
    State(state): State<Shared>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, Code> {
    let mut s = state.lock().map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
    if h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(s.origin.as_str()) {
        return Err(Code::FORBIDDEN);
    }
    if !s.allowed(&h, true) {
        return Err(Code::UNAUTHORIZED);
    }
    if !recent(s.rate.0, 60) {
        s.rate = (Instant::now(), 0)
    }
    s.rate.1 = s.rate.1.saturating_add(1);
    if s.rate.1 > 90 {
        return Err(Code::TOO_MANY_REQUESTS);
    }
    let push = s.push.as_mut().ok_or(Code::NOT_FOUND)?;
    push.save(body)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(push.summary())).into_response())
}
