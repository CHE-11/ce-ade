#[cfg(all(test, windows))]
#[path = "windows_desktop.rs"]
mod desktop;

use crate::window_registry::{Writer, acquire, label};
use tauri::{AppHandle, Manager, Webview, WebviewWindow, WebviewWindowBuilder};

pub struct MainMode(pub Option<crate::cli::Mode>);

pub fn target(app: &AppHandle) -> Option<tauri::Window> {
    let windows = app.windows();
    windows.values().filter(|w| !w.label().starts_with("settings-")).find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.get("main"))
        .or_else(|| windows.values().find(|w| !w.label().starts_with("settings-"))).cloned()
}

pub fn configure(window: &WebviewWindow) -> tauri::Result<()> {
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png"))?;
    #[cfg(debug_assertions)]
    let icon = super::dev_taskbar_icon(&icon);
    window.set_icon(icon)?;
    #[cfg(windows)]
    super::disable_webview_find(window);
    #[cfg(all(debug_assertions, not(windows)))]
    window.set_title("ce-ade (DEV MODE)")?;
    Ok(())
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle, window: tauri::Window) -> Result<String, String> {
    let label = format!("settings-{}", window.label());
    if let Some(existing) = app.get_webview_window(&label) {
        if existing.is_visible().map_err(|e| e.to_string())? {
            existing.unminimize().map_err(|e| e.to_string())?;
            existing.set_focus().map_err(|e| e.to_string())?;
        }
    } else {
        let settings = WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::default())
            .title("Settings — ce-ade")
            .visible(false)
            .decorations(false)
            .inner_size(1040., 760.)
            .min_inner_size(640., 480.)
            .center()
            .build()
            .map_err(|e| format!("Cannot open Settings: {e}"))?;
        configure(&settings).map_err(|e| e.to_string())?;
    }
    Ok(label)
}

#[tauri::command]
pub async fn new_window(app: AppHandle, window: tauri::Window, mode: String, launch: Option<crate::cli::CliOpen>) -> Result<String, String> {
    // A mode-chip activation has no payload. Explicit CLI launches and New Window
    // must still be able to create independent windows.
    if (mode == "dumb" || mode == "knowledge") && launch.is_none() {
        let target_mode = if mode == "dumb" { crate::cli::Mode::Dumb } else { crate::cli::Mode::Knowledge };
        let prefix = format!("workspace-{mode}-");
        let main_matches = app.state::<MainMode>().0 == Some(target_mode);
        let matches = |label: &str| label.starts_with(&prefix) || (main_matches && label == "main");
        if !matches(window.label()) {
            let windows = app.windows();
            if let Some(existing) = windows.values().find(|w| matches(w.label())) {
                // A second click during startup must not reveal an unpainted webview.
                if existing.is_visible().map_err(|e| e.to_string())? {
                    crate::reveal_main(existing).map_err(|e| e.to_string())?;
                }
                return Ok(existing.label().to_owned());
            }
        }
    }
    let mut config = app.config().app.windows.first().cloned().ok_or("Missing window configuration")?;
    config.label = label(&mode)?;
    // All modes reveal their window after React commits the themed workspace.
    config.visible = false;
    config.focus = false;
    if let (Ok(Some(monitor)), Ok(pos)) = (window.current_monitor(), window.outer_position()) {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let origin = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        let pos = pos.to_logical::<f64>(scale);
        config.width = config.width.min(size.width);
        config.height = config.height.min(size.height);
        config.x = Some((pos.x + 28.).clamp(origin.x, origin.x + (size.width - config.width)));
        config.y = Some((pos.y + 28.).clamp(origin.y, origin.y + (size.height - config.height)));
    }
    let builder = WebviewWindowBuilder::from_config(&app, &config)
        .map_err(|e| format!("Cannot configure window: {e}"))?
        .initialization_script("window.__ceSecondary = true;");
    if let Some(mut launch) = launch {
        launch.forwarded = false;
        crate::cli::enqueue(&config.label, launch);
    }
    let created = builder.build().map_err(|e| {
        crate::cli::take(&config.label);
        format!("Cannot open window: {e}")
    })?;
    if let Err(error) = configure(&created) {
        let _ = created.destroy();
        return Err(format!("Cannot initialize window: {error}"));
    }
    Ok(config.label)
}

use std::{collections::HashMap, sync::{LazyLock, Mutex}};
use tauri::Emitter;

#[derive(Hash, PartialEq, Eq, Clone, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Conversation {
    Agent { project: String, agent: String, session: String },
    Chat { folder: Option<String>, id: String },
}

impl Conversation {
    fn normalized(mut self) -> Self {
        let path = match &mut self {
            Self::Agent { project, .. } => Some(project),
            Self::Chat { folder, .. } => folder.as_mut(),
        };
        if let Some(value) = path {
            *value = crate::index::project_key(std::path::Path::new(value));
        }
        self
    }
}

type Registry = HashMap<Conversation, Writer>;
static WRITERS: LazyLock<Mutex<Registry>> = LazyLock::new(Default::default);
fn writers() -> std::sync::MutexGuard<'static, Registry> {
    WRITERS.lock().unwrap_or_else(|e| e.into_inner())
}

// Browser tabs add child webviews, so Tauri can no longer inject a WebviewWindow.
// Keep ownership keyed to the invoking editor webview's own label.
#[tauri::command]
pub fn conversation_access(window: Webview, key: Conversation, action: String, dirty: bool) -> Result<bool, String> {
    let key = key.normalized();
    let mut map = writers();
    let label = window.label();
    if action == "release" {
        if let Some(owner) = map.get_mut(&key).filter(|o| o.label == label) {
            owner.attached = false;
            if !owner.busy() { map.remove(&key); }
        } else { return Ok(false); }
    } else {
        let changed = map.get(&key).is_none_or(|o| o.label != label);
        if changed && map.contains_key(&key) && action != "take" { return Ok(false); }
        let owner = acquire(&mut map, key, label, action == "take")?;
        owner.attached = true;
        owner.dirty = dirty;
        if !changed { return Ok(true); }
    }
    drop(map);
    let _ = window.emit("writer-changed", ());
    Ok(action != "release")
}

pub fn release(label: &str) {
    let mut map = writers();
    for owner in map.values().filter(|o| o.label == label) {
        if let Some(turn) = &owner.turn { crate::ai_chat::abandon(turn); }
    }
    // Preserve in-flight native writes until their guards drop.
    for owner in map.values_mut().filter(|o| o.label == label && o.writes > 0) {
        owner.attached = false;
        owner.turn = None;
    }
    crate::window_registry::release(&mut map, label);
}

pub struct Write(Conversation, String, AppHandle);
impl Drop for Write {
    fn drop(&mut self) {
        let mut map = writers();
        if let Some(owner) = map.get_mut(&self.0).filter(|o| o.label == self.1) {
            owner.writes -= 1;
            if !owner.attached && !owner.busy() {
                map.remove(&self.0);
                drop(map);
                let _ = self.2.emit("writer-changed", ());
            }
        }
    }
}

fn begin(window: &Webview, key: Conversation) -> Result<Write, String> {
    let key = key.normalized();
    let mut map = writers();
    let owner = acquire(&mut map, key.clone(), window.label(), false)?;
    owner.writes += 1;
    Ok(Write(key, window.label().into(), window.app_handle().clone()))
}

pub fn agent(window: &Webview, project: &str, agent: &str, session: &str) -> Result<Write, String> {
    begin(window, Conversation::Agent { project: project.into(), agent: agent.into(), session: session.into() })
}

pub fn chat(window: &Webview, folder: &Option<String>, id: &str) -> Result<Write, String> {
    begin(window, Conversation::Chat { folder: folder.clone(), id: id.into() })
}

impl Write {
    pub fn pin(&self, turn: String) {
        if let Some(owner) = writers().get_mut(&self.0) { owner.turn = Some(turn); }
    }
}

pub fn finish(window: &Webview, turn: &str) -> Result<Write, String> {
    let mut map = writers();
    let (key, owner) = map.iter_mut().find(|(_, o)| o.turn.as_deref() == Some(turn) && o.label == window.label())
        .ok_or("This turn is not owned by this window.")?;
    owner.turn = None;
    owner.writes += 1;
    Ok(Write(key.clone(), window.label().into(), window.app_handle().clone()))
}

#[test]
fn writer_transfer_is_exclusive() {
    let mut map = Registry::new();
    let key = Conversation::Chat { folder: None, id: "1".into() };
    acquire(&mut map, key.clone(), "a", false).unwrap().writes = 1;
    assert!(acquire(&mut map, key.clone(), "b", true).is_err());
    map.get_mut(&key).unwrap().writes = 0;
    assert!(acquire(&mut map, key.clone(), "b", false).is_err());
    assert!(acquire(&mut map, key.clone(), "b", true).is_ok());
    assert!(acquire(&mut map, key, "a", false).is_err());
}

static TURNS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);
pub struct Turn(String);
impl Turn {
    pub fn new(label: &str, turn: &str) -> Self {
        TURNS.lock().unwrap_or_else(|e| e.into_inner()).insert(turn.into(), label.into());
        Self(turn.into())
    }
}
impl Drop for Turn {
    fn drop(&mut self) {
        TURNS.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}
pub fn emit_turn<T: serde::Serialize + Clone>(app: &AppHandle, turn: &str, event: &str, data: T) -> tauri::Result<()> {
    let label = TURNS.lock().unwrap_or_else(|e| e.into_inner()).get(turn).cloned();
    if let Some(tag) = crate::agents::backend::tag(turn) {
        let mut data = serde_json::to_value(data)?;
        tag.stamp(&mut data);
        return if let Some(label) = label { app.emit_to(label, event, data) } else { app.emit(event, data) };
    }
    if let Some(label) = label { app.emit_to(label, event, data) } else { app.emit(event, data) }
}

pub fn shows_turn(turn: &str) -> bool {
    TURNS.lock().unwrap_or_else(|e| e.into_inner()).contains_key(turn)
}

pub fn verify_turn(label: &str, turn: &str) -> Result<(), String> {
    if TURNS.lock().unwrap_or_else(|e| e.into_inner()).get(turn).is_some_and(|owner| owner != label) {
        return Err("Respond in the window running this turn.".into());
    }
    Ok(())
}

pub fn verify_chat(label: &str, turn: &str) -> Result<(), String> {
    if writers().values().any(|o| o.turn.as_deref() == Some(turn) && o.label != label) {
        return Err("Stop the reply in the window running it.".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowActivity {
    busy: bool,
    unsaved_draft: bool,
    last_workspace: bool,
}

pub fn last_workspace(app: &AppHandle, label: &str) -> bool {
    let workspace = |name: &str| name == "main" || name.starts_with("workspace-");
    workspace(label) && !app.windows().keys().any(|other| other != label && workspace(other))
}

#[tauri::command]
pub fn window_activity(window: Webview) -> Result<WindowActivity, String> {
    let map = writers();
    let mut owned = map.values().filter(|entry| entry.label == window.label());
    Ok(WindowActivity {
        last_workspace: last_workspace(window.app_handle(), window.label()),
        busy: owned.clone().any(Writer::busy),
        unsaved_draft: window.label() != "main" && owned.any(|entry| entry.dirty),
    })
}
