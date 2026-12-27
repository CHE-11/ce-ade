#[cfg(all(test, windows))]
#[path = "windows_desktop.rs"]
mod desktop;

use crate::window_registry::{Writer, acquire, label};
use tauri::{AppHandle, Manager, Webview, WebviewWindow, WebviewWindowBuilder};

pub struct MainMode(pub Option<crate::cli::Mode>);

static WINDOW_MODES: LazyLock<Mutex<HashMap<String, crate::cli::Mode>>> = LazyLock::new(Default::default);
fn window_modes() -> std::sync::MutexGuard<'static, HashMap<String, crate::cli::Mode>> {
    WINDOW_MODES.lock().unwrap_or_else(|e| e.into_inner())
}

fn parse_mode(mode: &str) -> Option<crate::cli::Mode> {
    match mode {
        "agent" => Some(crate::cli::Mode::Agent),
        "dashboard" => Some(crate::cli::Mode::Dashboard),
        "chat" => Some(crate::cli::Mode::Chat),
        "knowledge" => Some(crate::cli::Mode::Knowledge),
        "dumb" => Some(crate::cli::Mode::Dumb),
        _ => None,
    }
}

fn infer_mode(label: &str, main_mode: Option<crate::cli::Mode>) -> Option<crate::cli::Mode> {
    if label == "main" {
        Some(main_mode.unwrap_or(crate::cli::Mode::Agent))
    } else if label.starts_with("workspace-agent-") {
        Some(crate::cli::Mode::Agent)
    } else if label.starts_with("workspace-dashboard-") {
        Some(crate::cli::Mode::Dashboard)
    } else if label.starts_with("workspace-chat-") {
        Some(crate::cli::Mode::Chat)
    } else if label.starts_with("workspace-knowledge-") {
        Some(crate::cli::Mode::Knowledge)
    } else if label.starts_with("workspace-dumb-") {
        Some(crate::cli::Mode::Dumb)
    } else {
        None
    }
}

fn resolve_mode(label: &str, main_mode: Option<crate::cli::Mode>, tracked: &HashMap<String, crate::cli::Mode>) -> Option<crate::cli::Mode> {
    tracked.get(label).copied().or_else(|| infer_mode(label, main_mode))
}

fn window_rank(label: &str) -> (u8, u64, &str) {
    if label == "main" {
        return (0, 0, label);
    }
    let id = label.rsplit_once('-').and_then(|(_, n)| n.parse::<u64>().ok()).unwrap_or(u64::MAX);
    (1, id, label)
}

#[derive(Debug, PartialEq, Eq)]
struct ExistingTarget {
    label: String,
    switch_mode: bool,
}

fn pick_existing_window(
    caller_mode: Option<crate::cli::Mode>,
    target_mode: crate::cli::Mode,
    open_windows: &[(&str, Option<crate::cli::Mode>)],
) -> Option<ExistingTarget> {
    use crate::cli::Mode;
    match target_mode {
        Mode::Dumb | Mode::Knowledge => {
            if caller_mode == Some(target_mode) {
                return None;
            }
            open_windows
                .iter()
                .filter(|(_, mode)| *mode == Some(target_mode))
                .min_by_key(|(label, _)| window_rank(label))
                .map(|(label, _)| ExistingTarget { label: (*label).to_owned(), switch_mode: false })
        }
        Mode::Agent | Mode::Chat | Mode::Dashboard => {
            if !matches!(caller_mode, Some(Mode::Dumb | Mode::Knowledge)) {
                return None;
            }
            open_windows
                .iter()
                .filter_map(|(label, mode)| match mode {
                    Some(current @ (Mode::Agent | Mode::Chat | Mode::Dashboard)) => Some((*label, *current)),
                    _ => None,
                })
                .min_by_key(|(label, current)| (*current != target_mode, window_rank(label)))
                .map(|(label, current)| ExistingTarget {
                    label: label.to_owned(),
                    switch_mode: current != target_mode,
                })
        }
    }
}

#[tauri::command]
pub fn set_window_mode(window: tauri::Window, mode: crate::cli::Mode) {
    window_modes().insert(window.label().to_owned(), mode);
    if let Err(error) = crate::window_identity::apply(&window, Some(mode)) {
        eprintln!("ce-ade could not update the window icon for {}: {error}", window.label());
    }
}

pub fn target(app: &AppHandle) -> Option<tauri::Window> {
    let windows = app.windows();
    let is_aux = |w: &&tauri::Window| w.label().starts_with("settings-") || w.label().starts_with("modes-");
    windows.values().filter(|w| !is_aux(w)).find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.get("main"))
        .or_else(|| windows.values().find(|w| !is_aux(w))).cloned()
}

/// The window that last ran a task or an agent turn, by project.
static TASK_WINDOWS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub fn note_task_window(project: &str, label: &str) {
    TASK_WINDOWS.lock().unwrap_or_else(|e| e.into_inner())
        .insert(crate::project_ade::project_key(project), label.to_owned());
}

/// The one window that opens terminals for this project's tasks. Every workbench window can
/// open them, including Knowledge windows, where the terminal panel is mounted but hidden.
pub fn task_window(app: &AppHandle, project: &str) -> Option<String> {
    let main_mode = app.try_state::<MainMode>().and_then(|state| state.0);
    let windows = app.windows();
    let noted = TASK_WINDOWS.lock().unwrap_or_else(|e| e.into_inner())
        .get(&crate::project_ade::project_key(project)).cloned();
    let focused = windows.values().find(|w| w.is_focused().unwrap_or(false)).map(|w| w.label().to_owned());
    let tracked = window_modes();
    let open: Vec<(&str, Option<crate::cli::Mode>)> = windows.keys()
        .map(|label| (label.as_str(), resolve_mode(label, main_mode, &tracked)))
        .collect();
    pick_task_window(noted.as_deref(), focused.as_deref(), &open)
}

fn pick_task_window(
    noted: Option<&str>,
    focused: Option<&str>,
    open: &[(&str, Option<crate::cli::Mode>)],
) -> Option<String> {
    use crate::cli::Mode;
    open.iter()
        .filter_map(|(label, mode)| {
            let hidden = match mode {
                Some(Mode::Agent | Mode::Chat | Mode::Dashboard) => false,
                Some(Mode::Knowledge) => true,
                Some(Mode::Dumb) | None => return None,
            };
            Some((hidden, noted != Some(*label), focused != Some(*label), *mode != Some(Mode::Agent), window_rank(label)))
        })
        .min()
        .map(|(.., (_, _, label))| label.to_owned())
}

pub fn configure(window: &WebviewWindow) -> tauri::Result<()> {
    let host = window.as_ref().window();
    crate::window_identity::set_icon(&host, crate::window_identity::DEFAULT_ICON)?;
    #[cfg(windows)]
    super::disable_webview_find(window);
    #[cfg(all(debug_assertions, not(windows)))]
    window.set_title("ce-ade (DEV MODE)")?;
    let main_mode = window.try_state::<MainMode>().and_then(|state| state.0);
    let mode = resolve_mode(window.label(), main_mode, &window_modes());
    crate::window_identity::apply(&host, mode)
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
pub async fn open_modes_window(app: AppHandle, window: tauri::Window) -> Result<String, String> {
    let label = format!("modes-{}", window.label());
    if let Some(existing) = app.get_webview_window(&label) {
        if existing.is_visible().map_err(|e| e.to_string())? {
            existing.unminimize().map_err(|e| e.to_string())?;
            existing.set_focus().map_err(|e| e.to_string())?;
        }
    } else {
        let modes = WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::default())
            .title("Modes — ce-ade")
            .visible(false)
            .decorations(false)
            .inner_size(1200., 800.)
            .min_inner_size(640., 480.)
            .center()
            .build()
            .map_err(|e| format!("Cannot open Modes: {e}"))?;
        configure(&modes).map_err(|e| e.to_string())?;
    }
    Ok(label)
}

#[tauri::command]
pub async fn new_window(app: AppHandle, window: tauri::Window, mode: String, launch: Option<crate::cli::CliOpen>) -> Result<String, String> {
    // A mode-chip activation has no payload. Explicit CLI launches and New Window
    // must still be able to create independent windows.
    if launch.is_none() && let Some(target_mode) = parse_mode(&mode) {
        let main_mode = app.try_state::<MainMode>().and_then(|state| state.0);
        let windows = app.windows();
        let existing_target = {
            let tracked = window_modes();
            let caller_mode = resolve_mode(window.label(), main_mode, &tracked);
            let candidates: Vec<(&str, Option<crate::cli::Mode>)> = windows
                .keys()
                .map(|label| (label.as_str(), resolve_mode(label, main_mode, &tracked)))
                .collect();
            pick_existing_window(caller_mode, target_mode, &candidates)
        };
        if let Some(target) = existing_target
            && let Some(existing) = windows.get(&target.label)
        {
            if target.switch_mode {
                window_modes().insert(target.label.clone(), target_mode);
                crate::cli::enqueue(&target.label, crate::cli::CliOpen {
                    mode: Some(target_mode),
                    ..Default::default()
                });
                let _ = app.emit_to(&target.label, "cli-open", ());
            }
            // A second click during startup must not reveal an unpainted webview.
            if existing.is_visible().map_err(|e| e.to_string())? {
                crate::reveal_main(existing).map_err(|e| e.to_string())?;
            }
            return Ok(target.label);
        }
    }
    create_workspace(app, Some(&window), mode, launch)
}

pub fn open_from_tray(app: AppHandle, mode: String) -> Result<(), String> {
    // Serialize lookup and creation so rapid clicks see the window just built.
    static OPEN: Mutex<()> = Mutex::new(());
    let _guard = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    let target = parse_mode(&mode).ok_or("Unknown tray mode")?;
    let main_mode = app.try_state::<MainMode>().and_then(|state| state.0);
    let windows = app.windows();
    let existing = {
        let tracked = window_modes();
        windows.values()
            .filter(|window| resolve_mode(window.label(), main_mode, &tracked) == Some(target))
            .min_by_key(|window| window_rank(window.label()))
    };
    if let Some(window) = existing {
        return crate::reveal_main(window).map_err(|e| e.to_string());
    }
    create_workspace(app, None, mode, None).map(drop)
}

fn create_workspace(app: AppHandle, parent: Option<&tauri::Window>, mode: String, launch: Option<crate::cli::CliOpen>) -> Result<String, String> {
    let mut config = app.config().app.windows.first().cloned().ok_or("Missing window configuration")?;
    config.label = label(&mode)?;
    // All modes reveal their window after React commits the themed workspace.
    config.visible = false;
    config.focus = false;
    if let Some(window) = parent
        && let (Ok(Some(monitor)), Ok(pos)) = (window.current_monitor(), window.outer_position()) {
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
    window_modes().remove(label);
    crate::window_identity::release(label);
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

#[test]
fn dashboard_uses_the_shared_workspace() {
    use crate::cli::Mode;
    assert_eq!(parse_mode("dashboard"), Some(Mode::Dashboard));
    assert_eq!(infer_mode("workspace-dashboard-1", None), Some(Mode::Dashboard));
    let main = ("main", Some(Mode::Agent));
    let dashboard = ("workspace-dashboard-1", Some(Mode::Dashboard));
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Dashboard, &[main]),
        Some(ExistingTarget { label: "main".into(), switch_mode: true }),
    );
    assert_eq!(
        pick_existing_window(Some(Mode::Dumb), Mode::Dashboard, &[main, dashboard]),
        Some(ExistingTarget { label: dashboard.0.into(), switch_mode: false }),
    );
    assert_eq!(pick_existing_window(Some(Mode::Dashboard), Mode::Dashboard, &[dashboard]), None);
}

#[test]
fn mode_tab_reuses_existing_agent_or_chat_window_from_dumb_or_knowledge() {
    use crate::cli::Mode;
    let windows = [
        ("main", Some(Mode::Agent)),
        ("workspace-knowledge-1", Some(Mode::Knowledge)),
        ("workspace-dumb-2", Some(Mode::Dumb)),
        ("settings-main", None),
    ];

    // Knowledge or Dumb clicking Agent reuses main without switching mode.
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Agent, &windows),
        Some(ExistingTarget { label: "main".into(), switch_mode: false }),
    );
    assert_eq!(
        pick_existing_window(Some(Mode::Dumb), Mode::Agent, &windows),
        Some(ExistingTarget { label: "main".into(), switch_mode: false }),
    );

    // Knowledge or Dumb clicking Chat reuses main and switches it to Chat.
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Chat, &windows),
        Some(ExistingTarget { label: "main".into(), switch_mode: true }),
    );
    assert_eq!(
        pick_existing_window(Some(Mode::Dumb), Mode::Chat, &windows),
        Some(ExistingTarget { label: "main".into(), switch_mode: true }),
    );

    // If both an Agent window and a Chat window exist, prefer the one already on that tab.
    let multi = [
        ("main", Some(Mode::Agent)),
        ("workspace-chat-1", Some(Mode::Chat)),
        ("workspace-knowledge-2", Some(Mode::Knowledge)),
    ];
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Chat, &multi),
        Some(ExistingTarget { label: "workspace-chat-1".into(), switch_mode: false }),
    );
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Agent, &multi),
        Some(ExistingTarget { label: "main".into(), switch_mode: false }),
    );

    // When no Agent/Chat window exists, return None so a new window is opened.
    let only_dedicated = [
        ("main", Some(Mode::Knowledge)),
        ("workspace-dumb-1", Some(Mode::Dumb)),
        ("settings-main", None),
    ];
    assert_eq!(pick_existing_window(Some(Mode::Knowledge), Mode::Agent, &only_dedicated), None);
    assert_eq!(pick_existing_window(Some(Mode::Knowledge), Mode::Chat, &only_dedicated), None);
    assert_eq!(pick_existing_window(Some(Mode::Dumb), Mode::Agent, &only_dedicated), None);
    assert_eq!(pick_existing_window(Some(Mode::Dumb), Mode::Chat, &only_dedicated), None);

    // New Window from an Agent or Chat window must still open a new window.
    assert_eq!(pick_existing_window(Some(Mode::Agent), Mode::Agent, &windows), None);
    assert_eq!(pick_existing_window(Some(Mode::Agent), Mode::Chat, &windows), None);
    assert_eq!(pick_existing_window(Some(Mode::Chat), Mode::Chat, &multi), None);
    assert_eq!(pick_existing_window(Some(Mode::Chat), Mode::Agent, &multi), None);

    // New Window from Knowledge or Dumb into the same mode still opens a new window.
    assert_eq!(pick_existing_window(Some(Mode::Knowledge), Mode::Knowledge, &windows), None);
    assert_eq!(pick_existing_window(Some(Mode::Dumb), Mode::Dumb, &windows), None);

    // Cross-mode Knowledge <-> Dumb still reuses existing windows.
    assert_eq!(
        pick_existing_window(Some(Mode::Knowledge), Mode::Dumb, &windows),
        Some(ExistingTarget { label: "workspace-dumb-2".into(), switch_mode: false }),
    );
    assert_eq!(
        pick_existing_window(Some(Mode::Dumb), Mode::Knowledge, &windows),
        Some(ExistingTarget { label: "workspace-knowledge-1".into(), switch_mode: false }),
    );
}

#[test]
fn tasks_open_in_one_window_that_can_show_them() {
    use crate::cli::Mode;
    let pick = pick_task_window;
    let open = [
        ("workspace-knowledge-1", Some(Mode::Knowledge)),
        ("main", Some(Mode::Agent)),
        ("workspace-agent-2", Some(Mode::Agent)),
        ("workspace-dumb-3", Some(Mode::Dumb)),
        ("modes-main", None),
    ];
    // The window that started the run wins, even after focus moves elsewhere.
    assert_eq!(pick(Some("workspace-agent-2"), Some("main"), &open).as_deref(), Some("workspace-agent-2"));
    // A Knowledge window hides its terminals, so it never wins over a visible workspace.
    assert_eq!(pick(Some("workspace-knowledge-1"), Some("workspace-knowledge-1"), &open).as_deref(), Some("main"));
    // A closed window is skipped.
    assert_eq!(pick(Some("workspace-agent-9"), Some("workspace-agent-2"), &open).as_deref(), Some("workspace-agent-2"));
    assert_eq!(pick(None, None, &open).as_deref(), Some("main"));
    assert_eq!(pick(None, None, &open[..1]).as_deref(), Some("workspace-knowledge-1"));
    assert_eq!(pick(None, Some("workspace-dumb-3"), &open[3..]), None);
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
