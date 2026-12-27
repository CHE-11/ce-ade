//! Knowledge and Dumb windows present themselves as their own app: a separate name,
//! icon and, on Windows, a separate taskbar button.
use crate::cli::Mode;
use std::{collections::HashMap, sync::{LazyLock, Mutex, MutexGuard}};
use tauri::{Manager, Window, image::Image};

const DEFAULT_NAME: &str = "ce-ade";
pub const DEFAULT_ICON: &[u8] = include_bytes!("../icons/icon.png");

#[cfg_attr(not(windows), allow(dead_code))]
struct Identity {
    /// Appended to the bundle identifier to form the AppUserModelID.
    id: &'static str,
    name: &'static str,
    icon: &'static [u8],
    /// Starts this mode again from a pinned taskbar button.
    flag: &'static str,
    /// The icon's resource ID in the executable. Keep in step with build.rs.
    resource: u16,
}

static KNOWLEDGE: Identity = Identity {
    id: "knowledge",
    name: "Knowledge — ce-ade",
    icon: include_bytes!("../icons/knowledge/icon.png"),
    flag: "--knowledge-mode",
    resource: 32601,
};

static DUMB: Identity = Identity {
    id: "dumb",
    name: "Dumb — ce-ade",
    icon: include_bytes!("../icons/dumb/icon.png"),
    flag: "--dumb-mode",
    resource: 32602,
};

fn identity(mode: Option<Mode>) -> Option<&'static Identity> {
    match mode? {
        Mode::Knowledge => Some(&KNOWLEDGE),
        Mode::Dumb => Some(&DUMB),
        Mode::Agent | Mode::Chat | Mode::Dashboard => None,
    }
}

struct Applied {
    id: &'static str,
    #[cfg(windows)]
    hwnd: isize,
}

/// Windows that currently have their own identity, by label.
static APPLIED: LazyLock<Mutex<HashMap<String, Applied>>> = LazyLock::new(Default::default);
fn applied() -> MutexGuard<'static, HashMap<String, Applied>> {
    APPLIED.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn set_icon(window: &Window, png: &[u8]) -> tauri::Result<()> {
    let icon = Image::from_bytes(png)?;
    #[cfg(debug_assertions)]
    let icon = crate::dev_taskbar_icon(&icon);
    window.set_icon(icon)
}

fn title(name: &str) -> String {
    let suffix = match (cfg!(debug_assertions), cfg!(windows)) {
        (false, _) => "",
        (true, true) => " (dev)",
        (true, false) => " (DEV MODE)",
    };
    format!("{name}{suffix}")
}

/// Matches the window's name, icon and taskbar button to its mode. Does nothing when they
/// already match, so callers can report the same mode repeatedly.
pub fn apply(window: &Window, mode: Option<Mode>) -> tauri::Result<()> {
    let next = identity(mode);
    #[cfg(windows)]
    let hwnd = window.hwnd()?.0 as isize;
    // Release the lock before touching the window. Those calls can wait on the main thread.
    let previous = {
        let mut applied = applied();
        match next {
            Some(next) => applied.insert(window.label().to_owned(), Applied {
                id: next.id,
                #[cfg(windows)]
                hwnd,
            }),
            None => applied.remove(window.label()),
        }
    };
    if previous.map(|p| p.id) == next.map(|n| n.id) {
        return Ok(());
    }
    // The button is cosmetic, so a failure here must not stop the window from opening.
    #[cfg(windows)]
    if let Err(error) = match next {
        Some(next) => taskbar::separate(hwnd, &window.app_handle().config().identifier, next),
        None => taskbar::rejoin(hwnd),
    } {
        eprintln!("ce-ade could not change the taskbar button for {}: {error}", window.label());
    }
    let (name, icon) = next.map_or((DEFAULT_NAME, DEFAULT_ICON), |n| (n.name, n.icon));
    set_icon(window, icon)?;
    window.set_title(&title(name))
}

/// Windows keeps a window's taskbar properties allocated unless they are removed before it closes.
pub fn release(label: &str) {
    let removed = applied().remove(label);
    #[cfg(windows)]
    if let Some(window) = removed {
        let _ = taskbar::rejoin(window.hwnd);
    }
    #[cfg(not(windows))]
    drop(removed);
}

#[cfg(windows)]
mod taskbar {
    use super::{Identity, title};
    use win32::{
        Win32::{
            Foundation::{HWND, PROPERTYKEY},
            Storage::EnhancedStorage::{
                PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand,
                PKEY_AppUserModel_RelaunchDisplayNameResource, PKEY_AppUserModel_RelaunchIconResource,
            },
            System::{Com::StructuredStorage::PROPVARIANT, Variant::VT_LPWSTR},
            UI::Shell::{PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow}, SHStrDupW},
        },
        core::{HSTRING, Result},
    };

    pub(super) fn store(hwnd: isize) -> Result<IPropertyStore> {
        unsafe { SHGetPropertyStoreForWindow(HWND(hwnd as _)) }
    }

    /// The shell only accepts VT_LPWSTR here. PROPVARIANT frees the copy when it drops.
    fn text(value: &str) -> Result<PROPVARIANT> {
        let mut variant = PROPVARIANT::default();
        unsafe {
            let inner = &mut *variant.Anonymous.Anonymous;
            inner.Anonymous.pwszVal = SHStrDupW(&HSTRING::from(value))?;
            inner.vt = VT_LPWSTR;
        }
        Ok(variant)
    }

    /// Gives the window its own button, with the name, icon and command a pinned copy uses.
    pub(super) fn separate(hwnd: isize, app: &str, identity: &Identity) -> Result<()> {
        let store = store(hwnd)?;
        let set = |key: &PROPERTYKEY, value: &str| -> Result<()> {
            unsafe { store.SetValue(key, &text(value)?) }
        };
        if let Ok(exe) = std::env::current_exe() {
            let exe = exe.display();
            set(&PKEY_AppUserModel_RelaunchCommand, &format!("\"{exe}\" {}", identity.flag))?;
            set(&PKEY_AppUserModel_RelaunchDisplayNameResource, &title(identity.name))?;
            // The taskbar prefers this over the window's icon, which would hide the dev ring.
            if !cfg!(debug_assertions) {
                set(&PKEY_AppUserModel_RelaunchIconResource, &format!("{exe},-{}", identity.resource))?;
            }
        }
        // Last, because the taskbar regroups the window as soon as this changes.
        set(&PKEY_AppUserModel_ID, &format!("{app}.{}", identity.id))
    }

    /// Returns the window to the main ce-ade button.
    pub(super) fn rejoin(hwnd: isize) -> Result<()> {
        let store = store(hwnd)?;
        for key in [
            PKEY_AppUserModel_ID,
            PKEY_AppUserModel_RelaunchCommand,
            PKEY_AppUserModel_RelaunchDisplayNameResource,
            PKEY_AppUserModel_RelaunchIconResource,
        ] {
            unsafe { store.SetValue(&key, &PROPVARIANT::default()) }?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_knowledge_and_dumb_have_their_own_identity() {
        let id = |mode| identity(mode).map(|i| i.id);
        assert_eq!(id(Some(Mode::Knowledge)), Some("knowledge"));
        assert_eq!(id(Some(Mode::Dumb)), Some("dumb"));
        assert_eq!(id(Some(Mode::Agent)), None);
        assert_eq!(id(Some(Mode::Dashboard)), None);
        assert_eq!(id(Some(Mode::Chat)), None);
        assert_eq!(id(None), None);
        for item in [&KNOWLEDGE, &DUMB] {
            Image::from_bytes(item.icon).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_window_leaves_and_rejoins_the_main_taskbar_button() {
        use win32::{Win32::Storage::EnhancedStorage::*, core::BSTR};
        use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // Never shown, so the test does not touch the real taskbar.
        let hwnd = unsafe {
            CreateWindowExW(0, class.as_ptr(), std::ptr::null(), 0, 0, 0, 1, 1,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null())
        };
        assert!(!hwnd.is_null());
        let read = |key| {
            let value = unsafe { taskbar::store(hwnd as isize).unwrap().GetValue(&key) }.unwrap();
            if value.is_empty() { String::new() } else { BSTR::try_from(&value).unwrap().to_string() }
        };

        taskbar::separate(hwnd as isize, "com.example", &KNOWLEDGE).unwrap();
        assert_eq!(read(PKEY_AppUserModel_ID), "com.example.knowledge");
        assert!(read(PKEY_AppUserModel_RelaunchCommand).ends_with("\" --knowledge-mode"));
        let icon = read(PKEY_AppUserModel_RelaunchIconResource);
        if cfg!(debug_assertions) { assert_eq!(icon, "") } else { assert!(icon.ends_with(".exe,-32601")) }

        taskbar::rejoin(hwnd as isize).unwrap();
        assert_eq!(read(PKEY_AppUserModel_ID), "");
        assert_eq!(read(PKEY_AppUserModel_RelaunchCommand), "");
        unsafe { DestroyWindow(hwnd) };
    }
}
