//! Localhost snapshot bridge for the debug build.
//!
//! The window pushes a JSON body. The `ce-ade` MCP server reads it with the token
//! in `target/ce-ade-dev.json`. Release builds keep the command registered and
//! reject every push, and they do not listen.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::Path;
#[cfg(debug_assertions)]
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{Emitter, Listener};

const FEEDBACK_PORT: u16 = 1422;
const MAX_SNAPSHOT_BYTES: usize = 512 * 1024;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
const EMPTY_BODY: &str = r#"{"ready":false}"#;

static BOUND: AtomicBool = AtomicBool::new(false);

pub struct DevFeedback {
    enabled: bool,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    app: Option<tauri::AppHandle>,
    body: Mutex<String>,
    version: AtomicU64,
    last_ui_at: Mutex<Option<Instant>>,
    notify: (Mutex<u64>, Condvar),
}

impl DevFeedback {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn enabled() -> Self {
        Self {
            enabled: true,
            app: None,
            body: Mutex::new(EMPTY_BODY.to_string()),
            version: AtomicU64::new(0),
            last_ui_at: Mutex::new(None),
            notify: (Mutex::new(0), Condvar::new()),
        }
    }

    #[cfg(debug_assertions)]
    pub fn enabled_with_app(app: tauri::AppHandle) -> Self {
        Self {
            enabled: true,
            app: Some(app),
            body: Mutex::new(EMPTY_BODY.to_string()),
            version: AtomicU64::new(0),
            last_ui_at: Mutex::new(None),
            notify: (Mutex::new(0), Condvar::new()),
        }
    }

    #[cfg_attr(debug_assertions, allow(dead_code))]
    pub fn disabled() -> Self {
        Self {
            enabled: false,
            app: None,
            body: Mutex::new(EMPTY_BODY.to_string()),
            version: AtomicU64::new(0),
            last_ui_at: Mutex::new(None),
            notify: (Mutex::new(0), Condvar::new()),
        }
    }

    pub fn store(&self, mut snapshot: Value) -> Result<(), String> {
        if !self.accepts() {
            return Err("Dev feedback is unavailable in this build.".into());
        }
        if !snapshot.is_object() {
            return Err("Dev feedback snapshot must be a JSON object.".into());
        }
        let has_ui = snapshot
            .get("ui")
            .and_then(Value::as_array)
            .is_some_and(|items| !items.is_empty());
        scrub(&mut snapshot);
        let body = serde_json::to_string(&snapshot).map_err(|error| error.to_string())?;
        if body.len() > MAX_SNAPSHOT_BYTES {
            return Err("Dev feedback snapshot is too large.".into());
        }
        *self.lock() = body;
        if has_ui {
            *self
                .last_ui_at
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Instant::now());
        }
        let version = self.version.fetch_add(1, Ordering::SeqCst) + 1;
        let (lock, cvar) = &self.notify;
        *lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = version;
        cvar.notify_all();
        Ok(())
    }

    fn refresh_ui_if_stale(&self) {
        #[cfg(debug_assertions)]
        {
            let Some(app) = &self.app else {
                return;
            };
            let fresh = self
                .last_ui_at
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .is_some_and(|at| at.elapsed() < Duration::from_millis(1000));
            if fresh {
                return;
            }
            let target = self.version.load(Ordering::SeqCst);
            if app.emit("dev-feedback-request", ()).is_err() {
                return;
            }
            let (lock, cvar) = &self.notify;
            let guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let _ = cvar.wait_timeout_while(guard, Duration::from_millis(600), |version| {
                *version == target
            });
        }
    }

    pub fn current(&self) -> String {
        self.lock().clone()
    }

    fn accepts(&self) -> bool {
        #[cfg(debug_assertions)]
        {
            self.enabled
        }
        #[cfg(not(debug_assertions))]
        {
            let _ = self.enabled;
            false
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, String> {
        self.body
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(debug_assertions)]
pub fn port_file_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!("{}.json", crate::dev_pair::profile()))
}

/// Removes the port file when this process wrote it.
#[cfg(debug_assertions)]
pub fn clear_port_file() {
    let path = port_file_path();
    let Ok(bytes) = std::fs::read(&path) else {
        return;
    };
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        let _ = std::fs::remove_file(&path);
        return;
    };
    let own_pid = u64::from(std::process::id());
    if value.get("pid").and_then(Value::as_u64) == Some(own_pid) {
        let _ = std::fs::remove_file(&path);
    }
}

pub fn start(feedback: Arc<DevFeedback>) -> Result<(), String> {
    #[cfg(not(debug_assertions))]
    {
        let _ = feedback;
        return Ok(());
    }
    #[cfg(debug_assertions)]
    {
        bind_and_serve(feedback)
    }
}

/// True only for a debug build launched with `CE_GIT_DEV_FEEDBACK_PROBE`.
#[tauri::command]
pub fn dev_feedback_probe() -> bool {
    #[cfg(debug_assertions)]
    {
        std::env::var_os("CE_GIT_DEV_FEEDBACK_PROBE").is_some()
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[tauri::command]
pub async fn dev_feedback_push(
    feedback: tauri::State<'_, Arc<DevFeedback>>,
    snapshot: Value,
) -> Result<(), String> {
    let feedback = Arc::clone(&feedback);
    tauri::async_runtime::spawn_blocking(move || feedback.store(snapshot))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(debug_assertions)]
fn bind_and_serve(feedback: Arc<DevFeedback>) -> Result<(), String> {
    let token = random_token();
    let port = crate::dev_pair::role().map_or(FEEDBACK_PORT, |r| r.feedback_port());
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
        .map_err(|error| format!("Could not bind dev feedback port {port}: {error}"))?;
    write_port_file(&port_file_path(), port, &token, std::process::id())?;
    BOUND.store(true, Ordering::SeqCst);
    std::thread::Builder::new()
        .name("ce-ade-dev-feedback".into())
        .spawn(move || accept_loop(listener, feedback, token))
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(debug_assertions)]
fn accept_loop(listener: TcpListener, feedback: Arc<DevFeedback>, token: String) {
    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        let feedback = Arc::clone(&feedback);
        let token = token.clone();
        let _ = std::thread::Builder::new()
            .name("ce-ade-dev-feedback-conn".into())
            .spawn(move || {
                let _ = serve_client(stream, &feedback, &token);
            });
    }
}

fn serve_client(mut stream: TcpStream, feedback: &DevFeedback, token: &str) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let loopback = stream
        .peer_addr()
        .map(|addr| addr.ip().is_loopback())
        .unwrap_or(false);
    if !loopback {
        return write_json(&mut stream, 403, r#"{"error":"forbidden"}"#);
    }
    let raw = read_headers(&mut stream)?;
    let (status, body) = route(&raw, feedback, token);
    write_json(&mut stream, status, &body)
}

fn read_headers(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        if buf.len() > MAX_REQUEST_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
        let read = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        buf.extend_from_slice(&chunk[..read]);
        if buf.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
    }
    String::from_utf8(buf)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
}

fn route(raw: &str, feedback: &DevFeedback, token: &str) -> (u16, String) {
    let mut lines = raw.split("\r\n");
    let Some(request) = lines.next() else {
        return (400, r#"{"error":"bad request"}"#.into());
    };
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let uri = parts.next().unwrap_or("");
    let (path, query) = uri.split_once('?').unwrap_or((uri, ""));
    let view = path == "/view" && matches!(method, "GET" | "POST");
    let pick = method == "POST" && path == "/pick-component";
    let reveal = method == "POST" && path == "/reveal";
    if !view && !pick && !reveal && method != "GET" {
        return (405, r#"{"error":"method not allowed"}"#.into());
    }
    if !view && !pick && !reveal && path != "/feedback" && path != "/screenshot" {
        return (404, r#"{"error":"not found"}"#.into());
    }
    let mut authorization = "";
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("authorization") {
            authorization = value.trim();
        }
    }
    if !bearer_matches(authorization, token) {
        return (401, r#"{"error":"unauthorized"}"#.into());
    }
    if view {
        return request_view(feedback, query, method == "POST");
    }
    if reveal {
        let Some(window) = feedback.app.as_ref().and_then(crate::windows::target) else {
            return (503, "null".into());
        };
        return match crate::reveal_main(&window) {
            Ok(()) => (200, "true".into()),
            Err(_) => (503, "null".into()),
        };
    }
    if pick {
        return request_component(feedback);
    }
    if path == "/screenshot" {
        use tauri::Manager;
        let Some(view) = feedback.app.as_ref().and_then(|app| crate::windows::target(app).and_then(|w| app.get_webview(w.label()))) else {
            return (503, r#"{"error":"The main webview is unavailable."}"#.into());
        };
        return match crate::browser::capture_image(&view, "png", 100, false) {
            Ok(data) => (200, serde_json::json!({ "data": data }).to_string()),
            Err(error) => (503, serde_json::json!({ "error": error }).to_string()),
        };
    }
    feedback.refresh_ui_if_stale();
    (200, feedback.current())
}

// A fresh viewport check must come from the same main webview we capture.
// GET only inspects. Only the separate dev navigation command sends POST.
fn request_view(feedback: &DevFeedback, query: &str, navigate: bool) -> (u16, String) {
    let Some(app) = feedback.app.as_ref() else {
        return (503, r#"{"error":"The debug app is unavailable."}"#.into());
    };
    let Some(window) = crate::windows::target(app) else {
        return (503, r#"{"error":"The main window is unavailable."}"#.into());
    };
    let reply = format!("dev-view-{}", uuid::Uuid::new_v4());
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let listener = app.listen(reply.clone(), move |event| {
        let _ = tx.try_send(event.payload().to_owned());
    });
    let payload = serde_json::json!({ "reply": reply, "query": query, "navigate": navigate });
    let answer = window.emit_to(window.label(), "dev-view", payload).ok()
        .and_then(|_| rx.recv_timeout(Duration::from_secs(5)).ok());
    app.unlisten(listener);
    let Some(mut result) = answer.filter(|s| s.len() <= MAX_SNAPSHOT_BYTES)
        .and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return (503, r#"{"error":"The debug workbench did not respond. Check app_status."}"#.into());
    };
    scrub(&mut result);
    (if result["error"].is_string() { 400 } else { 200 }, result.to_string())
}

// One short-lived reply listener per request. Never accept a script or a
// selector from the caller. Only a click in the debug window supplies data.
fn request_component(feedback: &DevFeedback) -> (u16, String) {
    let Some(app) = feedback.app.as_ref() else {
        return (503, "null".into());
    };
    let Some(window) = crate::windows::target(app) else {
        return (503, "null".into());
    };
    if crate::reveal_main(&window).is_err() {
        return (503, "null".into());
    }
    let reply = format!("component-picked-{}", uuid::Uuid::new_v4());
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let listener = app.listen(reply.clone(), move |event| {
        let _ = tx.try_send(event.payload().to_owned());
    });
    let result = window.emit_to(window.label(), "pick-component", reply).ok()
        .and_then(|_| rx.recv_timeout(Duration::from_secs(62)).ok());
    app.unlisten(listener);
    result.map_or((503, "null".into()), |body| (200, body))
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct ComponentSelection {
    element: String,
    components: Vec<String>,
    source: Option<String>,
}

#[tauri::command]
pub async fn pick_dev_component(
    project: String,
    window: tauri::Window,
) -> Result<Option<ComponentSelection>, String> {
    let unavailable = "Start Run Dev in the ce-ade checkout with a visible, up-to-date debug window.";
    let path = Path::new(&project).join("desktop/src-tauri/target/ce-ade-dev.json");
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(path))
        .await.map_err(|_| unavailable)?.map_err(|_| unavailable)?;
    let config: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable)?;
    let port = config["port"].as_u64().ok_or(unavailable)?;
    if port != u64::from(FEEDBACK_PORT) {
        return Err(unavailable.into());
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(65))
        .build().map_err(|_| unavailable)?;
    let response = client.post(format!("http://127.0.0.1:{port}/pick-component"))
        .bearer_auth(config["token"].as_str().ok_or(unavailable)?)
        .send().await.and_then(|r| r.error_for_status()).map_err(|_| unavailable)?;
    if response.content_length().is_none_or(|len| len > 8192) {
        return Err(unavailable.into());
    }
    let selection = response.json().await.map_err(|_| unavailable)?;
    let _ = window.set_focus();
    Ok(selection)
}

fn bearer_matches(value: &str, token: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    let presented = rest.trim();
    if presented.len() != token.len() {
        return false;
    }
    let diff = presented
        .bytes()
        .zip(token.bytes())
        .fold(0u8, |diff, (left, right)| diff | (left ^ right));
    diff == 0
}

fn write_json(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn write_port_file(path: &Path, port: u16, token: &str, pid: u32) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let payload = serde_json::json!({
        "port": port,
        "token": token,
        "pid": pid,
    });
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|error| error.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|error| error.to_string())?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn scrub(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if is_secret_key(key) {
                    *child = Value::String("[redacted]".into());
                } else {
                    scrub(child);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                scrub(item);
            }
        }
        _ => {}
    }
}

fn is_secret_key(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "key"
            | "apikey"
            | "api_key"
            | "token"
            | "authorization"
            | "password"
            | "secret"
            | "openai_api_key"
    )
}

#[cfg(debug_assertions)]
fn random_token() -> String {
    let mut bytes = [0u8; 32];
    fill_random(&mut bytes);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

#[cfg(all(debug_assertions, windows))]
fn fill_random(buf: &mut [u8]) {
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
    }
    let Ok(len) = u32::try_from(buf.len()) else {
        fallback_random(buf);
        return;
    };
    let filled = unsafe { SystemFunction036(buf.as_mut_ptr(), len) };
    if filled == 0 {
        fallback_random(buf);
    }
}

#[cfg(all(debug_assertions, unix))]
fn fill_random(buf: &mut [u8]) {
    use std::fs::File;
    if File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(buf))
        .is_err()
    {
        fallback_random(buf);
    }
}

#[cfg(debug_assertions)]
fn fallback_random(buf: &mut [u8]) {
    let mut state = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0)
        ^ u128::from(std::process::id()) << 32;
    for byte in buf {
        state = state.wrapping_mul(0x9E37_79B9_7F4A_7C15).wrapping_add(1);
        *byte = (state >> 33) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::SocketAddr;

    #[test]
    fn disabled_feedback_rejects_snapshots() {
        let feedback = DevFeedback::disabled();
        let error = feedback.store(json!({"title": "ce-ade"})).unwrap_err();
        assert!(error.contains("unavailable"));
        assert_eq!(feedback.current(), EMPTY_BODY);
    }

    #[test]
    fn scrub_replaces_secret_fields() {
        let feedback = DevFeedback::enabled();
        #[cfg(not(debug_assertions))]
        {
            let _ = feedback;
        }
        #[cfg(debug_assertions)]
        {
            feedback
                .store(json!({
                    "title": "ce-ade",
                    "key": "hidden-value",
                    "workspace": { "apiKey": "hidden-value", "name": "repo" }
                }))
                .unwrap();
            let stored: Value = serde_json::from_str(&feedback.current()).unwrap();
            assert_eq!(stored["key"], "[redacted]");
            assert_eq!(stored["workspace"]["apiKey"], "[redacted]");
            assert_eq!(stored["workspace"]["name"], "repo");
        }
    }

    #[cfg(all(windows, debug_assertions))]
    #[test]
    #[ignore = "runs an isolated WebView2 event loop"]
    fn hidden_webview_png() {
        use base64::Engine;
        use tauri::Manager;

        let mut context = tauri::generate_context!();
        context.config_mut().build.dev_url = None;
        context.config_mut().app.windows.clear();
        let (tx, rx) = std::sync::mpsc::channel();
        let app = tauri::Builder::default()
            .any_thread()
            .register_uri_scheme_protocol("fixture", |_, _| {
                tauri::http::Response::builder()
                    .header("Content-Type", "text/html")
                    .body(b"<!doctype html><body style='background:#123456'>".to_vec())
                    .unwrap()
            })
            .setup(move |app| {
                let (loaded, ready) = std::sync::mpsc::channel();
                let url = tauri::WebviewUrl::CustomProtocol("fixture://localhost/".parse()?);
                tauri::WebviewWindowBuilder::new(app, "main", url)
                    .visible(false)
                    .focused(false)
                    .data_directory(port_file_path().with_file_name("hidden-png-test"))
                    .on_page_load(move |_, payload| {
                        if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                            let _ = loaded.send(());
                        }
                    })
                    .build()?;
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let feedback = DevFeedback::enabled_with_app(handle.clone());
                    if ready.recv_timeout(Duration::from_secs(15)).is_ok() {
                        let result = route(
                            "GET /screenshot HTTP/1.1\r\nAuthorization: Bearer test\r\n\r\n",
                            &feedback,
                            "test",
                        );
                        let window = handle.get_webview_window("main").unwrap();
                        let visible = window.is_visible().unwrap();
                        tx.send((result, visible)).unwrap();
                    }
                    handle.exit(0);
                });
                Ok(())
            })
            .build(context)
            .unwrap();
        app.run_return(|_, _| {});
        let ((status, body), visible) = rx.recv().unwrap();
        assert!(!visible);
        assert_eq!(status, 200, "{body}");
        let response: Value = serde_json::from_str(&body).unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(response["data"].as_str().unwrap())
            .unwrap();
        let image = tauri::image::Image::from_bytes(&bytes).unwrap();
        assert_eq!(&image.rgba()[..4], &[18, 52, 86, 255]);
    }

    #[test]
    fn route_requires_the_bearer_token() {
        let picker = DevFeedback::enabled();
        for method in ["GET", "POST"] {
            let request = format!("{method} /view?panel=connect HTTP/1.1\r\n");
            assert_eq!(route(&format!("{request}\r\n"), &picker, "secret").0, 401);
            assert_eq!(route(&format!("{request}Authorization: Bearer secret\r\n\r\n"), &picker, "secret").0, 503);
        }
        assert_eq!(route("POST /reveal HTTP/1.1\r\n\r\n", &picker, "secret").0, 401);
        assert_eq!(route("POST /reveal HTTP/1.1\r\nAuthorization: Bearer secret\r\n\r\n", &picker, "secret").0, 503);
        assert_eq!(route("POST /pick-component HTTP/1.1\r\n\r\n", &picker, "secret").0, 401);
        assert_eq!(route("POST /pick-component HTTP/1.1\r\nAuthorization: Bearer secret\r\n\r\n", &picker, "secret").0, 503);
        let (status, _) = route(
            "GET /screenshot HTTP/1.1\r\n\r\n",
            &DevFeedback::enabled(),
            "secret-token",
        );
        assert_eq!(status, 401);
        let feedback = DevFeedback::enabled();
        let (status, _) = route("GET /feedback HTTP/1.1\r\n\r\n", &feedback, "secret-token");
        assert_eq!(status, 401);
        let (status, _) = route(
            "GET /feedback HTTP/1.1\r\nAuthorization: Bearer wrong-token\r\n\r\n",
            &feedback,
            "secret-token",
        );
        assert_eq!(status, 401);
        let (status, body) = route(
            "GET /feedback HTTP/1.1\r\nAuthorization: Bearer secret-token\r\n\r\n",
            &feedback,
            "secret-token",
        );
        assert_eq!(status, 200);
        assert_eq!(body, EMPTY_BODY);
    }

    #[test]
    fn route_rejects_other_paths_and_methods() {
        let feedback = DevFeedback::enabled();
        let (status, _) = route(
            "POST /feedback HTTP/1.1\r\nAuthorization: Bearer secret-token\r\n\r\n",
            &feedback,
            "secret-token",
        );
        assert_eq!(status, 405);
        let (status, _) = route(
            "GET /snapshot HTTP/1.1\r\nAuthorization: Bearer secret-token\r\n\r\n",
            &feedback,
            "secret-token",
        );
        assert_eq!(status, 404);
    }

    #[test]
    fn serve_client_returns_the_stored_snapshot() {
        let feedback = DevFeedback::enabled();
        #[cfg(debug_assertions)]
        feedback
            .store(json!({"ready": true, "title": "ce-ade"}))
            .unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            serve_client(stream, &feedback, "secret-token").unwrap();
        });
        let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
        stream
            .write_all(
                b"GET /feedback HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret-token\r\nConnection: close\r\n\r\n",
            )
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert!(response.contains("200 OK"), "{response}");
        #[cfg(debug_assertions)]
        assert!(response.contains("\"title\":\"ce-ade\""), "{response}");
        server.join().unwrap();
    }

    #[test]
    fn port_file_round_trip() {
        let dir = std::env::temp_dir().join(format!("ce-ade-dev-feedback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{}.json", crate::dev_pair::profile()));
        write_port_file(&path, FEEDBACK_PORT, "abc", 42).unwrap();
        let stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(stored["port"], FEEDBACK_PORT);
        assert_eq!(stored["token"], "abc");
        assert_eq!(stored["pid"], 42);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn listener_flag_starts_clear() {
        assert!(!BOUND.load(Ordering::SeqCst));
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn start_does_not_open_a_port() {
        let feedback = Arc::new(DevFeedback::enabled());
        let error = feedback.store(json!({"title": "ce-ade"})).unwrap_err();
        assert!(error.contains("unavailable"));
        start(Arc::clone(&feedback)).unwrap();
        assert!(!BOUND.load(Ordering::SeqCst));
    }
}
