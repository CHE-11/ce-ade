//! The two test desktops must never inherit the ordinary debug profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    Pilot,
    Host,
}

pub(crate) fn role() -> Option<Role> {
    static ROLE: std::sync::OnceLock<Option<Role>> = std::sync::OnceLock::new();
    *ROLE.get_or_init(|| {
        if !cfg!(debug_assertions) { return None; }
        match std::env::var("CE_ADE_DEV_PAIR").as_deref() {
            Ok("pilot" | "controller") => Some(Role::Pilot),
            Ok("host" | "agent") => Some(Role::Host),
            _ => None,
        }
    })
}

pub(crate) fn profile() -> &'static str {
    match role() {
        // Keep existing debug identities, pairings and feedback files in place.
        Some(Role::Pilot) => "ce-ade-dev-controller",
        Some(Role::Host) => "ce-ade-dev-agent",
        None if cfg!(debug_assertions) => "ce-ade-dev",
        None => "ce-ade",
    }
}

#[cfg(debug_assertions)]
impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Self::Pilot => "pilot",
            Self::Host => "host",
        }
    }

    pub fn feedback_port(self) -> u16 {
        match self {
            Self::Pilot => 1424,
            Self::Host => 1423,
        }
    }

    pub fn position(self, window: &tauri::WebviewWindow) -> tauri::Result<()> {
        window.set_title(&format!("ce-ade (dev {self:?})"))?;
        window.unminimize()?;
        let Some(monitor) = window.current_monitor()? else { return Ok(()) };
        let area = monitor.work_area();
        let width = area.size.width / 2;
        let offset = if self == Self::Host { width as i32 } else { 0 };
        window.set_size(tauri::PhysicalSize::new(width, area.size.height))?;
        window.set_position(tauri::PhysicalPosition::new(area.position.x + offset, area.position.y))
    }
}

#[derive(serde::Serialize)]
pub struct Launch {
    role: &'static str,
    project: String,
}

/// Which test desktop this is, and the checkout it opens.
#[tauri::command]
pub fn dev_pair_launch() -> Option<Launch> {
    #[cfg(debug_assertions)]
    return role().map(|role| Launch {
        role: role.name(),
        project: std::env::var("CE_ADE_PAIR_PROJECT").unwrap_or_default(),
    });
    #[cfg(not(debug_assertions))]
    None
}
