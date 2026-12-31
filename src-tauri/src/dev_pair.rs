//! The two test desktops must never inherit the ordinary debug profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    Controller,
    Agent,
}

pub(crate) fn role() -> Option<Role> {
    static ROLE: std::sync::OnceLock<Option<Role>> = std::sync::OnceLock::new();
    *ROLE.get_or_init(|| {
        if !cfg!(debug_assertions) { return None; }
        match std::env::var("CE_ADE_DEV_PAIR").as_deref() {
            Ok("controller") => Some(Role::Controller),
            Ok("agent") => Some(Role::Agent),
            _ => None,
        }
    })
}

pub(crate) fn profile() -> &'static str {
    match role() {
        Some(Role::Controller) => "ce-ade-dev-controller",
        Some(Role::Agent) => "ce-ade-dev-agent",
        None if cfg!(debug_assertions) => "ce-ade-dev",
        None => "ce-ade",
    }
}

#[cfg(debug_assertions)]
impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Self::Controller => "controller",
            Self::Agent => "agent",
        }
    }

    pub fn feedback_port(self) -> u16 {
        match self {
            Self::Controller => 1424,
            Self::Agent => 1423,
        }
    }

    pub fn position(self, window: &tauri::WebviewWindow) -> tauri::Result<()> {
        window.set_title(&format!("ce-ade (dev {self:?})"))?;
        window.unminimize()?;
        let Some(monitor) = window.current_monitor()? else { return Ok(()) };
        let area = monitor.work_area();
        let width = area.size.width / 2;
        let offset = if self == Self::Agent { width as i32 } else { 0 };
        window.set_size(tauri::PhysicalSize::new(width, area.size.height))?;
        window.set_position(tauri::PhysicalPosition::new(area.position.x + offset, area.position.y))
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    role: &'static str,
    key: String,
}

pub struct PairLaunch(Option<Launch>);

impl PairLaunch {
    pub fn read() -> Self {
        // Only the launcher pipes a per-process control key. Never forward it to
        // terminals, provider CLIs or the detached daemon in their environment.
        #[cfg(debug_assertions)]
        if let Some(role) = role()
            && std::env::var("CE_ADE_PAIR_PIPE").as_deref() == Ok("1")
        {
            use std::io::Read;
            let mut key = String::new();
            if std::io::stdin().take(65).read_to_string(&mut key).is_ok()
                && key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Self(Some(Launch { role: role.name(), key }));
            }
        }
        Self(None)
    }
}

#[tauri::command]
pub fn dev_pair_launch(window: tauri::Webview, launch: tauri::State<'_, PairLaunch>) -> Result<Option<Launch>, String> {
    if window.label() != "main" {
        return Ok(None);
    }
    Ok(launch.inner().0.clone())
}
