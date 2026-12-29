//! In-editor browser tabs, and the loopback bridge the agent uses to open them.
//!
//! Child webviews load http(s) pages inside the editor. A page in one of those
//! webviews is a remote origin, so the app's command capability does not apply
//! to it. Navigation back into the app itself is refused as well.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::webview::{
    Color, NewWindowFeatures, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse,
    WebviewBuilder, WebviewWindowBuilder,
};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};
use url::Url;

use crate::app_settings::{McpPair, McpServer, state_folder};

#[cfg(windows)]
#[path = "browser_media.rs"]
pub(crate) mod media;

#[path = "browser_downloads.rs"]
mod downloads;

pub const MCP_FLAG: &str = "--ce-ade-browser-mcp";
pub const SERVER_NAME: &str = "ce-ade-browser";
const ASK_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONNECTIONS: usize = 16;
const MAX_BODY: usize = 256 * 1024;
const APP_PORTS: [u16; 2] = [1421, 1421];

#[derive(Clone, Debug, Default)]
struct PageLoadState {
    loading: bool,
    target_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabSnapshot {
    #[serde(default)]
    pub project_id: Option<String>,
    pub project: String,
    pub key: String,
    pub url: String,
    pub title: String,
    pub active: bool,
}

struct Browser {
    app: AppHandle,
    token: String,
    directory: PathBuf,
    waiters: Mutex<HashMap<String, Sender<Result<Value, String>>>>,
    pages: Mutex<HashMap<String, PageLoadState>>,
    tabs: Mutex<HashMap<String, Vec<BrowserTabSnapshot>>>,
}

fn host() -> &'static Mutex<Option<Arc<Browser>>> {
    static HOST: OnceLock<Mutex<Option<Arc<Browser>>>> = OnceLock::new();
    HOST.get_or_init(|| Mutex::new(None))
}

fn current() -> Result<Arc<Browser>, String> {
    host()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
        .ok_or_else(|| "The browser bridge is not running.".to_string())
}

pub fn install(app: &AppHandle) {
    let browser = Arc::new(Browser {
        app: app.clone(),
        token: random_token(),
        directory: state_folder().join("browsers"),
        waiters: Mutex::new(HashMap::new()),
        pages: Mutex::new(HashMap::new()),
        tabs: Mutex::new(HashMap::new()),
    });
    *host()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Arc::clone(&browser));
    if let Err(error) = browser.serve() {
        eprintln!("ce-ade browser bridge did not start: {error}");
    }
}

pub fn shutdown() {
    let Some(browser) = current().ok() else {
        return;
    };
    let _ = std::fs::remove_file(browser.endpoint_path());
}

/// The stdio MCP server the agent service starts so an agent can open editor browser tabs.
pub fn agent_server(project: &str) -> Result<McpServer, String> {
    Ok(McpServer {
        id: SERVER_NAME.to_string(),
        name: SERVER_NAME.to_string(),
        enabled: true,
        transport: "stdio".to_string(),
        command: executable()?,
        args: vec![MCP_FLAG.to_string()],
        env: vec![McpPair {
            name: "CE_ADE_PROJECT".into(),
            value: project.into(),
        }],
        ..McpServer::default()
    })
}

/// User servers keep their names. This server always replaces one with the same name.
pub fn install_server(project: &str, mut servers: Vec<McpServer>) -> Result<Vec<McpServer>, String> {
    servers.retain(|server| !server.name.eq_ignore_ascii_case(SERVER_NAME));
    servers.push(agent_server(project)?);
    Ok(servers)
}

fn executable() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|error| error.to_string())?;
    let text = path.display().to_string();
    Ok(text.strip_prefix(r"\\?\").unwrap_or(&text).to_string())
}

#[tauri::command]
pub async fn browser_open(
    window: tauri::Window,
    app: AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        open_webview(&app, window.label(), &label, &url, x, y, width, height)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_layout(
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        layout_webview(&app, &label, x, y, width, height, visible)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, label: String, url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || navigate_webview(&app, &label, &url))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum ClearTarget {
    Cache,
    Site,
    MediaPermissions,
}

#[tauri::command]
pub async fn browser_clear_data(
    app: AppHandle,
    label: String,
    target: ClearTarget,
    url: String,
) -> Result<(), String> {
    let label = require_label(&label)?;
    tauri::async_runtime::spawn_blocking(move || {
        let page = app.get_webview(&label).ok_or("Browser tab closed.")?;
        clear_data(&page, target, &url)?;
        reload_webview(&app, &label)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
pub(crate) fn clear_data(page: &tauri::Webview, target: ClearTarget, url: &str) -> Result<(), String> {
    let current = page.url().map_err(|e| e.to_string())?;
    public_page_url(current.as_str())?;
    let expected = Url::parse(&public_page_url(url)?).map_err(|e| e.to_string())?;
    if current.origin() != expected.origin() {
        return Err("The site changed. Wait for navigation to finish and try again.".into());
    }
    match target {
        ClearTarget::Cache => {
            protocol(page, "Network.clearBrowserCache", "{}".into())?;
        }
        ClearTarget::Site => {
            let origin = current.origin().ascii_serialization();
            protocol(page, "Storage.clearDataForOrigin", json!({
                "origin": origin, "storageTypes": "all"
            }).to_string())?;
            // Session storage belongs to this tab's browsing context.
            protocol(page, "DOMStorage.clear", json!({
                "storageId": {"securityOrigin": origin, "isLocalStorage": false}
            }).to_string())?;
        }
        ClearTarget::MediaPermissions => {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
            };
            let origin = current.origin().ascii_serialization();
            for kind in [
                COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            ] {
                set_media_permission(page, &origin, kind, COREWEBVIEW2_PERMISSION_STATE_DEFAULT)?;
            }
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn clear_data(_: &tauri::Webview, _: ClearTarget, _: &str) -> Result<(), String> {
    Err("Clearing browser data requires WebView2 on Windows.".into())
}

#[cfg(windows)]
pub(crate) fn set_media_permission(
    page: &tauri::Webview,
    origin: &str,
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND,
    state: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE,
) -> Result<(), String> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{ICoreWebView2_13, ICoreWebView2Profile4},
        SetPermissionStateCompletedHandler,
    };
    use windows_core::{HSTRING, Interface};

    let origin = HSTRING::from(origin);
    let (tx, rx) = mpsc::channel();
    page.with_webview(move |platform| {
        let report = tx.clone();
        let handler = SetPermissionStateCompletedHandler::create(Box::new(move |status| {
            let _ = report.send(status.map_err(|error| error.to_string()));
            Ok(())
        }));
        let started = (|| unsafe {
            let core: ICoreWebView2_13 = platform.controller().CoreWebView2()?.cast()?;
            let profile: ICoreWebView2Profile4 = core.Profile()?.cast()?;
            profile.SetPermissionState(kind, &origin, state, &handler)
        })();
        if let Err(error) = started {
            let _ = tx.send(Err(error.to_string()));
        }
    })
    .map_err(|error| error.to_string())?;
    rx.recv_timeout(Duration::from_secs(12))
        .map_err(|_| "The browser did not finish updating site permissions.".to_string())?
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, label: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || reload_webview(&app, &label))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_zoom(app: AppHandle, label: String, zoom: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || zoom_webview(&app, &label, zoom))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, label: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || close_webview(&app, &label))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn browser_reply(
    id: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<(), String> {
    let browser = current()?;
    let outcome = match error.filter(|message| !message.is_empty()) {
        Some(message) => Err(message),
        None => Ok(result.unwrap_or_else(|| json!({}))),
    };
    let sender = browser
        .waiters
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&id);
    if let Some(sender) = sender {
        let _ = sender.send(outcome);
    }
    Ok(())
}

#[tauri::command]
pub fn browser_open_external(url: String) -> Result<(), String> {
    let page = public_page_url(&url)?;
    crate::files::open_validated_page(&page)
}

#[tauri::command]
pub async fn browser_devtools(app: AppHandle, label: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_devtools(&app, &label))
        .await
        .map_err(|error| error.to_string())?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserReference {
    url: String,
    text: String,
}

#[tauri::command]
pub async fn browser_reference(app: AppHandle, window: tauri::Window, label: String, url: String) -> Result<BrowserReference, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let page = app.get_webview(&require_label(&label)?).ok_or("Browser tab closed.")?;
        let expected = public_page_url(&url)?;
        if page.window().label() != window.label() || webview_url(&page).as_ref() != Some(&expected) {
            return Err("Browser page changed. Drag the tab again.".into());
        }
        let result = eval_page(&app, &label,
            r#"JSON.stringify({url: location.href, text: (document.body?.innerText || "").slice(0, 78000)})"#,
            Duration::from_secs(5))?;
        if result["url"].as_str() != Some(expected.as_str()) || webview_url(&page).as_ref() != Some(&expected) {
            return Err("Browser page changed. Drag the tab again.".into());
        }
        let text = result["text"].as_str().ok_or("Could not read page text.")?;
        Ok(BrowserReference { url: expected, text: text.chars().take(78000).collect() })
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_pick(app: AppHandle, label: String, screenshot: Option<bool>, full: Option<bool>) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut picked = pick_element(&app, &label, screenshot == Some(true) && full != Some(true))?;
        if let Some(element) = picked.as_mut() {
            // Never trust an image supplied by page JavaScript.
            element.as_object_mut().ok_or("Invalid selection.")?.remove("image");
            if screenshot == Some(true) {
                let page = app.get_webview(&require_label(&label)?).ok_or("Browser tab closed.")?;
                if webview_url(&page).as_deref() != element["url"].as_str() {
                    return Err("Page changed during selection. Please pick again.".into());
                }
                element["image"] = Value::String(capture_image(&page, "png", 100, false)?);
            }
        }
        Ok(picked)
    })
        .await
        .map_err(|error| error.to_string())?
}

pub fn release_window(label: &str) {
    if let Ok(browser) = current() {
        browser.tabs.lock().unwrap_or_else(|e| e.into_inner()).remove(label);
    }
}

pub fn open_tab_snapshots(project: &str) -> Vec<BrowserTabSnapshot> {
    let Ok(browser) = current() else {
        return Vec::new();
    };
    browser
        .tabs
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .values().flatten()
        .filter(|tab| crate::project_ade::project_key(&tab.project) == crate::project_ade::project_key(project)
            && tab.project_id.as_ref().is_none_or(|id| *id == crate::project_identity::owner(project)))
        .cloned()
        .collect()
}

#[tauri::command]
pub fn browser_sync_tabs(window: tauri::Window, tabs: Vec<BrowserTabSnapshot>) -> Result<(), String> {
    let browser = current()?;
    browser.tabs.lock().unwrap_or_else(|e| e.into_inner()).insert(window.label().into(), tabs);
    Ok(())
}

#[tauri::command]
pub async fn browser_pick_cancel(app: AppHandle, label: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let script = format!("{PAGE_SCRIPT}\nceAdeCancelPick();\n");
        let _ = eval_page(&app, &label, &script, Duration::from_secs(2));
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn open_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

// Tauri installs a document keydown listener that invokes a local-only command.
// Leave the native accelerator's default action intact on remote pages.
pub(crate) const REMOTE_DEVTOOLS_SHORTCUT: &str = r#"
window.addEventListener('keydown', event => {
  if (event.code === 'KeyI' && (event.ctrlKey && event.shiftKey || event.metaKey && event.altKey)) {
    event.stopPropagation();
  }
}, true);
"#;

fn open_webview(
    app: &AppHandle,
    parent: &str,
    label: &str,
    url: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let _guard = open_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let label = require_label(label)?;
    let page = public_page_url(url)?;
    let (x, y, width, height) = finite_box(x, y, width, height)?;
    if reuse_webview(app, &label, &page, x, y, width, height)? {
        return Ok(());
    }
    let window = app
        .get_window(parent)
        .ok_or_else(|| "The window is not open.".to_string())?;
    let parsed = Url::parse(&page).map_err(|_| "That address cannot be opened.".to_string())?;
    mark_page_loading(&label, Some(&page));
const INIT_SCRIPT: &str = r#"
(() => {
  if (window.__ceAdeHooked) return;
  window.__ceAdeHooked = true;
  const logs = (window.__ceAdeLogs = window.__ceAdeLogs || []);
  const net = (window.__ceAdeNetwork = window.__ceAdeNetwork || []);
  const pushLog = (level, args) => {
    try {
      const text = [...args].map((item) => {
        if (typeof item === "string") return item;
        if (item instanceof Error) return item.stack || item.message || String(item);
        try { return JSON.stringify(item); } catch { return String(item); }
      }).join(" ").slice(0, 1500);
      logs.push({ level, text, time: Date.now() });
      if (logs.length > 200) logs.splice(0, logs.length - 200);
    } catch {}
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const orig = console[level];
    if (typeof orig === "function") {
      console[level] = function (...args) {
        pushLog(level, args);
        return orig.apply(this, args);
      };
    }
  }
  window.addEventListener("error", (event) => {
    const target = event && event.target;
    if (target && target !== window && target.tagName) {
      const url = target.src || target.href || "";
      if (url) pushLog("error", [`Failed to load ${String(target.tagName).toLowerCase()}: ${String(url).slice(0, 500)}`]);
      return;
    }
    pushLog("error", [event && (event.message || event.error) || "Uncaught error"]);
  }, true);
  window.addEventListener("unhandledrejection", (event) => {
    pushLog("error", ["Unhandled promise rejection:", event ? event.reason : ""]);
  });
  const pushNet = (entry) => {
    try {
      net.push(entry);
      if (net.length > 100) net.splice(0, net.length - 100);
    } catch {}
  };
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      const started = Date.now();
      const method = (init && init.method) || (input && typeof input === "object" && input.method) || "GET";
      const url = typeof input === "string" ? input : (input && input.url) || "";
      return origFetch.apply(this, arguments).then(
        (resp) => {
          pushNet({ method: String(method).toUpperCase(), url: String(url).slice(0, 500), status: resp.status, statusText: resp.ok ? undefined : String(resp.statusText || "").slice(0, 120), ok: resp.ok, durationMs: Date.now() - started, time: started });
          return resp;
        },
        (err) => {
          pushNet({ method: String(method).toUpperCase(), url: String(url).slice(0, 500), status: 0, ok: false, durationMs: Date.now() - started, error: err && err.message ? String(err.message) : String(err), time: started });
          throw err;
        }
      );
    };
  }
  if (typeof XMLHttpRequest === "function") {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__ceAdeReq = { method: String(method || "GET").toUpperCase(), url: String(url || "").slice(0, 500) };
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const meta = this.__ceAdeReq;
      const started = Date.now();
      if (meta) {
        this.addEventListener("loadend", () => {
          pushNet({ method: meta.method, url: meta.url, status: this.status, ok: this.status >= 200 && this.status < 400, durationMs: Date.now() - started, time: started });
        }, { once: true });
      }
      return origSend.apply(this, arguments);
    };
  }
})();
"#;

    let app_for_page = app.clone();
    let label_for_page = label.clone();
    let app_for_title = app.clone();
    let label_for_title = label.clone();
    let app_for_popup = app.clone();
    let owner = label.clone();
    let download = downloads::handler(app, &label);
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed))
        .initialization_script(REMOTE_DEVTOOLS_SHORTCUT)
        .devtools(true)
        .focused(false)
        .background_color(Color(24, 24, 27, 255))
        .initialization_script(INIT_SCRIPT)
        .on_navigation(|target| public_page_url(target.as_str()).is_ok())
        .on_new_window(move |target, features| {
            open_popup(&app_for_popup, &owner, target, features)
        })
        .on_page_load(move |webview, payload| {
            let loading = payload.event() != PageLoadEvent::Finished;
            if let Ok(browser) = current() {
                let mut pages = browser
                    .pages
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let entry = pages.entry(label_for_page.clone()).or_default();
                entry.loading = loading;
                if !loading {
                    entry.target_url = None;
                }
            }
            if loading {
                return;
            }
            crate::browser_devtools::refresh_preview(webview.clone());
            emit_browser_location(&app_for_page, &label_for_page, payload.url().as_str());
        })
        .on_document_title_changed(move |_webview, title| {
            let title = clean_title(&title);
            if title.is_empty() {
                return;
            }
            let _ = app_for_title.emit(
                "browser-title",
                json!({ "label": label_for_title, "title": title }),
            );
        })
        .on_download(move |_, event| download(event))
        .on_permission_request(|_, kind| browser_permission(kind));
    let (builder, profile) = crate::browser_devtools::configure(app, builder)?;
    match window.add_child(
        builder,
        LogicalPosition::new(x, y),
        LogicalSize::new(width, height),
    ) {
        Ok(webview) => {
            crate::browser_devtools::register(label, profile);
            #[cfg(windows)]
            {
                media::install(&webview);
                install_workbench_shortcuts(&webview, None);
                watch_in_document_navigation(&webview);
            }
            #[cfg(not(windows))]
            let _ = webview;
            Ok(())
        }
        Err(error) => {
            let message = error.to_string();
            if message.contains("already exists")
                && reuse_webview(app, &label, &page, x, y, width, height)?
            {
                return Ok(());
            }
            Err(message)
        }
    }
}

fn emit_browser_location(app: &AppHandle, label: &str, url: &str) {
    if let Ok(page) = public_page_url(url) {
        let _ = app.emit("browser-location", json!({ "label": label, "url": page }));
    }
}

#[cfg(any(windows, test))]
fn inspector_zoom_step(key: u32) -> Option<i8> {
    match key {
        0xBB | 0x6B => Some(1),  // Plus or numpad add
        0xBD | 0x6D => Some(-1), // Minus or numpad subtract
        0x30 | 0x60 => Some(0),  // Zero or numpad zero
        _ => None,
    }
}

// WebView2 handles these keys before the workbench can see them, including in frames.
#[cfg(windows)]
pub(crate) fn install_workbench_shortcuts(webview: &tauri::Webview, inspector_for: Option<&str>) {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, Microsoft::Web::WebView2::Win32::COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
    };

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetKeyState(key: i32) -> i16;
    }

    let app = webview.app_handle().clone();
    let parent = webview.window().label().to_owned();
    let inspector = inspector_for.is_some();
    let page_label = inspector_for.unwrap_or(webview.label()).to_owned();
    let _ = webview.with_webview(move |platform| unsafe {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut key = 0;
            args.VirtualKey(&mut key)?;
            const VK_SHIFT: i32 = 0x10;
            const VK_CONTROL: i32 = 0x11;
            const VK_MENU: i32 = 0x12;
            let ctrl = GetKeyState(VK_CONTROL) < 0;
            let shift = GetKeyState(VK_SHIFT) < 0;
            let new_tab = key == u32::from(b'N');
            let tools = key == 0x7B || (key == u32::from(b'I') && ctrl && shift);
            let zoom = inspector_zoom_step(key).filter(|step| inspector && ctrl && (!shift || *step == 1));
            let workbench = !inspector && ctrl && shift == new_tab && (new_tab || key == u32::from(b'P'));
            if !tools && zoom.is_none() && !workbench {
                return Ok(());
            }
            let mut kind = Default::default();
            args.KeyEventKind(&mut kind)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && GetKeyState(VK_MENU) >= 0 {
                args.SetHandled(true)?;
                let mut status = Default::default();
                args.PhysicalKeyStatus(&mut status)?;
                if !status.WasKeyDown.as_bool() {
                    // Return from the synchronous accelerator callback before changing focus.
                    let app = app.clone();
                    let parent = parent.clone();
                    let label = page_label.clone();
                    let _ = app.clone().run_on_main_thread(move || {
                        if let Some(step) = zoom {
                            let _ = app.emit("browser-inspector-zoom", (label, step));
                        } else if tools {
                            let _ = app.emit("browser-toggle-tools", label);
                        } else if let Some(main) = app.get_webview(&parent) {
                            let _ = main.set_focus();
                            let event = if new_tab { "browser-new-tab" } else { "browser-quick-open" };
                            let _ = main.emit_to(parent, event, ());
                        }
                    });
                }
            }
            Ok(())
        }));
        let _ = platform.controller().add_AcceleratorKeyPressed(&handler, &mut Default::default());
    });
}

#[cfg(windows)]
pub(crate) fn watch_in_document_navigation(webview: &tauri::Webview) {
    use webview2_com::{SourceChangedEventHandler, take_pwstr};

    let app = webview.app_handle().clone();
    let label = webview.label().to_owned();
    let _ = webview.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = SourceChangedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut new_document = Default::default();
            args.IsNewDocument(&mut new_document)?;
            if !new_document.as_bool() {
                let mut source = windows_core::PWSTR::null();
                sender.Source(&mut source)?;
                emit_browser_location(&app, &label, &take_pwstr(source));
            }
            Ok(())
        }));
        // The WebView2 instance owns the listener until the tab closes.
        let _ = core.add_SourceChanged(&handler, &mut Default::default());
    });
}

fn popup_navigation_allowed(target: &Url) -> bool {
    target.as_str() == "about:blank" || public_page_url(target.as_str()).is_ok()
}

pub(crate) fn browser_permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone => PermissionResponse::Default,
        _ => PermissionResponse::Deny,
    }
}

fn open_popup(
    app: &AppHandle,
    owner: &str,
    target: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    const PREFIX: &str = "browser-popup-";
    static NEXT_POPUP: AtomicUsize = AtomicUsize::new(0);

    if !popup_navigation_allowed(&target)
        || app
            .webview_windows()
            .keys()
            .filter(|label| label.starts_with(PREFIX))
            .count()
            >= 12
    {
        return NewWindowResponse::Deny;
    }

    let label = format!("{PREFIX}{}", NEXT_POPUP.fetch_add(1, Ordering::Relaxed));
    let app_for_popup = app.clone();
    let download = downloads::handler(app, owner);
    let owner = owner.to_owned();
    // Let the engine load the requested URL so it retains the opener and request context.
    let window = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::External(Url::parse("about:blank").expect("valid blank URL")),
    )
    .title("ce-ade Browser")
    .inner_size(600.0, 750.0)
    .window_features(features)
    .on_navigation(popup_navigation_allowed)
    .on_new_window(move |target, features| open_popup(&app_for_popup, &owner, target, features))
    .on_download(move |_, event| download(event))
    .on_permission_request(|_, kind| browser_permission(kind))
    .build();

    match window {
        Ok(window) => {
            #[cfg(windows)]
            if let Some(page) = app.get_webview(window.label()) {
                media::install(&page);
            }
            NewWindowResponse::Create { window }
        }
        Err(_) => NewWindowResponse::Deny,
    }
}

fn reuse_webview(
    app: &AppHandle,
    label: &str,
    page: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<bool, String> {
    let Some(webview) = app.get_webview(label) else {
        return Ok(false);
    };
    place(&webview, x, y, width, height, true)?;
    if webview_url(&webview).as_deref() != Some(page) {
        navigate_to(&webview, page)?;
    }
    Ok(true)
}

fn layout_webview(
    app: &AppHandle,
    label: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let label = require_label(label)?;
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    if !visible {
        return webview.hide().map_err(|error| error.to_string());
    }
    let (x, y, width, height) = finite_box(x, y, width, height)?;
    place(&webview, x, y, width, height, true)
}

fn mark_page_loading(label: &str, target_url: Option<&str>) {
    if let Ok(browser) = current() {
        let mut pages = browser
            .pages
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = pages.entry(label.to_string()).or_default();
        entry.loading = true;
        if let Some(url) = target_url {
            entry.target_url = Some(url.to_string());
        }
    }
}

fn navigate_webview(app: &AppHandle, label: &str, url: &str) -> Result<(), String> {
    let label = require_label(label)?;
    let page = public_page_url(url)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| "That browser tab is not open.".to_string())?;
    if webview_url(&webview).as_deref() == Some(page.as_str()) {
        return Ok(());
    }
    mark_page_loading(&label, Some(&page));
    navigate_to(&webview, &page)
}

fn reload_webview(app: &AppHandle, label: &str) -> Result<(), String> {
    let label = require_label(label)?;
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    mark_page_loading(&label, None);
    webview.reload().map_err(|error| error.to_string())
}

fn zoom_webview(app: &AppHandle, label: &str, zoom: f64) -> Result<(), String> {
    let label = require_label(label)?;
    validate_zoom(zoom)?;
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    webview.set_zoom(zoom).map_err(|error| error.to_string())
}

pub(crate) fn validate_zoom(zoom: f64) -> Result<(), String> {
    if zoom.is_finite() && (0.5..=2.0).contains(&zoom) {
        Ok(())
    } else {
        Err("Zoom must be between 50% and 200%.".into())
    }
}

fn close_webview(app: &AppHandle, label: &str) -> Result<(), String> {
    let label = require_label(label)?;
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    crate::browser_devtools::remove(app, &label);
    webview.close().map_err(|error| error.to_string())
}

pub(crate) fn place(
    webview: &tauri::Webview<tauri::Wry>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    if !visible || width < 8.0 || height < 8.0 {
        return webview.hide().map_err(|error| error.to_string());
    }
    webview
        .set_position(LogicalPosition::new(x, y))
        .map_err(|error| error.to_string())?;
    webview
        .set_size(LogicalSize::new(width.max(8.0), height.max(8.0)))
        .map_err(|error| error.to_string())?;
    webview.show().map_err(|error| error.to_string())
}

fn navigate_to(webview: &tauri::Webview<tauri::Wry>, page: &str) -> Result<(), String> {
    let parsed = Url::parse(page).map_err(|_| "That address cannot be opened.".to_string())?;
    webview.navigate(parsed).map_err(|error| error.to_string())
}

fn webview_url(webview: &tauri::Webview<tauri::Wry>) -> Option<String> {
    webview
        .url()
        .ok()
        .and_then(|url| public_page_url(url.as_str()).ok())
}

pub(crate) fn require_label(label: &str) -> Result<String, String> {
    let Some(key) = label.strip_prefix("browser-") else {
        return Err("Unknown browser tab.".into());
    };
    if key.len() == 17
        && key.starts_with('b')
        && key.bytes().skip(1).all(|byte| byte.is_ascii_hexdigit())
    {
        Ok(label.to_string())
    } else {
        Err("Unknown browser tab.".into())
    }
}

pub(crate) fn finite_box(x: f64, y: f64, width: f64, height: f64) -> Result<(f64, f64, f64, f64), String> {
    if [x, y, width, height].iter().all(|value| value.is_finite())
        && width > 0.0
        && height > 0.0
        && width < 20_000.0
        && height < 20_000.0
    {
        Ok((x, y, width, height))
    } else {
        Err("The browser pane has no size yet.".into())
    }
}

fn clean_title(title: &str) -> String {
    title
        .chars()
        .filter(|ch| !ch.is_control())
        .take(180)
        .collect::<String>()
        .trim()
        .to_string()
}

/// An http(s) page that is not this app's own window.
pub fn public_page_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter an address.".into());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("That address cannot be opened.".into());
    }
    let with_scheme = if has_scheme(trimmed) {
        trimmed.to_string()
    } else if looks_like_loopback(trimmed) {
        format!("http://{trimmed}")
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| "That address cannot be opened.".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("Only http and https pages can be opened.".into());
    }
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty()
        || matches!(
            host.as_str(),
            "tauri.localhost" | "ipc.localhost" | "asset.localhost"
        )
    {
        return Err("That address cannot be opened.".into());
    }
    let port = url.port_or_known_default().unwrap_or(80);
    if APP_PORTS.contains(&port) && is_loopback(&url) {
        return Err("That address is the ce-ade window.".into());
    }
    Ok(url.to_string())
}

fn looks_like_loopback(raw: &str) -> bool {
    let host_port = raw.split('/').next().unwrap_or("");
    let host = if let Some(rest) = host_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0")
}

fn has_scheme(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(':') else {
        return false;
    };
    if scheme.is_empty() || !scheme.chars().all(|ch| ch.is_ascii_alphabetic()) {
        return false;
    }
    rest.starts_with("//")
        || matches!(
            scheme.to_ascii_lowercase().as_str(),
            "http" | "https" | "file" | "javascript" | "data" | "tauri" | "asset" | "about"
        )
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unspecified(),
        None => false,
    }
}

impl Browser {
    fn serve(self: &Arc<Self>) -> Result<(), String> {
        let _ = std::fs::create_dir_all(&self.directory);
        sweep_endpoints(&self.directory);
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|error| error.to_string())?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        write_endpoint(&self.endpoint_path(), port, &self.token)?;
        let browser = Arc::clone(self);
        std::thread::Builder::new()
            .name("ce-ade-browser".into())
            .spawn(move || accept_loop(listener, browser))
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn endpoint_path(&self) -> PathBuf {
        self.directory.join(format!("{}.json", std::process::id()))
    }

    fn ask(&self, payload: &Value, action: &str, url: Option<&str>, key: Option<&str>) -> Result<Value, String> {
        let project = payload.get("project").and_then(Value::as_str)
            .filter(|path| !path.is_empty())
            .ok_or_else(|| "Browser project missing. Start a new agent session.".to_string())?;
        let target = self.tabs.lock().unwrap_or_else(|e| e.into_inner()).iter()
            .find(|(_, tabs)| tabs.iter().any(|tab| key == Some(tab.key.as_str()) && tab.project == project))
            .map(|(owner, _)| owner.clone())
            .or_else(|| crate::windows::target(&self.app).map(|window| window.label().to_owned()))
            .ok_or("No application window is available")?;
        let id = random_id();
        let (tx, rx) = mpsc::channel();
        self.waiters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(id.clone(), tx);
        let mut request = json!({ "project": project, "id": id, "action": action, "url": url, "key": key });
        let mut timeout = ASK_TIMEOUT;
        if matches!(action, "devtools" | "viewport") {
            // Attaching the inspector can take longer than a normal editor request.
            timeout = Duration::from_secs(22);
            let mut options = payload.clone();
            if let Some(fields) = options.as_object_mut() {
                fields.remove("project");
                fields.remove("key");
            }
            request["options"] = options;
        }
        self.app
            .emit_to(target, "browser-request", request)
            .map_err(|error| error.to_string())?;
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.waiters
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&id);
                Err("The editor did not answer. Open the ce-ade window and try again.".into())
            }
        }
    }
}

fn accept_loop(listener: TcpListener, browser: Arc<Browser>) {
    let active = Arc::new(AtomicUsize::new(0));
    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        if active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
            let _ = write_json(&mut { stream }, 503, r#"{"error":"busy"}"#);
            continue;
        }
        let browser = Arc::clone(&browser);
        let active = Arc::clone(&active);
        active.fetch_add(1, Ordering::Relaxed);
        let _ = std::thread::Builder::new()
            .name("ce-ade-browser-conn".into())
            .spawn(move || {
                let _ = serve_client(stream, &browser);
                active.fetch_sub(1, Ordering::Relaxed);
            });
    }
}

fn serve_client(mut stream: TcpStream, browser: &Browser) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(20)));
    let loopback = stream
        .peer_addr()
        .map(|addr| addr.ip().is_loopback())
        .unwrap_or(false);
    if !loopback {
        return write_json(&mut stream, 403, r#"{"error":"forbidden"}"#);
    }
    let request = read_http(&mut stream)?;
    let (status, body) = route(&request, browser);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    write_json(&mut stream, status, &body)
}

struct HttpRequest {
    method: String,
    path: String,
    authorization: String,
    body: String,
}

fn read_http(stream: &mut TcpStream) -> std::io::Result<HttpRequest> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if buf.len() > MAX_BODY {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
        let read = match stream.read(&mut chunk) {
            Ok(0) => break None,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        buf.extend_from_slice(&chunk[..read]);
        if let Some(index) = buf.windows(4).position(|window| window == b"\r\n\r\n") {
            break Some(index);
        }
    };
    let Some(header_end) = header_end else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "incomplete request",
        ));
    };
    let header = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();
    let mut authorization = String::new();
    let mut length = 0usize;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.eq_ignore_ascii_case("authorization") {
            authorization = value.trim().to_string();
        } else if name.eq_ignore_ascii_case("content-length") {
            length = value.trim().parse().unwrap_or(usize::MAX);
        }
    }
    if length > MAX_BODY {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "request too large",
        ));
    }
    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < length {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
        if body.len() > MAX_BODY {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "request too large",
            ));
        }
    }
    body.truncate(length);
    let body = String::from_utf8(body)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    Ok(HttpRequest {
        method,
        path,
        authorization,
        body,
    })
}

fn route(request: &HttpRequest, browser: &Browser) -> (u16, String) {
    if !bearer_matches(&request.authorization, &browser.token) {
        return (401, r#"{"error":"unauthorized"}"#.into());
    }
    let answer = match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/browser/health") => Ok(json!({ "ok": true, "pid": std::process::id() })),
        ("POST", "/browser/tabs") => json_body(&request.body)
            .and_then(|payload| browser.ask(&payload, "list", None, None)),
        ("POST", "/browser/devices") => json_body(&request.body)
            .and_then(|payload| browser.ask(&payload, "devices", None, None)),
        ("POST", "/browser/devtools" | "/browser/viewport") => json_body(&request.body)
            .and_then(|payload| {
                let key = active_key(browser, &payload, optional_key(&payload)?)?;
                let action = if request.path == "/browser/devtools" { "devtools" } else { "viewport" };
                browser.ask(&payload, action, None, Some(&key))
            }),
        ("POST", "/browser/open") => post_open(browser, &request.body),
        ("POST", "/browser/navigate") => post_navigate(browser, &request.body),
        ("POST", "/browser/reload") => post_reload(browser, &request.body),
        ("POST", "/browser/close") => post_close(browser, &request.body),
        ("POST", "/browser/read") => drive_page(browser, &request.body, "read"),
        ("POST", "/browser/click") => drive_page(browser, &request.body, "click"),
        ("POST", "/browser/hover") => drive_page(browser, &request.body, "hover"),
        ("POST", "/browser/select") => drive_page(browser, &request.body, "select"),
        ("POST", "/browser/inspect") => drive_page(browser, &request.body, "inspect"),
        ("POST", "/browser/type") => drive_page(browser, &request.body, "type"),
        ("POST", "/browser/press") => drive_page(browser, &request.body, "press"),
        ("POST", "/browser/scroll") => drive_page(browser, &request.body, "scroll"),
        ("POST", "/browser/back") => drive_page(browser, &request.body, "back"),
        ("POST", "/browser/forward") => drive_page(browser, &request.body, "forward"),
        ("POST", "/browser/console") => drive_page(browser, &request.body, "console"),
        ("POST", "/browser/eval") => post_eval(browser, &request.body),
        ("POST", "/browser/wait") => post_wait(browser, &request.body),
        ("POST", "/browser/screenshot") => post_screenshot(browser, &request.body),
        _ => return (404, r#"{"error":"not found"}"#.into()),
    };
    match answer {
        Ok(value) => (200, value.to_string()),
        Err(error) => (400, json!({ "error": error }).to_string()),
    }
}

fn post_open(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload: Value =
        serde_json::from_str(body).map_err(|_| "The request was not JSON.".to_string())?;
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if url.is_empty() {
        return Err("Pass a url.".into());
    }
    let page = public_page_url(url)?;
    let result = browser.ask(&payload, "open", Some(&page), None)?;
    if let Some(key) = result.get("key").and_then(Value::as_str) {
        let label = format!("browser-{key}");
        wait_for_webview(&browser.app, &label, Duration::from_secs(4));
        settle_page(browser, &label);
    }
    Ok(result)
}

fn post_navigate(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload: Value =
        serde_json::from_str(body).map_err(|_| "The request was not JSON.".to_string())?;
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if url.is_empty() {
        return Err("Pass a url.".into());
    }
    let page = public_page_url(url)?;
    let key = payload
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty());
    let result = browser.ask(&payload, "navigate", Some(&page), key)?;
    if let Some(key) = result.get("key").and_then(Value::as_str) {
        let label = format!("browser-{key}");
        wait_for_webview(&browser.app, &label, Duration::from_secs(4));
        settle_page(browser, &label);
    }
    Ok(result)
}

fn post_reload(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload = json_body(body)?;
    let key = active_key(browser, &payload, optional_key(&payload)?)?;
    let shown = browser.ask(&payload, "reload", None, Some(&key))?;
    let label = format!("browser-{key}");
    wait_for_webview(&browser.app, &label, Duration::from_secs(4));
    std::thread::sleep(Duration::from_millis(120));
    settle_page(browser, &label);
    Ok(shown)
}

const PAGE_SCRIPT: &str = include_str!("browser_page.js");

fn drive_page(browser: &Browser, body: &str, action: &str) -> Result<Value, String> {
    let payload = json_body(body)?;
    let requested = optional_key(&payload)?;
    validate_page(&payload, action)?;
    let key = active_key(browser, &payload, requested)?;
    browser.ask(&payload, "show", None, Some(&key))?;
    let label = format!("browser-{key}");
    wait_for_webview(&browser.app, &label, Duration::from_secs(4));
    settle_page(browser, &label);
    let mut result = eval_page(
        &browser.app,
        &label,
        &page_script(&page_action(&payload, action)),
        Duration::from_secs(10),
    )?;
    if let Some(error) = result
        .get("error")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
    {
        return Err(error);
    }
    if let Some(object) = result.as_object_mut() {
        object.insert("key".to_string(), json!(key));
    }
    Ok(result)
}

fn post_eval(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload = json_body(body)?;
    let expression = payload
        .get("expression")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| "Pass a JavaScript expression to evaluate.".to_string())?;
    let key = active_key(browser, &payload, optional_key(&payload)?)?;
    browser.ask(&payload, "show", None, Some(&key))?;
    let label = format!("browser-{key}");
    wait_for_webview(&browser.app, &label, Duration::from_secs(4));
    settle_page(browser, &label);
    let eval_id = random_id();
    let timeout_ms = payload
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(8000)
        .clamp(200, 15_000);
    let expr_json = serde_json::to_string(expression).map_err(|e| e.to_string())?;
    let id_json = serde_json::to_string(&eval_id).map_err(|e| e.to_string())?;
    let start_script = format!("{PAGE_SCRIPT}\nceAdeEval({id_json}, {expr_json});\n");
    let first = eval_page(&browser.app, &label, &start_script, Duration::from_secs(10))?;
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut state = first;
    while state.get("status").and_then(Value::as_str) == Some("pending") {
        if std::time::Instant::now() >= deadline {
            return Err("JavaScript evaluation timed out.".into());
        }
        std::thread::sleep(Duration::from_millis(60));
        let poll_script = format!("{PAGE_SCRIPT}\nceAdeEvalState({id_json});\n");
        state = eval_page(&browser.app, &label, &poll_script, Duration::from_secs(4))?;
    }
    if state.get("status").and_then(Value::as_str) == Some("error") {
        let msg = state
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Evaluation failed.");
        return Err(msg.to_string());
    }
    Ok(json!({
        "key": key,
        "value": state.get("value").cloned().unwrap_or(Value::Null)
    }))
}

fn post_wait(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload = json_body(body)?;
    let key = active_key(browser, &payload, optional_key(&payload)?)?;
    browser.ask(&payload, "show", None, Some(&key))?;
    let label = format!("browser-{key}");
    wait_for_webview(&browser.app, &label, Duration::from_secs(4));
    let has_condition = payload.get("selector").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || payload.get("selectorGone").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || payload.get("text").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || payload.get("textGone").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || payload.get("urlContains").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || payload.get("readyState").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    if !has_condition {
        let ms = payload
            .get("ms")
            .and_then(Value::as_u64)
            .unwrap_or(1000)
            .clamp(50, 10_000);
        std::thread::sleep(Duration::from_millis(ms));
        return Ok(json!({ "key": key, "waitedMs": ms }));
    }
    let timeout_ms = payload
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(8000)
        .clamp(200, 15_000);
    let check_script = page_script(&page_action(&payload, "wait_check"));
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        if let Ok(mut result) = eval_page(&browser.app, &label, &check_script, Duration::from_secs(4)) {
            if result.get("ready") == Some(&Value::Bool(true)) {
                if let Some(obj) = result.as_object_mut() {
                    obj.insert("key".to_string(), json!(key));
                }
                return Ok(result);
            }
        }
        if std::time::Instant::now() >= deadline {
            return Err("Timed out waiting for the browser condition.".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn post_screenshot(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload = json_body(body)?;
    let key = active_key(browser, &payload, optional_key(&payload)?)?;
    let shown = browser.ask(&payload, "show", None, Some(&key))?;
    let label = format!("browser-{key}");
    wait_for_webview(&browser.app, &label, Duration::from_secs(4));
    settle_page(browser, &label);
    let webview = browser
        .app
        .get_webview(&label)
        .ok_or_else(|| "That browser tab is not open.".to_string())?;
    let format = match payload
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or("jpeg")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "png",
        _ => "jpeg",
    };
    let full_page = payload.get("fullPage") == Some(&Value::Bool(true));
    let quality = payload
        .get("quality")
        .and_then(Value::as_u64)
        .unwrap_or(75)
        .clamp(1, 100);
    let image = capture_image(&webview, format, quality, full_page)?;
    let title = shown.get("title").and_then(Value::as_str).unwrap_or("");
    let url = shown.get("url").and_then(Value::as_str).unwrap_or("");
    let text = if title.is_empty() {
        format!("Screenshot of {url}")
    } else {
        format!("Screenshot of {title} — {url}")
    };
    Ok(json!({
        "key": key,
        "text": text,
        "image": image,
        "mimeType": if format == "png" { "image/png" } else { "image/jpeg" }
    }))
}

fn json_body(body: &str) -> Result<Value, String> {
    if body.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(body).map_err(|_| "The request was not JSON.".to_string())
}

fn optional_key(payload: &Value) -> Result<Option<String>, String> {
    match payload
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
    {
        Some(key) => Ok(Some(checked_key(key)?)),
        None => Ok(None),
    }
}

fn checked_key(key: &str) -> Result<String, String> {
    require_label(&format!("browser-{key}"))?;
    Ok(key.to_string())
}

fn active_key(browser: &Browser, payload: &Value, requested: Option<String>) -> Result<String, String> {
    if let Some(key) = requested {
        return Ok(key);
    }
    let listed = browser.ask(payload, "list", None, None)?;
    let tabs = listed.get("tabs").and_then(Value::as_array);
    let Some(tabs) = tabs else {
        return Err("No browser tab is open.".into());
    };
    let chosen = tabs
        .iter()
        .find(|tab| tab.get("active") == Some(&Value::Bool(true)))
        .or_else(|| tabs.first());
    let key = chosen
        .and_then(|tab| tab.get("key"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if key.is_empty() {
        Err("No browser tab is open.".into())
    } else {
        checked_key(key)
    }
}

fn validate_page(payload: &Value, action: &str) -> Result<(), String> {
    match action {
        "click" | "hover" => {
            let named = payload
                .get("ref")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty())
                || payload
                    .get("selector")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty())
                || payload
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty());
            let x = payload
                .get("x")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite());
            let y = payload
                .get("y")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite());
            if named || (x.is_some() && y.is_some()) {
                Ok(())
            } else {
                Err("Pass ref from read_browser, selector, the control's text, or x and y.".into())
            }
        }
        "type" => {
            if payload.get("text").and_then(Value::as_str).is_none() {
                return Err("Pass text to type.".into());
            }
            let target = payload
                .get("ref")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty())
                || payload
                    .get("selector")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty())
                || payload
                    .get("field")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty());
            if target {
                Ok(())
            } else {
                Err("Pass ref, selector, or field, the label of the text box.".into())
            }
        }
        "select" => {
            let has_option = payload.get("value").and_then(Value::as_str).is_some()
                || payload.get("label").and_then(Value::as_str).is_some()
                || payload.get("text").and_then(Value::as_str).is_some();
            if has_option {
                Ok(())
            } else {
                Err("Pass value or label of the option to select.".into())
            }
        }
        "press" => {
            if payload
                .get("press")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty())
            {
                Ok(())
            } else {
                Err("Pass a key such as Enter, Escape, Tab, Ctrl+A, or ArrowDown.".into())
            }
        }
        "read" | "scroll" | "console" | "back" | "forward" => Ok(()),
        "inspect" => {
            let has_target = payload
                .get("ref")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty())
                || payload
                    .get("selector")
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.trim().is_empty());
            if has_target {
                Ok(())
            } else {
                Err("Pass ref from read_browser or selector.".into())
            }
        }
        _ => Err("Unknown page action.".into()),
    }
}

fn page_action(payload: &Value, action: &str) -> Value {
    let mut out = json!({ "action": action });
    for name in [
        "ref",
        "selector",
        "selectorGone",
        "text",
        "textGone",
        "field",
        "press",
        "direction",
        "value",
        "label",
        "level",
        "urlContains",
        "readyState",
    ] {
        if let Some(value) = payload.get(name).and_then(Value::as_str) {
            out[name] = json!(value);
        }
    }
    for name in ["x", "y", "amount", "maxText", "maxElements"] {
        if let Some(value) = payload
            .get(name)
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
        {
            out[name] = json!(value);
        }
    }
    for name in [
        "submit",
        "clear",
        "doubleClick",
        "rightClick",
        "includeHidden",
        "includeNetwork",
        "onlyErrors",
    ] {
        if let Some(flag) = payload.get(name).and_then(Value::as_bool) {
            out[name] = json!(flag);
        }
    }
    if let Some(modifiers) = payload.get("modifiers").and_then(Value::as_array) {
        out["modifiers"] = Value::Array(modifiers.clone());
    }
    out
}

fn page_script(action: &Value) -> String {
    format!("{PAGE_SCRIPT}\nceAdeAct({action});\n")
}

fn wait_for_webview(app: &AppHandle, label: &str, timeout: Duration) {
    if require_label(label).is_err() {
        return;
    }
    let deadline = std::time::Instant::now() + timeout;
    while app.get_webview(label).is_none() {
        if std::time::Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

fn settle_page(browser: &Browser, label: &str) {
    if require_label(label).is_err() || browser.app.get_webview(label).is_none() {
        return;
    }
    let deadline = std::time::Instant::now() + Duration::from_millis(5000);
    while std::time::Instant::now() < deadline {
        let (loading, waiting_target) = {
            let guard = browser
                .pages
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let state = guard.get(label);
            (
                state.is_some_and(|s| s.loading),
                state.is_some_and(|s| s.target_url.is_some()),
            )
        };
        if !loading && page_ready(&browser.app, label, waiting_target) {
            return;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
}

fn page_ready(app: &AppHandle, label: &str, waiting_target: bool) -> bool {
    let Ok(value) = eval_page(
        app,
        label,
        "({ width: document.documentElement ? document.documentElement.clientWidth : 0, readyState: document.readyState || '', href: String(location.href || '') })",
        Duration::from_millis(400),
    ) else {
        return false;
    };
    let width = value
        .get("width")
        .and_then(Value::as_f64)
        .filter(|width| width.is_finite())
        .unwrap_or(0.0);
    let ready = value
        .get("readyState")
        .and_then(Value::as_str)
        .unwrap_or("");
    let href = value
        .get("href")
        .and_then(Value::as_str)
        .unwrap_or("");
    if waiting_target && (href.is_empty() || href == "about:blank") {
        return false;
    }
    width >= 20.0 && ready != "loading"
}

fn pick_element(app: &AppHandle, label: &str, allow_crop: bool) -> Result<Option<Value>, String> {
    let armed = format!("{PAGE_SCRIPT}\nceAdePick({allow_crop});\n");
    let first = eval_page(app, label, &armed, Duration::from_secs(120))?;
    if let Some(done) = finished_pick(&first) {
        return done;
    }
    let state_script = format!("{PAGE_SCRIPT}\nceAdePickState();\n");
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    while std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(120));
        let state = eval_page(app, label, &state_script, Duration::from_secs(2))?;
        if let Some(done) = finished_pick(&state) {
            return done;
        }
    }
    let _ = eval_page(
        app,
        label,
        &format!("{PAGE_SCRIPT}\nceAdeCancelPick();\n"),
        Duration::from_secs(2),
    );
    Err("Selection timed out. Click an element or press Escape.".into())
}

fn finished_pick(value: &Value) -> Option<Result<Option<Value>, String>> {
    let status = value.get("status").and_then(Value::as_str).unwrap_or("");
    if value.get("cancelled") == Some(&Value::Bool(true)) || status == "cancelled" {
        return Some(Ok(None));
    }
    if status == "selected" {
        return Some(Ok(Some(value.clone())));
    }
    None
}

fn open_devtools(app: &AppHandle, label: &str) -> Result<(), String> {
    let label = require_label(label)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| "That browser tab is not open.".to_string())?;
    if webview.is_devtools_open() {
        webview.close_devtools();
    } else {
        webview.open_devtools();
    }
    Ok(())
}

fn eval_page(
    app: &AppHandle,
    label: &str,
    script: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let label = require_label(label)?;
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| "That browser tab is not open.".to_string())?;
    let (tx, rx) = mpsc::channel();
    webview
        .eval_with_callback(script, move |raw| {
            let _ = tx.send(raw);
        })
        .map_err(|error| error.to_string())?;
    let raw = rx
        .recv_timeout(timeout)
        .map_err(|_| "The page did not answer.".to_string())?;
    parse_page_result(&raw)
}

fn parse_page_result(raw: &str) -> Result<Value, String> {
    if raw.trim().is_empty() {
        return Err("The page did not answer.".into());
    }
    let value: Value = serde_json::from_str(raw)
        .map_err(|_| "The page returned an unexpected result.".to_string())?;
    if let Some(text) = value.as_str() {
        if let Ok(nested) = serde_json::from_str::<Value>(text) {
            if nested.is_object() {
                return Ok(nested);
            }
        }
    }
    if value.is_object() {
        Ok(value)
    } else {
        Err("The page returned an unexpected result.".into())
    }
}

pub(crate) fn capture_image(
    webview: &tauri::Webview<tauri::Wry>,
    format: &str,
    quality: u64,
    full_page: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        capture_image_windows(webview, format, quality, full_page)
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, format, quality, full_page);
        Err("Screenshots of the editor browser are available on Windows.".into())
    }
}

#[cfg(windows)]
fn capture_image_windows(
    webview: &tauri::Webview<tauri::Wry>,
    format: &str,
    quality: u64,
    full_page: bool,
) -> Result<String, String> {
    let params_json = if format == "png" {
        json!({ "format": "png", "captureBeyondViewport": full_page }).to_string()
    } else {
        json!({ "format": "jpeg", "quality": quality, "captureBeyondViewport": full_page }).to_string()
    };
    decode_screenshot(&protocol(webview, "Page.captureScreenshot", params_json)?)
}

#[cfg(windows)]
pub(crate) fn protocol(
    webview: &tauri::Webview,
    method: &'static str,
    params_json: String,
) -> Result<String, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    let (tx, rx) = mpsc::channel();
    webview
        .with_webview(move |platform| {
            let report = tx.clone();
            let started = (|| -> Result<(), String> {
                let controller = platform.controller();
                let core =
                    unsafe { controller.CoreWebView2() }.map_err(|error| error.to_string())?;
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, json| {
                        let outcome = match status {
                            Ok(()) => Ok(json.to_string()),
                            Err(error) => Err(error.to_string()),
                        };
                        let _ = report.send(outcome);
                        Ok(())
                    },
                ));
                let params_w = windows_core::HSTRING::from(params_json);
                unsafe {
                    core.CallDevToolsProtocolMethod(
                        &windows_core::HSTRING::from(method),
                        &params_w,
                        &handler,
                    )
                }
                .map_err(|error| error.to_string())
            })();
            if let Err(error) = started {
                let _ = tx.send(Err(error));
            }
        })
        .map_err(|error| error.to_string())?;
    rx.recv_timeout(Duration::from_secs(12))
        .map_err(|_| "The page did not answer.".to_string())?
}

fn decode_screenshot(json: &str) -> Result<String, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|_| "The screenshot was empty.".to_string())?;
    let data = value
        .get("data")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if data.is_empty() {
        Err("The screenshot was empty.".into())
    } else {
        Ok(data.to_string())
    }
}

fn post_close(browser: &Browser, body: &str) -> Result<Value, String> {
    let payload: Value =
        serde_json::from_str(body).map_err(|_| "The request was not JSON.".to_string())?;
    let key = payload
        .get("key")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if key.is_empty() {
        return Err("Pass a key.".into());
    }
    browser.ask(&payload, "close", None, Some(key))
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

fn write_endpoint(path: &std::path::Path, port: u16, token: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let payload = json!({ "port": port, "token": token, "pid": std::process::id() });
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|error| error.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &bytes).map_err(|error| error.to_string())?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn sweep_endpoints(directory: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            let _ = std::fs::remove_file(&path);
            continue;
        };
        let port = value
            .get("port")
            .and_then(Value::as_u64)
            .and_then(|port| u16::try_from(port).ok());
        let alive = port.is_some_and(|port| {
            let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok()
        });
        if !alive {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    fill_random(&mut bytes);
    hex(&bytes)
}

fn random_id() -> String {
    let mut bytes = [0u8; 8];
    fill_random(&mut bytes);
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn fill_random(buf: &mut [u8]) {
    #[cfg(windows)]
    {
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn SystemFunction036(random_buffer: *mut u8, random_buffer_length: u32) -> u8;
        }
        if let Ok(len) = u32::try_from(buf.len()) {
            let filled = unsafe { SystemFunction036(buf.as_mut_ptr(), len) };
            if filled != 0 {
                return;
            }
        }
    }
    #[cfg(unix)]
    {
        use std::fs::File;
        if File::open("/dev/urandom")
            .and_then(|mut file| file.read_exact(buf))
            .is_ok()
        {
            return;
        }
    }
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

    #[test]
    fn page_urls_are_http_pages_outside_the_app() {
        assert_eq!(
            public_page_url("example.com").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            public_page_url("https://example.com/docs").unwrap(),
            "https://example.com/docs"
        );
        assert_eq!(
            public_page_url("localhost:3000").unwrap(),
            "http://localhost:3000/"
        );
        assert!(
            public_page_url("http://127.0.0.1:3000")
                .unwrap()
                .starts_with("http://127.0.0.1:3000")
        );
        assert!(public_page_url("file:///c:/windows").is_err());
        assert!(public_page_url("javascript:alert(1)").is_err());
        assert!(public_page_url("http://localhost:1421/").is_err());
        assert!(public_page_url("http://127.0.0.1:1421/").is_err());
        assert!(public_page_url("https://tauri.localhost/").is_err());
        assert!(public_page_url("   ").is_err());
    }

    #[test]
    fn popup_navigation_allows_blank_and_long_callbacks_but_blocks_app_pages() {
        for (address, allowed) in [
            ("about:blank", true),
            ("http://localhost:1421/", false),
            ("https://tauri.localhost/", false),
            ("file:///tmp/test.html", false),
        ] {
            assert_eq!(
                popup_navigation_allowed(&Url::parse(address).unwrap()),
                allowed
            );
        }
        let callback = format!("http://localhost:3000/callback?state={}", "a".repeat(3000));
        assert_eq!(public_page_url(&callback).unwrap(), callback);
        assert!(popup_navigation_allowed(&Url::parse(&callback).unwrap()));
    }

    #[test]
    fn inspector_zoom_keys_include_the_number_pad() {
        for (key, pad, step) in [(0xBB, 0x6B, 1), (0xBD, 0x6D, -1), (0x30, 0x60, 0)] {
            assert_eq!(inspector_zoom_step(key), Some(step));
            assert_eq!(inspector_zoom_step(pad), Some(step));
        }
        assert_eq!(inspector_zoom_step(0x7B), None);
    }

    #[test]
    fn zoom_is_bounded_and_finite() {
        assert!(validate_zoom(0.5).is_ok());
        assert!(validate_zoom(1.0).is_ok());
        assert!(validate_zoom(2.0).is_ok());
        assert!(validate_zoom(0.49).is_err());
        assert!(validate_zoom(2.01).is_err());
        assert!(validate_zoom(f64::NAN).is_err());
        assert!(validate_zoom(f64::INFINITY).is_err());
    }

    #[test]
    fn the_agent_server_points_at_this_executable() {
        let server = agent_server("C:/repo").unwrap();
        assert_eq!(server.env[0].value, "C:/repo");
        assert_eq!(server.name, SERVER_NAME);
        assert_eq!(server.transport, "stdio");
        assert_eq!(server.args, vec![MCP_FLAG]);
        assert_eq!(server.command, executable().unwrap());
        let mut servers = vec![McpServer {
            name: SERVER_NAME.into(),
            command: "other".into(),
            ..McpServer::default()
        }];
        servers = install_server("C:/repo", servers).unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].args, vec![MCP_FLAG]);
    }

    #[test]
    fn a_screenshot_payload_keeps_the_image_bytes() {
        let data = decode_screenshot(r#"{"data":"abc"}"#).unwrap();
        assert_eq!(data, "abc");
        assert!(decode_screenshot("{}").is_err());
    }

    #[test]
    fn page_results_accept_a_json_object_or_a_json_string() {
        let object = parse_page_result(r#"{"clicked":true}"#).unwrap();
        assert_eq!(object["clicked"], true);
        let wrapped = parse_page_result(r#""{\"clicked\":true}""#).unwrap();
        assert_eq!(wrapped["clicked"], true);
        assert!(parse_page_result("").is_err());
    }

    #[test]
    fn a_click_finds_a_custom_control_by_its_visible_text() {
        let page = run_page(
            r#"
            const label = el("span", "Viture Commpany Watchlist");
            const card = el("div", "", { children: [label] });
            mount([card]);
            "#,
            json!({ "action": "click", "text": "Viture Commpany Watchlist" }),
        );
        assert_eq!(page["clicked"], true, "{page}");
        assert_eq!(page["name"], "Viture Commpany Watchlist");
    }

    #[test]
    fn a_picked_element_uses_its_id_as_the_selector() {
        let described = run_script(
            r#"
            const button = el("button", "Save", { attrs: { id: "save" } });
            mount([button]);
            "#,
            "ceAdeDescribe(button)",
        );
        assert_eq!(described["selector"], "#save");
        assert_eq!(described["name"], "Save");
        assert_eq!(described["role"], "button");
    }

    #[test]
    fn several_matching_controls_are_not_clicked() {
        let page = run_page(
            r#"
            mount([
              el("button", "Watch later"),
              el("button", "Watchlist"),
            ]);
            "#,
            json!({ "action": "click", "text": "watch" }),
        );
        assert!(page["error"].as_str().unwrap().contains("e1"), "{page}");
        assert_eq!(page.get("clicked"), None);
    }

    #[test]
    fn improved_browser_actions_work_in_page_harness() {
        let read = run_page(
            r#"
            mount([
              el("button", "Submit", { attrs: { id: "submit-btn" } }),
              el("input", "", { attrs: { placeholder: "Search", type: "text" }, value: "abc" }),
            ]);
            "#,
            json!({ "action": "read" }),
        );
        assert_eq!(read["readyState"], "complete", "{read}");
        assert_eq!(read["elements"].as_array().unwrap().len(), 2);
        assert_eq!(read["elements"][0]["selector"], "#submit-btn");
        assert_eq!(read["elements"][1]["value"], "abc");

        let hovered = run_page(
            r#"mount([el("button", "Menu", { attrs: { id: "menu" } })]);"#,
            json!({ "action": "hover", "selector": "#menu" }),
        );
        assert_eq!(hovered["hovered"], true, "{hovered}");

        let eval_res = run_script("", r#"ceAdeEval("id1", "1 + 2")"#);
        assert_eq!(eval_res["status"], "done", "{eval_res}");
        assert_eq!(eval_res["value"], 3);

        let waited = run_page(
            r#"mount([el("div", "Loaded successfully")]);"#,
            json!({ "action": "wait_check", "text": "loaded" }),
        );
        assert_eq!(waited["ready"], true, "{waited}");

        let console_res = run_page(
            r#"
            window.__ceAdeLogs = [{ level: "error", text: "boom", time: 1 }, { level: "log", text: "ok", time: 2 }];
            window.__ceAdeNetwork = [{ method: "GET", url: "/api", status: 500, ok: false }];
            "#,
            json!({ "action": "console", "level": "error" }),
        );
        assert_eq!(console_res["logs"].as_array().unwrap().len(), 1);
        assert_eq!(console_res["network"].as_array().unwrap().len(), 1);
        assert_eq!(console_res["summary"]["errors"], 1);
        assert_eq!(console_res["summary"]["failedRequests"], 1);

        let inspected = run_page(
            r#"mount([el("button", "Save", { attrs: { id: "save-btn", "data-testid": "save" } })]);"#,
            json!({ "action": "inspect", "selector": "#save-btn" }),
        );
        assert_eq!(inspected["tag"], "button", "{inspected}");
        assert_eq!(inspected["styles"]["display"], "block", "{inspected}");
        assert_eq!(inspected["attributes"]["data-testid"], "save", "{inspected}");

        let gone = run_page(
            r#"mount([el("div", "Ready")]);"#,
            json!({ "action": "wait_check", "textGone": "Loading", "selectorGone": "#spinner" }),
        );
        assert_eq!(gone["ready"], true, "{gone}");

        let still_there = run_page(
            r#"mount([el("div", "Loading...")]);"#,
            json!({ "action": "wait_check", "textGone": "Loading" }),
        );
        assert_eq!(still_there["ready"], false, "{still_there}");
    }

    fn run_page(body: &str, action: Value) -> Value {
        run_script(body, &format!("ceAdeAct({action})"))
    }

    fn run_script(body: &str, expression: &str) -> Value {
        let source = format!(
            "{PAGE_HARNESS}\n{}\n{body}\nprocess.stdout.write(JSON.stringify({expression}));\n",
            super::PAGE_SCRIPT
        );
        let mut child = std::process::Command::new("node")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("node");
        use std::io::Write;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(source.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        );
        serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&output.stdout)))
    }

    const PAGE_HARNESS: &str = r##"
class PointerEvent { constructor(type) { this.type = type; } }
class MouseEvent { constructor(type) { this.type = type; } }
class KeyboardEvent { constructor(type) { this.type = type; } }
class InputEvent { constructor(type) { this.type = type; } }
class Event { constructor(type) { this.type = type; } }
function getComputedStyle(node) {
  return { cursor: (node.style && node.style.cursor) || "auto", visibility: "visible", display: "block" };
}
function queryAll(root) {
  const out = [];
  for (const child of root.children || []) {
    out.push(child);
    out.push(...queryAll(child));
  }
  return out;
}
function el(tag, text, extra) {
  extra = extra || {};
  return {
    tagName: String(tag).toUpperCase(),
    text: text || "",
    children: extra.children || [],
    attrs: extra.attrs || {},
    style: extra.style || {},
    value: extra.value || "",
    type: extra.type || "",
    disabled: Boolean(extra.disabled),
    isContentEditable: false,
    getAttribute(name) { return this.attrs[name] ?? null; },
    getBoundingClientRect() { return { left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 }; },
    scrollIntoView() {},
    focus() {},
    dispatchEvent(event) { if (event.type === "click") this.clicked = true; },
    get innerText() { return [this.text, ...this.children.map((child) => child.innerText)].filter(Boolean).join(" "); },
    get textContent() { return this.innerText; },
  };
}
const window = globalThis;
window.PointerEvent = PointerEvent;
window.MouseEvent = MouseEvent;
window.KeyboardEvent = KeyboardEvent;
window.HTMLInputElement = function HTMLInputElement() {};
window.HTMLTextAreaElement = function HTMLTextAreaElement() {};
window.innerWidth = 1200;
window.innerHeight = 800;
window.scrollBy = () => {};
window.scrollTo = () => {};
globalThis.location = { href: "https://example.com/watch" };
function mount(children) {
  const body = el("body", "", { children });
  const document = {
    title: "Watch",
    readyState: "complete",
    body,
    children: [body],
    activeElement: null,
    defaultView: window,
    querySelector(sel) {
      if (String(sel).startsWith("#")) {
        const want = String(sel).slice(1);
        return queryAll(this).find((n) => n.id === want) || null;
      }
      return null;
    },
    querySelectorAll() { return queryAll(this); },
    elementFromPoint() { return null; },
  };
  const link = (node, parent) => {
    node.ownerDocument = document;
    node.parentElement = parent || null;
    node.id = node.attrs && node.attrs.id ? node.attrs.id : "";
    for (const child of node.children || []) link(child, node);
  };
  link(body, null);
  globalThis.document = document;
}
"##;
}
