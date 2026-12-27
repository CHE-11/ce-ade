//! The daemon's tray icon. The window can crash or refuse to open while agents keep running,
//! so this is the way to see that the daemon is alive and to stop it.
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder, TrayIconEvent};

pub const TOOLTIP: &str = "ce-ade daemon";
pub const KILL: &str = "Kill daemon";
pub const FROM_TRAY: &str = "--from-tray";
const MODES: [(&str, &str); 4] = [
    ("Open Agent Mode", "agent"),
    ("Open Chat Mode", "chat"),
    ("Open Knowledge Mode", "knowledge"),
    ("Open Dumb Mode", "dumb"),
];
/// Keeps the icon's place in the tray when Windows can tell one signed build from the next.
const GUID: u128 = 0x6c3e_9a21_4b70_4f18_9d2a_7e5c_1b84_0f33;
const ICON_PNG: &[u8] = include_bytes!("../../icons/32x32.png");

pub struct Tray {
    _icon: TrayIcon,
    modes: Vec<(tray_icon::menu::MenuId, &'static str)>,
    kill: tray_icon::menu::MenuId,
}

/// Shows the tray icon. A failure leaves the daemon running without one.
pub fn attach() -> Option<Tray> {
    prepare();
    build().ok()
}

impl Tray {
    /// Handles tray input and returns true when the user chose to kill the daemon.
    pub fn kill_requested(&self) -> bool {
        pump();
        while TrayIconEvent::receiver().try_recv().is_ok() {}
        let mut kill = false;
        while let Ok(event) = MenuEvent::receiver().try_recv() {
            if event.id == self.kill {
                kill = true;
            } else if let Some((_, mode)) = self.modes.iter().find(|(id, _)| *id == event.id) {
                let mode = *mode;
                // Reap the launcher without blocking the daemon's message pump.
                std::thread::spawn(move || {
                    let result = std::env::var_os(super::launch::WINDOW_EXE)
                        .map(std::path::PathBuf::from)
                        .map_or_else(std::env::current_exe, Ok)
                        .and_then(|exe| std::process::Command::new(exe)
                            .env_remove(super::launch::WINDOW_EXE)
                            .args([FROM_TRAY, "--mode", mode])
                            .status());
                    if let Err(error) = result {
                        eprintln!("Cannot open {mode} mode: {error}");
                    }
                });
            }
        }
        kill
    }
}

fn build() -> Result<Tray, String> {
    let (rgba, width, height) = icon_rgba()?;
    let icon = Icon::from_rgba(rgba, width, height).map_err(|error| error.to_string())?;
    let menu = Menu::new();
    let mut modes = Vec::new();
    for (label, mode) in MODES {
        let item = MenuItem::new(label, true, None);
        menu.append(&item).map_err(|error| error.to_string())?;
        modes.push((item.id().clone(), mode));
    }
    menu.append(&PredefinedMenuItem::separator()).map_err(|error| error.to_string())?;
    let kill = MenuItem::new(KILL, true, None);
    menu.append(&kill).map_err(|error| error.to_string())?;
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip(TOOLTIP)
        .with_icon(icon)
        .with_menu_on_left_click(true)
        .with_menu_on_right_click(true)
        .with_guid(GUID)
        .build()
        .map_err(|error| error.to_string())?;
    Ok(Tray { _icon: tray, modes, kill: kill.id().clone() })
}

fn icon_rgba() -> Result<(Vec<u8>, u32, u32), String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(ICON_PNG));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let mut buf = vec![0; reader.output_buffer_size().ok_or("Could not read the daemon icon.")?];
    let info = reader.next_frame(&mut buf).map_err(|error| error.to_string())?;
    let bytes = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => bytes.to_vec(),
        png::ColorType::Rgb => bytes.chunks_exact(3).flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => bytes.chunks_exact(2).flat_map(|pixel| [pixel[0], pixel[0], pixel[0], pixel[1]]).collect(),
        png::ColorType::Grayscale => bytes.iter().flat_map(|value| [*value, *value, *value, 255]).collect(),
        _ => return Err("The daemon icon is not a supported PNG.".into()),
    };
    Ok((rgba, info.width, info.height))
}

fn prepare() {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
        let Some(mtm) = MainThreadMarker::new() else { return };
        let app = NSApplication::sharedApplication(mtm);
        let _ = app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
        app.finishLaunching();
    }
}

fn pump() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE};
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        use objc2_core_foundation::{kCFRunLoopDefaultMode, CFRunLoop};
        let _ = CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, 0.0, true);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn tray_icon_decodes() {
        let (rgba, width, height) = super::icon_rgba().unwrap();
        assert_eq!(rgba.len(), (width * height * 4) as usize);
        assert!(width > 0 && height > 0);
    }

    #[test]
    fn tray_labels_match_the_requested_copy() {
        assert_eq!(super::TOOLTIP, "ce-ade daemon");
        assert_eq!(super::KILL, "Kill daemon");
    }
}
