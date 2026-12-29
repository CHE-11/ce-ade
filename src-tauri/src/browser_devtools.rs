use crate::{app_settings, browser, browser_viewport::Preview};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{LazyLock, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, webview::WebviewBuilder};

#[cfg(all(test, windows))]
#[path = "browser_devtools_smoke.rs"]
mod smoke;

#[cfg(windows)]
fn debug_builder(
    builder: WebviewBuilder<tauri::Wry>,
    profile: PathBuf,
) -> WebviewBuilder<tauri::Wry> {
    builder
        .initialization_script(include_str!("browser_display_mode.js"))
        .data_directory(profile)
        .additional_browser_args("--remote-debugging-address=127.0.0.1 --remote-debugging-port=0")
}

#[derive(Default)]
struct Tab {
    owner: Option<String>,
    profile: Option<PathBuf>,
    inspector: Option<String>,
    inspector_zoom: Option<f64>,
    revision: u64,
    preview: Option<Preview>,
    viewport_script: Option<String>,
    placement: std::sync::Arc<Mutex<()>>,
}
impl Tab {
    fn finish_open(&mut self, id: &str, success: bool) -> bool {
        if self.inspector.as_deref() != Some(id) {
            return false;
        }
        if !success {
            self.inspector = None;
        }
        true
    }

    fn advance(&mut self, revision: u64) -> bool {
        if revision <= self.revision {
            return false;
        }
        self.revision = revision;
        true
    }
}

static TABS: LazyLock<Mutex<HashMap<String, Tab>>> = LazyLock::new(Default::default);
fn tabs() -> std::sync::MutexGuard<'static, HashMap<String, Tab>> {
    TABS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn configure(
    app: &AppHandle,
    builder: WebviewBuilder<tauri::Wry>,
) -> Result<(WebviewBuilder<tauri::Wry>, Option<PathBuf>), String> {
    #[cfg(windows)]
    if app_settings::browser_debug_preference(app, None).unwrap_or(false) {
        let profile = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?
            .join(if cfg!(debug_assertions) {
                "browser-debug-dev"
            } else {
                "browser-debug"
            });
        std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
        return Ok((debug_builder(builder, profile.clone()), Some(profile)));
    }
    Ok((builder, None))
}
pub fn register(label: String, profile: Option<PathBuf>) {
    // A detached empty tab already has an owner before its first navigation.
    let mut all = tabs();
    let owner = all.get(&label).and_then(|tab| tab.owner.clone());
    all.insert(label, Tab { owner, profile, ..Default::default() });
}
pub fn remove(app: &AppHandle, label: &str) {
    let tab = tabs().remove(label);
    if let Some(view) = tab
        .and_then(|t| t.inspector)
        .and_then(|id| app.get_webview(&id))
    {
        let _ = view.close();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    supported: bool,
    enabled: bool,
    reopen: bool,
}
#[tauri::command]
pub async fn browser_devtools_capabilities(
    app: AppHandle,
    label: Option<String>,
) -> Result<Capabilities, String> {
    let enabled = cfg!(windows) && app_settings::browser_debug_preference(&app, None)?;
    let reopen = label.is_some_and(|id| {
        tabs()
            .get(&id)
            .is_some_and(|t| t.profile.is_some() != enabled)
    });
    Ok(Capabilities {
        supported: cfg!(windows),
        enabled,
        reopen,
    })
}

fn can_change_debugging(view: &str, window: &str, has_owner: impl FnOnce(&str) -> bool) -> bool {
    if view != window {
        return false;
    }
    if view == "main" {
        return true;
    }
    let Some(owner) = view.strip_prefix("settings-") else {
        return false;
    };
    (owner == "main" || crate::window_registry::is_workspace(owner)) && has_owner(owner)
}

#[tauri::command]
pub async fn browser_debug_preference(
    app: AppHandle,
    webview: tauri::Webview,
    enabled: bool,
) -> Result<bool, String> {
    if !cfg!(windows)
        || !can_change_debugging(webview.label(), webview.window().label(), |owner| {
            app.get_webview(owner).is_some_and(|view| view.window().label() == owner)
        })
    {
        return Err("This window does not have permission to change the DevTools setting.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app_settings::browser_debug_preference(&app, Some(enabled))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(any(windows, test))]
fn port(text: &str) -> Option<u16> {
    text.lines().next()?.trim().parse().ok().filter(|n| *n > 0)
}
#[cfg(any(windows, test))]
fn inspector_url(port: u16, response: &str) -> Result<url::Url, String> {
    let info: serde_json::Value = serde_json::from_str(response).map_err(|e| e.to_string())?;
    let id = info["targetInfo"]["targetId"]
        .as_str()
        .filter(|id| id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("No unique browser target. Reload the page and retry.")?;
    url::Url::parse(&format!("http://127.0.0.1:{port}/devtools/devtools_app.html?panel=elements&ws=127.0.0.1:{port}/devtools/page/{id}")).map_err(|e|e.to_string())
}
#[cfg(any(windows, test))]
fn has_target(url: &url::Url, targets: &[serde_json::Value]) -> bool {
    let Some(id) = url
        .query()
        .and_then(|q| q.rsplit_once('/'))
        .map(|(_, id)| id)
    else {
        return false;
    };
    targets
        .iter()
        .filter(|t| t["id"].as_str() == Some(id) && t["type"] == "page")
        .count()
        == 1
}

#[cfg(windows)]
fn attach(app: &AppHandle, label: &str, profile: PathBuf, id: &str) -> Result<(), String> {
    use tauri::webview::{NewWindowResponse, PermissionResponse};
    let page = app.get_webview(label).ok_or("Page closed")?;
    let info = browser::protocol(&page, "Target.getTargetInfo", "{}".into())?;
    let port = (0..30)
        .find_map(|_| {
            let n = ["EBWebView/DevToolsActivePort", "DevToolsActivePort"]
                .iter()
                .find_map(|p| {
                    std::fs::read_to_string(profile.join(p))
                        .ok()
                        .and_then(|s| port(&s))
                });
            if n.is_none() {
                std::thread::sleep(std::time::Duration::from_millis(100))
            }
            n
        })
        .ok_or("Edge debugging endpoint unavailable. Reopen this tab or use native tools.")?;
    let url = inspector_url(port, &info)?;
    // Only load the local inspector once this runtime advertises the exact page.
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;
    let targets = tauri::async_runtime::block_on(async {
        client
            .get(format!("http://127.0.0.1:{port}/json/list"))
            .send()
            .await?
            .error_for_status()?
            .json::<Vec<serde_json::Value>>()
            .await
    })
    .map_err(|e| format!("Cannot connect to the Edge inspector. {e}"))?;
    if !has_target(&url, &targets) {
        return Err("Edge has no matching target for this page. Reload and retry.".into());
    }
    let (ready, loaded) = std::sync::mpsc::channel();
    let expected = url.clone();
    let builder = WebviewBuilder::new(id, tauri::WebviewUrl::External(url.clone()))
        .initialization_script(browser::REMOTE_DEVTOOLS_SHORTCUT)
        .data_directory(profile.with_file_name(if cfg!(debug_assertions) {
            "browser-inspector-dev"
        } else {
            "browser-inspector"
        }))
        .focused(false)
        .on_page_load(move |_, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished && event.url() == &expected
            {
                let _ = ready.send(());
            }
        })
        .on_navigation(move |target| target == &url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_permission_request(|_, _| PermissionResponse::Deny);
    let view = page.window()
        .add_child(
            builder,
            tauri::LogicalPosition::new(-100., -100.),
            tauri::LogicalSize::new(10., 10.),
        )
        .map_err(|e| e.to_string())?;
    browser::install_workbench_shortcuts(&view, Some(label));
    view.hide().map_err(|e| e.to_string())?;
    loaded
        .recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|_| "Edge inspector did not load. Retry or use native DevTools.".to_string())
}
#[cfg(not(windows))]
fn attach(_: &AppHandle, _: &str, _: PathBuf, _: &str) -> Result<(), String> {
    Err("Use native DevTools on this platform.".into())
}

#[tauri::command]
pub async fn browser_devtools_open(app: AppHandle, label: String) -> Result<(), String> {
    browser::require_label(&label)?;
    if !app_settings::browser_debug_preference(&app, None)? {
        return Err("Enable embedded debugging in Browser settings.".into());
    }
    let id = format!("inspector-{}", {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    });
    let profile = {
        let mut all = tabs();
        let tab = all.get_mut(&label).ok_or("Page unavailable")?;
        let profile = tab
            .profile
            .clone()
            .ok_or("Reopen this browser tab to enable debugging.")?;
        if tab.inspector.is_some() {
            return Err("Inspector already opening.".into());
        }
        tab.inspector = Some(id.clone());
        tab.inspector_zoom = None;
        profile
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = attach(&app, &label, profile, &id);
        let current = tabs()
            .get_mut(&label)
            .is_some_and(|tab| tab.finish_open(&id, result.is_ok()));
        if !current || result.is_err() {
            if let Some(v) = app.get_webview(&id) {
                let _ = v.close();
            }
        }
        if !current {
            return Err("Inspector closed".into());
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browser_devtools_close(app: AppHandle, label: String) -> Result<(), String> {
    browser::require_label(&label)?;
    let id = tabs().get_mut(&label).and_then(|t| t.inspector.take());
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(v) = id.and_then(|id| app.get_webview(&id)) {
            v.close().map_err(|e| e.to_string())?
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Deserialize)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
impl Bounds {
    fn show(&self, v: &tauri::Webview) -> Result<(), String> {
        let (x, y, w, h) = browser::finite_box(self.x, self.y, self.width, self.height)?;
        browser::place(v, x, y, w, h, true)
    }
}
#[derive(Deserialize)]
struct InspectorLayout {
    #[serde(flatten)]
    bounds: Bounds,
    zoom: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    page: Bounds,
    inspector: Option<InspectorLayout>,
    viewport: Option<Preview>,
    visible: bool,
    revision: u64,
    zoom: f64,
}

// WebView2 can reset safe-area overrides on a document change. Serialize
// refresh with layout so that closing the preview always wins over a reload.
pub(crate) fn refresh_preview(page: tauri::Webview) {
    let Some(lock) = tabs().get(page.label()).map(|t| t.placement.clone()) else {
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let preview = tabs().get(page.label()).and_then(|t| t.preview.clone());
        if let Some(p) = preview {
            if let Err(error) = crate::browser_viewport::refresh(&page, &p) {
                eprintln!("Could not refresh preview: {error}");
            }
        }
    });
}

pub fn release_windows(app: &AppHandle, owner: &str) {
    if let Some(label) = owner.strip_prefix("float-") {
        // Normal docking clears owner before destroying the empty host.
        let origin = tabs().get_mut(label).and_then(|tab| tab.owner.take());
        if let Some(origin) = origin {
            remove(app, label);
            let _ = app.emit_to(origin, "browser-host-lost", label);
        }
        return;
    }
    let labels: Vec<_> = tabs().iter().filter(|(_, tab)| tab.owner.as_deref() == Some(owner))
        .map(|(label, _)| format!("float-{label}")).collect();
    for label in labels {
        if let Some(window) = app.get_window(&label) {
            let _ = window.destroy();
        }
    }
}

fn transfer(app: &AppHandle, label: &str, source: &tauri::Window, target: &tauri::Window) -> Result<(), String> {
    let page = app.get_webview(label).ok_or("Page closed")?;
    let lock = tabs().get(label).ok_or("Tab closed")?.placement.clone();
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if page.window().label() != source.label() {
        return Err("Browser window changed".into());
    }
    let id = tabs().get(label).ok_or("Tab closed")?.inspector.clone();
    let inspector = id.map(|id| app.get_webview(&id).ok_or("Inspector still opening")).transpose()?;
    let views = std::iter::once(&page).chain(inspector.iter()).collect::<Vec<_>>();
    for (index, view) in views.iter().enumerate() {
        if let Err(error) = view.hide().and_then(|_| view.reparent(target)) {
            for previous in &views[..=index] {
                let _ = previous.reparent(source);
                let _ = previous.show();
            }
            return Err(error.to_string());
        }
    }
    if let Some(tab) = tabs().get_mut(label) {
        tab.revision = 0;
        tab.owner = target.label().starts_with("float-").then(|| source.label().into());
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_window(app: AppHandle, webview: tauri::Webview, label: String, detach: bool, empty: bool) -> Result<bool, String> {
    browser::require_label(&label)?;
    let owner = webview.window();
    if webview.label() != owner.label() || !(owner.label() == "main" || owner.label().starts_with("workspace-")) {
        return Err("Only an editor can move a browser".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!("float-{label}");
        if !detach {
            if tabs().get(&label).and_then(|t| t.owner.clone()).as_deref() != Some(owner.label()) {
                return Err("Browser belongs to another editor".into());
            }
            let window = app.get_window(&name).ok_or("Browser window closed")?;
            let live = app.get_webview(&label).is_some();
            if live {
                transfer(&app, &label, &window, &owner)?;
            } else {
                tabs().remove(&label);
            }
            let _ = window.destroy();
            return Ok(live);
        }
        // Share the editor's configured WebView2 data directory for the control channel.
        let mut config = app.config().app.windows.first().cloned().ok_or("Missing window configuration")?;
        config.label = name.clone();
        config.visible = false;
        config.decorations = true;
        config.resizable = true;
        config.width = 1080.;
        config.height = 760.;
        config.min_width = Some(480.);
        config.min_height = Some(320.);
        config.title = "Browser".into();
        let host = tauri::WebviewWindowBuilder::from_config(&app, &config)
            .and_then(|builder| builder.build()).map_err(|e| e.to_string())?;
        if let Ok(point) = app.cursor_position() {
            if let Ok(Some(monitor)) = app.monitor_from_point(point.x, point.y) {
                let area = monitor.work_area();
                let scale = monitor.scale_factor();
                let w = (1080. * scale).min(area.size.width as f64);
                let h = (760. * scale).min(area.size.height as f64);
                let x = area.position.x as f64;
                let y = area.position.y as f64;
                let _ = host.set_position(tauri::PhysicalPosition::new(
                    (point.x - w / 2.).clamp(x, x + area.size.width as f64 - w) as i32,
                    (point.y - 24.).clamp(y, y + area.size.height as f64 - h) as i32));
                let _ = host.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
            }
        }
        let target = app.get_window(&name).ok_or("Browser window closed")?;
        if empty && app.get_webview(&label).is_none() {
            tabs().insert(label, Tab { owner: Some(owner.label().into()), ..Default::default() });
            return Ok(false);
        }
        if let Err(error) = transfer(&app, &label, &owner, &target) {
            let _ = host.destroy();
            return Err(error);
        }
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browser_surface_layout(
    window: tauri::Window,
    app: AppHandle,
    label: String,
    layout: Layout,
) -> Result<(), String> {
    browser::require_label(&label)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(page) = app.get_webview(&label) else {
            return Ok(());
        };
        let Some(lock) = tabs().get(&label).map(|t| t.placement.clone()) else {
            return Ok(());
        };
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        if page.window().label() != window.label() { return Ok(()); }
        let (id, inspector_zoom, previous, mut script) = {
            let mut all = tabs();
            let Some(t) = all.get_mut(&label) else {
                return Ok(());
            };
            if !t.advance(layout.revision) {
                return Ok(());
            }
            (t.inspector.clone(), t.inspector_zoom, t.preview.clone(), t.viewport_script.clone())
        };
        let inspector = id.and_then(|id| app.get_webview(&id));
        if let Some(view) = &inspector {
            if let Some(panel) = layout.inspector.as_ref().filter(|_| layout.visible) {
                if inspector_zoom != Some(panel.zoom) {
                    browser::validate_zoom(panel.zoom)?;
                    view.set_zoom(panel.zoom).map_err(|e| e.to_string())?;
                    if let Some(tab) = tabs().get_mut(&label) {
                        if tab.inspector.as_deref() == Some(view.label()) {
                            tab.inspector_zoom = Some(panel.zoom);
                        }
                    }
                }
                panel.bounds.show(view)?
            } else {
                view.hide().map_err(|e| e.to_string())?
            }
        }
        if !layout.visible {
            return page.hide().map_err(|e| e.to_string());
        }
        layout.page.show(&page)?;
        let next = layout.viewport.filter(|_| inspector.is_some());
        if next != previous {
            let result = crate::browser_viewport::apply(
                &page, next.as_ref(), layout.zoom, previous.as_ref(), &mut script,
            );
            if let Some(t) = tabs().get_mut(&label) {
                t.viewport_script = script;
                if result.is_ok() {
                    t.preview = next;
                }
            }
            result?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn debugging_caller_requires_matching_window_and_live_owner() {
        assert!(can_change_debugging("main", "main", |_| false));
        for owner in ["main", "workspace-chat-1", "workspace-agent-2", "workspace-dashboard-3"] {
            let view = format!("settings-{owner}");
            assert!(can_change_debugging(&view, &view, |label| label == owner));
            assert!(!can_change_debugging(&view, &view, |_| false));
            assert!(!can_change_debugging(&view, owner, |_| true));
        }
        assert!(!can_change_debugging("main", "settings-main", |_| true));
        for view in [
            "browser-b0000000000000001", "inspector-1", "float-browser-1",
            "workspace-chat-1", "settings-unknown", "settings-float-browser-1",
            "settings-workspace-other-1", "settings-workspace-chat-0",
            "settings-workspace-chat-01", "settings-workspace-chat-+1",
            "settings-workspace-agent-", "settings-workspace-dashboard-3-extra",
        ] {
            assert!(!can_change_debugging(view, view, |_| true), "{view}");
        }
    }

    #[test]
    fn target_identity() {
        let a = inspector_url(
            1234,
            r#"{"targetInfo":{"targetId":"1234567890abcdef1234567890abcdef"}}"#,
        )
        .unwrap();
        assert_eq!(a.host_str(), Some("127.0.0.1"));
        assert!(inspector_url(1234, r#"{"targetInfo":{"url":"https://example.com"}}"#).is_err());
        assert!(inspector_url(1234, r#"{"targetInfo":{"targetId":"x&ws=bad"}}"#).is_err());
        assert!(browser::require_label("main").is_err());
        let page = serde_json::json!({"id":"1234567890abcdef1234567890abcdef","type":"page","url":"https://example.com"});
        let other = serde_json::json!({"id":"unrelated","type":"page","url":"https://example.com"});
        assert!(has_target(&a, &[other.clone(), page.clone()]));
        assert!(!has_target(&a, &[other]));
        assert!(!has_target(&a, &[page.clone(), page]));
    }
    #[test]
    fn closed_inspector_cannot_complete_a_new_request() {
        let mut tab = Tab::default();
        assert!(!tab.finish_open("old", true));
        tab.inspector = Some("new".into());
        assert!(!tab.finish_open("old", false));
        assert!(tab.finish_open("new", true));
        assert_eq!(tab.inspector.as_deref(), Some("new"));
        assert!(tab.finish_open("new", false));
        assert!(tab.inspector.is_none());
    }

    #[test]
    fn rejects_stale_layout() {
        let mut tab = Tab::default();
        assert!(tab.advance(7));
        assert!(!tab.advance(6));
        assert!(!tab.advance(7));
        assert!(tab.advance(8));
    }

    #[test]
    fn active_port() {
        assert_eq!(port("1234\n/devtools/browser/x"), Some(1234));
        for bad in ["", "0", "65536", "bad"] {
            assert_eq!(port(bad), None)
        }
    }
}
