//! Desktop computer-use primitives for the `ce-ade-computer` MCP server.
//!
//! Provides screen and window capture, window management, program launching,
//! and synthetic mouse/keyboard input on Windows.

use std::collections::HashSet;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};

use crate::app_settings::McpServer;

pub const MCP_FLAG: &str = "--ce-ade-computer-mcp";
pub const SERVER_NAME: &str = "ce-ade-computer";

const DEFAULT_MAX_WIDTH: u32 = 1440;
const MIN_MAX_WIDTH: u32 = 320;
const MAX_MAX_WIDTH: u32 = 3840;
const PROTECTED_CLOSE: &str = "Computer use leaves applications that were already open when it started.";

#[derive(Default)]
struct ProtectedDesktop {
    hwnds: HashSet<isize>,
    pids: HashSet<u32>,
}

static OPEN_AT_START: OnceLock<Mutex<ProtectedDesktop>> = OnceLock::new();

fn protected_desktop() -> &'static Mutex<ProtectedDesktop> {
    OPEN_AT_START.get_or_init(|| Mutex::new(ProtectedDesktop::default()))
}

/// Records the windows and processes that were already open when computer use started.
pub fn protect_open_windows() {
    #[cfg(windows)]
    win::protect_open_windows();
}

pub(crate) fn session_computer_use(project: &str, agent: &str, session: &str) -> bool {
    let path = session_pref_path(project, agent, session);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.get("enabled").and_then(Value::as_bool))
        .unwrap_or(false)
}

pub(crate) fn set_session_computer_use(project: &str, agent: &str, session: &str, enabled: bool) -> Result<(), String> {
    let path = session_pref_path(project, agent, session);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("Could not save computer use for this chat: {error}"))?;
    }
    let body = json!({ "enabled": enabled }).to_string();
    crate::fs_edit::atomic_write(&path, body.as_bytes())
}

pub(crate) fn apply_prompt_computer_use(project: &str, agent: &str, session: &str, enabled: Option<bool>) {
    if let Some(enabled) = enabled {
        let _ = set_session_computer_use(project, agent, session, enabled);
    }
}

fn session_pref_path(project: &str, agent: &str, session: &str) -> PathBuf {
    let mut path = crate::project_ade::mcp_state_path(&format!("computer-use\0{project}\0{agent}\0{session}"));
    path.set_extension("computer-use.json");
    path
}

pub(crate) fn closes_foreground_window(keys: &str) -> bool {
    let Ok(chord) = parse_key_chord(keys) else {
        return false;
    };
    chord.modifiers.contains(&0x12) && chord.key == KeyStroke::Vk(0x73)
}

/// The stdio MCP server the agent service starts when computer use is enabled.
pub fn agent_server() -> Result<McpServer, String> {
    Ok(McpServer {
        id: SERVER_NAME.to_string(),
        name: SERVER_NAME.to_string(),
        enabled: true,
        transport: "stdio".to_string(),
        command: executable()?,
        args: vec![MCP_FLAG.to_string()],
        ..McpServer::default()
    })
}

fn executable() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|error| error.to_string())?;
    let text = path.display().to_string();
    Ok(text.strip_prefix(r"\\?\").unwrap_or(&text).to_string())
}

pub fn init_dpi_awareness() {
    #[cfg(windows)]
    win::init_dpi_awareness();
}

pub fn screen_info() -> Result<Value, String> {
    #[cfg(windows)]
    {
        win::screen_info()
    }
    #[cfg(not(windows))]
    {
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn screenshot_screen(args: &Value) -> Result<Value, String> {
    #[cfg(windows)]
    {
        win::screenshot_screen(args)
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn list_windows(args: &Value) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        win::list_windows(query)
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err("Computer use is currently supported on Windows.".into())
    }
}

#[tauri::command]
pub async fn pick_window_element(window: tauri::Window, full: bool) -> Result<Option<Value>, String> {
    #[cfg(not(windows))]
    {
        let _ = (window, full);
        Err("Desktop selection requires Windows.".into())
    }
    #[cfg(windows)]
    {
        let result = tauri::async_runtime::spawn_blocking(move || select_window_element(full))
            .await.map_err(|error| error.to_string())?;
        let _ = window.set_focus();
        result
    }
}

#[cfg(windows)]
fn select_window_element(full: bool) -> Result<Option<Value>, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    let shell = std::env::var_os("SystemRoot").ok_or("Windows system folder unavailable.")?;
    let output = Command::new(Path::new(&shell).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
        .creation_flags(0x08000000)
        .env("CE_ADE_PICK_FULL_WINDOW", if full { "1" } else { "0" })
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", include_str!("pick_window.ps1")])
        .output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("Cannot inspect this control. Select a regular, non-password control in a visible window.".into());
    }
    if output.stdout.is_empty() {
        return Ok(None);
    }
    let mut selected: Value = serde_json::from_slice(&output.stdout).map_err(|_| "Invalid Windows selection.")?;
    let mut shot = win::screenshot_window(&json!({
        "hwnd": selected["hwnd"], "maxWidth": 3840, "windowOnly": true
    }))?;
    shot.as_object_mut().unwrap().remove("text");
    selected["capture"] = shot;
    Ok(Some(selected))
}

pub fn screenshot_window(args: &Value) -> Result<Value, String> {
    #[cfg(windows)]
    {
        win::screenshot_window(args)
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn focus_window(args: &Value) -> Result<Value, String> {
    #[cfg(windows)]
    {
        win::focus_window(args)
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn launch_program(args: &Value) -> Result<Value, String> {
    let program = args
        .get("program")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Pass program to launch.".to_string())?;
    let launch_args: Vec<String> = args
        .get("args")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let working_dir = args
        .get("workingDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(dir) = working_dir {
        if !Path::new(dir).is_dir() {
            return Err(format!("Working directory does not exist: {dir}"));
        }
    }
    let wait_ms = args
        .get("waitMs")
        .and_then(Value::as_u64)
        .unwrap_or(400)
        .min(5000);

    #[cfg(windows)]
    {
        let result = win::launch_program(program, &launch_args, working_dir)?;
        if wait_ms > 0 {
            std::thread::sleep(Duration::from_millis(wait_ms));
        }
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        let _ = (program, launch_args, working_dir, wait_ms);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn mouse_move(args: &Value) -> Result<Value, String> {
    let x = required_coord(args, "x")?;
    let y = required_coord(args, "y")?;
    #[cfg(windows)]
    {
        win::mouse_move(x, y)
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn mouse_click(args: &Value) -> Result<Value, String> {
    let x = required_coord(args, "x")?;
    let y = required_coord(args, "y")?;
    let button = args
        .get("button")
        .and_then(Value::as_str)
        .unwrap_or("left")
        .trim()
        .to_ascii_lowercase();
    let clicks = args
        .get("clicks")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .clamp(1, 3) as u32;
    let modifiers: Vec<String> = args
        .get("modifiers")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    #[cfg(windows)]
    {
        if button == "left" && win::click_closes_protected(x, y) {
            return Err(PROTECTED_CLOSE.into());
        }
        win::mouse_click(x, y, &button, clicks, &modifiers)
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y, button, clicks, modifiers);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn mouse_drag(args: &Value) -> Result<Value, String> {
    let from_x = required_coord(args, "fromX")?;
    let from_y = required_coord(args, "fromY")?;
    let to_x = required_coord(args, "toX")?;
    let to_y = required_coord(args, "toY")?;
    let button = args
        .get("button")
        .and_then(Value::as_str)
        .unwrap_or("left")
        .trim()
        .to_ascii_lowercase();
    let duration_ms = args
        .get("durationMs")
        .and_then(Value::as_u64)
        .unwrap_or(250)
        .clamp(20, 5000);
    let steps = args
        .get("steps")
        .and_then(Value::as_u64)
        .unwrap_or(16)
        .clamp(2, 60) as u32;
    #[cfg(windows)]
    {
        win::mouse_drag(from_x, from_y, to_x, to_y, &button, duration_ms, steps)
    }
    #[cfg(not(windows))]
    {
        let _ = (from_x, from_y, to_x, to_y, button, duration_ms, steps);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn mouse_scroll(args: &Value) -> Result<Value, String> {
    let x = optional_coord(args, "x")?;
    let y = optional_coord(args, "y")?;
    let dx = args.get("dx").and_then(Value::as_i64).unwrap_or(0).clamp(-20, 20) as i32;
    let dy = args.get("dy").and_then(Value::as_i64).unwrap_or(0).clamp(-20, 20) as i32;
    if dx == 0 && dy == 0 {
        return Err("Pass non-zero dx or dy wheel notches.".into());
    }
    #[cfg(windows)]
    {
        win::mouse_scroll(x, y, dx, dy)
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y, dx, dy);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn keyboard_type(args: &Value) -> Result<Value, String> {
    let text = args
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| "Pass text to type.".to_string())?;
    let delay_ms = args
        .get("delayMs")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(200);
    #[cfg(windows)]
    {
        win::keyboard_type(text, delay_ms)
    }
    #[cfg(not(windows))]
    {
        let _ = (text, delay_ms);
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn keyboard_press(args: &Value) -> Result<Value, String> {
    let keys = args
        .get("keys")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Pass keys such as Enter, Ctrl+C, Alt+F4, or Win+R.".to_string())?;
    #[cfg(windows)]
    {
        if closes_foreground_window(keys) && win::foreground_is_protected() {
            return Err(PROTECTED_CLOSE.into());
        }
        win::keyboard_press(keys)
    }
    #[cfg(not(windows))]
    {
        let _ = keys;
        Err("Computer use is currently supported on Windows.".into())
    }
}

pub fn wait_computer(args: &Value) -> Result<Value, String> {
    let ms = args
        .get("ms")
        .and_then(Value::as_u64)
        .unwrap_or(500)
        .clamp(50, 10_000);
    std::thread::sleep(Duration::from_millis(ms));
    Ok(json!({ "waitedMs": ms }))
}

fn required_coord(args: &Value, key: &str) -> Result<i32, String> {
    let value = args
        .get(key)
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("Pass numeric {key}."))?;
    Ok(value.round() as i32)
}

fn optional_coord(args: &Value, key: &str) -> Result<Option<i32>, String> {
    let Some(raw) = args.get(key) else {
        return Ok(None);
    };
    if raw.is_null() {
        return Ok(None);
    }
    let value = raw
        .as_f64()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("{key} must be a number."))?;
    Ok(Some(value.round() as i32))
}

pub(crate) fn clamp_max_width(args: &Value) -> u32 {
    args.get("maxWidth")
        .and_then(Value::as_u64)
        .map(|w| w.clamp(u64::from(MIN_MAX_WIDTH), u64::from(MAX_MAX_WIDTH)) as u32)
        .unwrap_or(DEFAULT_MAX_WIDTH)
}

/// Converts top-down BGRA pixel buffer to RGB, optionally downscaling proportionally,
/// and encodes it as base64 PNG.
pub(crate) fn encode_bgra_png(
    bgra: &[u8],
    width: u32,
    height: u32,
    max_width: u32,
) -> Result<(String, u32, u32), String> {
    if width == 0 || height == 0 {
        return Err("Captured image has zero dimensions.".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| "Captured image is too large.".to_string())?;
    if bgra.len() < expected {
        return Err("Captured image buffer was truncated.".into());
    }

    let (out_w, out_h, rgb) = if width > max_width && max_width >= 64 {
        let target_w = max_width;
        let target_h = (((height as u64) * (target_w as u64) + (width as u64 / 2)) / (width as u64))
            .max(1) as u32;
        (target_w, target_h, downscale_bgra_to_rgb(bgra, width, height, target_w, target_h))
    } else {
        let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
        for px in bgra[..expected].chunks_exact(4) {
            rgb.push(px[2]);
            rgb.push(px[1]);
            rgb.push(px[0]);
        }
        (width, height, rgb)
    };

    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(Cursor::new(&mut png_bytes), out_w, out_h);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer
            .write_image_data(&rgb)
            .map_err(|e| e.to_string())?;
    }
    Ok((BASE64.encode(&png_bytes), out_w, out_h))
}

fn downscale_bgra_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    let mut rgb = Vec::with_capacity((dst_w as usize) * (dst_h as usize) * 3);
    let sw = src_w as usize;
    let sh = src_h as usize;
    let dw = dst_w as usize;
    let dh = dst_h as usize;
    for dy in 0..dh {
        let y0 = dy * sh / dh;
        let y1 = ((dy + 1) * sh / dh).max(y0 + 1).min(sh);
        for dx in 0..dw {
            let x0 = dx * sw / dw;
            let x1 = ((dx + 1) * sw / dw).max(x0 + 1).min(sw);
            let mut r_sum = 0u64;
            let mut g_sum = 0u64;
            let mut b_sum = 0u64;
            let mut count = 0u64;
            for sy in y0..y1 {
                let row_offset = sy * sw * 4;
                for sx in x0..x1 {
                    let idx = row_offset + sx * 4;
                    b_sum += u64::from(bgra[idx]);
                    g_sum += u64::from(bgra[idx + 1]);
                    r_sum += u64::from(bgra[idx + 2]);
                    count += 1;
                }
            }
            let count = count.max(1);
            rgb.push((r_sum / count) as u8);
            rgb.push((g_sum / count) as u8);
            rgb.push((b_sum / count) as u8);
        }
    }
    rgb
}

pub(crate) fn map_virtual_coord(coord: i32, origin: i32, span: i32) -> i32 {
    if span <= 1 {
        return 0;
    }
    let clamped = (coord - origin).clamp(0, span - 1) as i64;
    ((clamped * 65535 + ((span as i64 - 1) / 2)) / (span as i64 - 1)) as i32
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KeyChord {
    pub modifiers: Vec<u16>,
    pub key: KeyStroke,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum KeyStroke {
    Vk(u16),
    Unicode(u16),
}

pub(crate) fn parse_key_chord(raw: &str) -> Result<KeyChord, String> {
    let parts: Vec<&str> = raw
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return Err("Pass a key or chord such as Enter or Ctrl+C.".into());
    }
    let mut modifiers = Vec::new();
    for part in &parts[..parts.len() - 1] {
        let vk = modifier_vk(part).ok_or_else(|| format!("Unknown modifier key: {part}"))?;
        if !modifiers.contains(&vk) {
            modifiers.push(vk);
        }
    }
    let last = parts[parts.len() - 1];
    let key = primary_key_stroke(last)?;
    Ok(KeyChord { modifiers, key })
}

pub(crate) fn modifier_vk(name: &str) -> Option<u16> {
    match name.trim().to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some(0x11), // VK_CONTROL
        "shift" => Some(0x10),            // VK_SHIFT
        "alt" | "menu" => Some(0x12),     // VK_MENU
        "win" | "meta" | "super" | "cmd" | "command" => Some(0x5B), // VK_LWIN
        _ => None,
    }
}

fn primary_key_stroke(name: &str) -> Result<KeyStroke, String> {
    let lower = name.trim().to_ascii_lowercase();
    let vk = match lower.as_str() {
        "enter" | "return" => Some(0x0D),
        "esc" | "escape" => Some(0x1B),
        "tab" => Some(0x09),
        "backspace" | "bs" => Some(0x08),
        "space" | "spacebar" => Some(0x20),
        "delete" | "del" => Some(0x2E),
        "insert" | "ins" => Some(0x2D),
        "home" => Some(0x24),
        "end" => Some(0x23),
        "pageup" | "pgup" => Some(0x21),
        "pagedown" | "pgdn" => Some(0x22),
        "up" | "arrowup" => Some(0x26),
        "down" | "arrowdown" => Some(0x28),
        "left" | "arrowleft" => Some(0x25),
        "right" | "arrowright" => Some(0x27),
        "capslock" => Some(0x14),
        "printscreen" | "prtsc" => Some(0x2C),
        "ctrl" | "control" => Some(0x11),
        "shift" => Some(0x10),
        "alt" => Some(0x12),
        "win" | "meta" | "super" => Some(0x5B),
        _ => {
            if let Some(rest) = lower.strip_prefix('f') {
                if let Ok(num) = rest.parse::<u16>() {
                    if (1..=24).contains(&num) {
                        return Ok(KeyStroke::Vk(0x6F + num));
                    }
                }
            }
            None
        }
    };
    if let Some(vk) = vk {
        return Ok(KeyStroke::Vk(vk));
    }
    let mut chars = name.chars();
    let Some(ch) = chars.next() else {
        return Err("Empty key name.".into());
    };
    if chars.next().is_some() {
        return Err(format!("Unknown key: {name}"));
    }
    if ch.is_ascii_alphanumeric() {
        return Ok(KeyStroke::Vk(ch.to_ascii_uppercase() as u16));
    }
    let mut buf = [0u16; 2];
    let encoded = ch.encode_utf16(&mut buf);
    Ok(KeyStroke::Unicode(encoded[0]))
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    use serde_json::{Value, json};

    use super::{
        KeyStroke, clamp_max_width, encode_bgra_png, map_virtual_coord, modifier_vk, parse_key_chord,
    };

    type Hwnd = isize;
    type Hdc = isize;
    type Hbitmap = isize;
    type Hgdiobj = isize;
    type Handle = isize;
    type Hmonitor = isize;
    type Bool = i32;

    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;

    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const PW_RENDERFULLCONTENT: u32 = 2;

    const MONITORINFOF_PRIMARY: u32 = 1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    const SW_MAXIMIZE: i32 = 3;
    const SW_MINIMIZE: i32 = 6;
    const SW_RESTORE: i32 = 9;
    const SW_SHOW: i32 = 5;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const WM_CLOSE: u32 = 0x0010;
    const WM_NCHITTEST: u32 = 0x0084;
    const HTCLOSE: isize = 20;
    const GA_ROOT: u32 = 2;

    const INPUT_MOUSE: u32 = 0;
    const INPUT_KEYBOARD: u32 = 1;

    const MOUSEEVENTF_MOVE: u32 = 0x0001;
    const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
    const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
    const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
    const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
    const MOUSEEVENTF_MIDDLEDOWN: u32 = 0x0020;
    const MOUSEEVENTF_MIDDLEUP: u32 = 0x0040;
    const MOUSEEVENTF_WHEEL: u32 = 0x0800;
    const MOUSEEVENTF_HWHEEL: u32 = 0x01000;
    const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
    const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;

    const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const KEYEVENTF_UNICODE: u32 = 0x0004;

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MonitorInfoExW {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
        sz_device: [u16; 32],
    }

    impl Default for MonitorInfoExW {
        fn default() -> Self {
            Self {
                cb_size: size_of::<Self>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
                sz_device: [0; 32],
            }
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct RgbQuad {
        blue: u8,
        green: u8,
        red: u8,
        reserved: u8,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct BitmapInfo {
        header: BitmapInfoHeader,
        colors: [RgbQuad; 1],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KeybdInput {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct HardwareInput {
        u_msg: u32,
        w_param_l: u16,
        w_param_h: u16,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    union InputUnion {
        mi: MouseInput,
        ki: KeybdInput,
        hi: HardwareInput,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub(super) struct Input {
        type_: u32,
        union: InputUnion,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetProcessDPIAware() -> Bool;
        fn GetSystemMetrics(index: i32) -> i32;
        fn GetCursorPos(point: *mut Point) -> Bool;
        fn EnumDisplayMonitors(
            hdc: Hdc,
            clip: *const Rect,
            callback: unsafe extern "system" fn(Hmonitor, Hdc, *mut Rect, isize) -> Bool,
            data: isize,
        ) -> Bool;
        fn GetMonitorInfoW(hmonitor: Hmonitor, info: *mut MonitorInfoExW) -> Bool;
        fn GetDC(hwnd: Hwnd) -> Hdc;
        fn ReleaseDC(hwnd: Hwnd, hdc: Hdc) -> i32;
        fn EnumWindows(
            callback: unsafe extern "system" fn(Hwnd, isize) -> Bool,
            lparam: isize,
        ) -> Bool;
        fn IsWindowVisible(hwnd: Hwnd) -> Bool;
        fn IsIconic(hwnd: Hwnd) -> Bool;
        fn GetWindowTextW(hwnd: Hwnd, buf: *mut u16, max_count: i32) -> i32;
        fn GetWindowTextLengthW(hwnd: Hwnd) -> i32;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> Bool;
        fn GetForegroundWindow() -> Hwnd;
        fn WindowFromPoint(point: Point) -> Hwnd;
        fn GetAncestor(hwnd: Hwnd, flags: u32) -> Hwnd;
        fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn ShowWindow(hwnd: Hwnd, cmd_show: i32) -> Bool;
        fn SetForegroundWindow(hwnd: Hwnd) -> Bool;
        fn BringWindowToTop(hwnd: Hwnd) -> Bool;
        fn AttachThreadInput(attach: u32, attach_to: u32, do_attach: Bool) -> Bool;
        fn SetWindowPos(
            hwnd: Hwnd,
            insert_after: Hwnd,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> Bool;
        fn PostMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> Bool;
        fn PrintWindow(hwnd: Hwnd, hdc_blt: Hdc, flags: u32) -> Bool;
        fn SendInput(count: u32, inputs: *const Input, size: i32) -> u32;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
        fn DeleteDC(hdc: Hdc) -> Bool;
        fn CreateCompatibleBitmap(hdc: Hdc, cx: i32, cy: i32) -> Hbitmap;
        fn SelectObject(hdc: Hdc, obj: Hgdiobj) -> Hgdiobj;
        fn DeleteObject(obj: Hgdiobj) -> Bool;
        fn BitBlt(
            hdc: Hdc,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: Hdc,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> Bool;
        fn GetDIBits(
            hdc: Hdc,
            hbm: Hbitmap,
            start: u32,
            lines: u32,
            bits: *mut c_void,
            info: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
        fn GetProcAddress(module: isize, name: *const u8) -> *const c_void;
        fn GetCurrentThreadId() -> u32;
        fn OpenProcess(access: u32, inherit: Bool, pid: u32) -> Handle;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            exe_name: *mut u16,
            size: *mut u32,
        ) -> Bool;
        fn CloseHandle(handle: Handle) -> Bool;
        fn GetCurrentProcessId() -> u32;
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    struct ScreenDc(Hwnd, Hdc);
    impl Drop for ScreenDc {
        fn drop(&mut self) {
            if self.1 != 0 {
                unsafe { ReleaseDC(self.0, self.1) };
            }
        }
    }

    struct MemDc(Hdc);
    impl Drop for MemDc {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe { DeleteDC(self.0) };
            }
        }
    }

    struct GdiObj(Hgdiobj);
    impl Drop for GdiObj {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe { DeleteObject(self.0) };
            }
        }
    }

    struct SelectedObj(Hdc, Hgdiobj);
    impl Drop for SelectedObj {
        fn drop(&mut self) {
            if self.0 != 0 && self.1 != 0 {
                unsafe { SelectObject(self.0, self.1) };
            }
        }
    }

    pub fn init_dpi_awareness() {
        unsafe {
            let user32_name: Vec<u16> = "user32.dll\0".encode_utf16().collect();
            let module = GetModuleHandleW(user32_name.as_ptr());
            if module != 0 {
                let proc = GetProcAddress(module, b"SetProcessDpiAwarenessContext\0".as_ptr());
                if !proc.is_null() {
                    let func: unsafe extern "system" fn(isize) -> Bool = std::mem::transmute(proc);
                    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                    if func(-4) != 0 {
                        return;
                    }
                }
            }
            let _ = SetProcessDPIAware();
        }
    }

    #[derive(Clone)]
    struct MonitorDesc {
        index: usize,
        name: String,
        primary: bool,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        work_x: i32,
        work_y: i32,
        work_width: i32,
        work_height: i32,
    }

    fn virtual_bounds() -> (i32, i32, i32, i32) {
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            (x, y, w, h)
        }
    }

    fn enumerate_monitors() -> Vec<MonitorDesc> {
        unsafe extern "system" fn callback(
            hmonitor: Hmonitor,
            _hdc: Hdc,
            _rect: *mut Rect,
            data: isize,
        ) -> Bool {
            let list = unsafe { &mut *(data as *mut Vec<MonitorDesc>) };
            let mut info = MonitorInfoExW::default();
            if unsafe { GetMonitorInfoW(hmonitor, &mut info) } != 0 {
                let name_len = info
                    .sz_device
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(info.sz_device.len());
                let name = String::from_utf16_lossy(&info.sz_device[..name_len]);
                let rc = info.rc_monitor;
                let work = info.rc_work;
                list.push(MonitorDesc {
                    index: list.len(),
                    name,
                    primary: (info.dw_flags & MONITORINFOF_PRIMARY) != 0,
                    x: rc.left,
                    y: rc.top,
                    width: rc.right - rc.left,
                    height: rc.bottom - rc.top,
                    work_x: work.left,
                    work_y: work.top,
                    work_width: work.right - work.left,
                    work_height: work.bottom - work.top,
                });
            }
            1
        }
        let mut monitors = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                0,
                std::ptr::null(),
                callback,
                (&mut monitors as *mut Vec<MonitorDesc>) as isize,
            );
        }
        monitors
    }

    pub fn screen_info() -> Result<Value, String> {
        let (vx, vy, vw, vh) = virtual_bounds();
        let mut pt = Point::default();
        let cursor_ok = unsafe { GetCursorPos(&mut pt) } != 0;
        let monitors: Vec<Value> = enumerate_monitors()
            .into_iter()
            .map(|m| {
                json!({
                    "index": m.index,
                    "name": m.name,
                    "primary": m.primary,
                    "x": m.x,
                    "y": m.y,
                    "width": m.width,
                    "height": m.height,
                    "workArea": {
                        "x": m.work_x,
                        "y": m.work_y,
                        "width": m.work_width,
                        "height": m.work_height
                    }
                })
            })
            .collect();
        Ok(json!({
            "virtualDesktop": { "x": vx, "y": vy, "width": vw, "height": vh },
            "cursor": if cursor_ok { json!({ "x": pt.x, "y": pt.y }) } else { Value::Null },
            "monitors": monitors
        }))
    }

    fn capture_rect_bgra(x: i32, y: i32, width: i32, height: i32) -> Result<Vec<u8>, String> {
        if width <= 0 || height <= 0 {
            return Err("Capture region must have positive width and height.".into());
        }
        let screen = ScreenDc(0, unsafe { GetDC(0) });
        if screen.1 == 0 {
            return Err("Could not open screen device context.".into());
        }
        let mem = MemDc(unsafe { CreateCompatibleDC(screen.1) });
        if mem.0 == 0 {
            return Err("Could not create compatible device context.".into());
        }
        let bmp = GdiObj(unsafe { CreateCompatibleBitmap(screen.1, width, height) });
        if bmp.0 == 0 {
            return Err("Could not create capture bitmap.".into());
        }
        let _sel = SelectedObj(mem.0, unsafe { SelectObject(mem.0, bmp.0) });
        let blt = unsafe {
            BitBlt(
                mem.0,
                0,
                0,
                width,
                height,
                screen.1,
                x,
                y,
                SRCCOPY | CAPTUREBLT,
            )
        };
        if blt == 0 {
            return Err("Screen capture failed (BitBlt).".into());
        }
        read_dib_bgra(mem.0, bmp.0, width, height)
    }

    fn read_dib_bgra(hdc: Hdc, bmp: Hbitmap, width: i32, height: i32) -> Result<Vec<u8>, String> {
        let mut bmi = BitmapInfo {
            header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: width,
                bi_height: -height, // top-down
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                ..BitmapInfoHeader::default()
            },
            colors: [RgbQuad::default()],
        };
        let byte_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|p| p.checked_mul(4))
            .ok_or_else(|| "Captured bitmap is too large.".to_string())?;
        let mut buf = vec![0u8; byte_len];
        let lines = unsafe {
            GetDIBits(
                hdc,
                bmp,
                0,
                height as u32,
                buf.as_mut_ptr() as *mut c_void,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            return Err("Could not read captured pixels.".into());
        }
        Ok(buf)
    }

    pub fn screenshot_screen(args: &Value) -> Result<Value, String> {
        let max_width = clamp_max_width(args);
        let (x, y, width, height, label) = if let Some(region) = args.get("region").and_then(Value::as_object) {
            let rx = region.get("x").and_then(Value::as_i64).ok_or("region.x must be a number.")? as i32;
            let ry = region.get("y").and_then(Value::as_i64).ok_or("region.y must be a number.")? as i32;
            let rw = region.get("width").and_then(Value::as_i64).ok_or("region.width must be a number.")? as i32;
            let rh = region.get("height").and_then(Value::as_i64).ok_or("region.height must be a number.")? as i32;
            (rx, ry, rw.clamp(1, 16_000), rh.clamp(1, 16_000), format!("region ({rx}, {ry}, {rw}x{rh})"))
        } else if let Some(index) = args.get("monitor").and_then(Value::as_u64) {
            let monitors = enumerate_monitors();
            let mon = monitors
                .get(index as usize)
                .ok_or_else(|| format!("Monitor {index} was not found."))?;
            (
                mon.x,
                mon.y,
                mon.width,
                mon.height,
                format!("monitor {} ({}x{})", mon.index, mon.width, mon.height),
            )
        } else {
            let (vx, vy, vw, vh) = virtual_bounds();
            (vx, vy, vw, vh, format!("virtual screen ({vw}x{vh})"))
        };

        let bgra = capture_rect_bgra(x, y, width, height)?;
        let (image, image_w, image_h) = encode_bgra_png(&bgra, width as u32, height as u32, max_width)?;
        let scale_x = width as f64 / image_w as f64;
        let scale_y = height as f64 / image_h as f64;
        Ok(json!({
            "text": format!(
                "Screenshot of {label}. Origin ({x}, {y}), screen {width}x{height}, image {image_w}x{image_h}, scaleX={scale_x:.4}, scaleY={scale_y:.4}. Map image pixel (ix, iy) to screen (originX + ix*scaleX, originY + iy*scaleY)."
            ),
            "image": image,
            "mimeType": "image/png",
            "originX": x,
            "originY": y,
            "screenWidth": width,
            "screenHeight": height,
            "imageWidth": image_w,
            "imageHeight": image_h,
            "scaleX": scale_x,
            "scaleY": scale_y
        }))
    }

    #[derive(Clone)]
    struct WindowInfo {
        hwnd: Hwnd,
        title: String,
        process: String,
        pid: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        active: bool,
        minimized: bool,
    }

    fn window_title(hwnd: Hwnd) -> String {
        let len = unsafe { GetWindowTextLengthW(hwnd) };
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len as usize) + 1];
        let written = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if written <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..written as usize])
            .trim()
            .to_string()
    }

    fn process_path(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle == 0 {
            return String::new();
        }
        let mut buf = vec![0u16; 512];
        let mut size = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size) };
        unsafe { CloseHandle(handle) };
        if ok == 0 || size == 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..size as usize])
    }

    fn process_name(pid: u32) -> String {
        let full = process_path(pid);
        if full.is_empty() {
            return String::new();
        }
        std::path::Path::new(&full)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&full)
            .to_string()
    }

    pub fn protect_open_windows() {
        let mut desktop = super::protected_desktop()
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        desktop.hwnds.clear();
        desktop.pids.clear();
        desktop.pids.insert(unsafe { GetCurrentProcessId() });
        for win in enumerate_windows(false) {
            desktop.hwnds.insert(win.hwnd);
            if win.pid != 0 {
                desktop.pids.insert(win.pid);
            }
        }
    }

    fn is_protected(win: &WindowInfo) -> bool {
        let desktop = super::protected_desktop()
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        desktop.hwnds.contains(&win.hwnd) || (win.pid != 0 && desktop.pids.contains(&win.pid))
    }

    pub fn foreground_is_protected() -> bool {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd == 0 {
            return false;
        }
        enumerate_windows(false)
            .into_iter()
            .find(|win| win.hwnd == hwnd)
            .is_some_and(|win| is_protected(&win))
    }

    fn pack_screen_point(x: i32, y: i32) -> isize {
        let packed_x = x as i16 as u16 as u32;
        let packed_y = y as i16 as u16 as u32;
        ((packed_y << 16) | packed_x) as isize
    }

    pub fn click_closes_protected(x: i32, y: i32) -> bool {
        let hwnd = unsafe { WindowFromPoint(Point { x, y }) };
        if hwnd == 0 {
            return false;
        }
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        let target = if root != 0 { root } else { hwnd };
        if unsafe { SendMessageW(target, WM_NCHITTEST, 0, pack_screen_point(x, y)) } != HTCLOSE {
            return false;
        }
        enumerate_windows(false)
            .into_iter()
            .find(|win| win.hwnd == target || win.hwnd == hwnd)
            .is_some_and(|win| is_protected(&win))
    }

    fn same_program(program: &str, win: &WindowInfo) -> bool {
        if program.contains("://") {
            return false;
        }
        let resolved = crate::editor::resolve_program(program).ok();
        let process = process_path(win.pid);
        if let (Some(want), false) = (resolved.as_ref(), process.is_empty()) {
            if want.to_string_lossy().eq_ignore_ascii_case(&process) {
                return true;
            }
        }
        let want_name = resolved
            .as_ref()
            .and_then(|path| path.file_name())
            .and_then(|name| name.to_str())
            .unwrap_or(program);
        let want = want_name.trim().trim_end_matches(".exe").trim_end_matches(".EXE");
        let have = win.process.trim().trim_end_matches(".exe").trim_end_matches(".EXE");
        !want.is_empty() && want.eq_ignore_ascii_case(have)
    }

    fn ce_ade_program(program: &str) -> bool {
        let name = std::path::Path::new(program)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(program)
            .trim()
            .trim_end_matches(".exe")
            .trim_end_matches(".EXE");
        name.eq_ignore_ascii_case("ce-ade")
            || crate::editor::resolve_program(program)
                .ok()
                .zip(std::env::current_exe().ok())
                .is_some_and(|(want, current)| want == current)
    }

    fn running_window(program: &str) -> Option<WindowInfo> {
        enumerate_windows(false).into_iter().find(|win| {
            same_program(program, win) && (ce_ade_program(program) || is_protected(win))
        })
    }

    fn focus_existing(win: &WindowInfo) -> Result<Value, String> {
        focus_window(&json!({ "hwnd": win.hwnd.to_string(), "action": "focus" }))?;
        Ok(json!({
            "launched": false,
            "alreadyRunning": true,
            "program": win.process,
            "pid": win.pid,
            "hwnd": win.hwnd.to_string(),
            "title": win.title
        }))
    }

    fn enumerate_windows(visible_only: bool) -> Vec<WindowInfo> {
        struct Collect {
            foreground: Hwnd,
            visible_only: bool,
            windows: Vec<WindowInfo>,
        }
        unsafe extern "system" fn callback(hwnd: Hwnd, lparam: isize) -> Bool {
            let state = unsafe { &mut *(lparam as *mut Collect) };
            if state.visible_only && unsafe { IsWindowVisible(hwnd) } == 0 {
                return 1;
            }
            let title = window_title(hwnd);
            if title.is_empty() {
                return 1;
            }
            let mut rect = Rect::default();
            if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
                return 1;
            }
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            let minimized = unsafe { IsIconic(hwnd) } != 0;
            if !minimized && (width < 20 || height < 20) {
                return 1;
            }
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
            let process = process_name(pid);
            state.windows.push(WindowInfo {
                hwnd,
                title,
                process,
                pid,
                x: rect.left,
                y: rect.top,
                width,
                height,
                active: hwnd == state.foreground,
                minimized,
            });
            1
        }
        let mut state = Collect {
            foreground: unsafe { GetForegroundWindow() },
            visible_only,
            windows: Vec::new(),
        };
        unsafe {
            EnumWindows(callback, (&mut state as *mut Collect) as isize);
        }
        state.windows
    }

    pub fn list_windows(query: Option<&str>) -> Result<Value, String> {
        let needle = query.map(|s| s.to_ascii_lowercase());
        let windows: Vec<Value> = enumerate_windows(true)
            .into_iter()
            .filter(|win| match needle.as_deref() {
                Some(q) => {
                    win.title.to_ascii_lowercase().contains(q)
                        || win.process.to_ascii_lowercase().contains(q)
                }
                None => true,
            })
            .map(|win| {
                json!({
                    "hwnd": win.hwnd.to_string(),
                    "title": win.title,
                    "process": win.process,
                    "pid": win.pid,
                    "x": win.x,
                    "y": win.y,
                    "width": win.width,
                    "height": win.height,
                    "active": win.active,
                    "minimized": win.minimized
                })
            })
            .collect();
        Ok(json!({ "windows": windows }))
    }

    fn resolve_window(args: &Value) -> Result<WindowInfo, String> {
        let windows = enumerate_windows(true);
        if let Some(hwnd_val) = args.get("hwnd") {
            let parsed = match hwnd_val {
                Value::String(s) => {
                    let t = s.trim();
                    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                        isize::from_str_radix(hex, 16).ok()
                    } else {
                        t.parse::<isize>().ok()
                    }
                }
                Value::Number(n) => n.as_i64().map(|v| v as isize),
                _ => None,
            }
            .ok_or_else(|| "Invalid hwnd.".to_string())?;
            return windows
                .into_iter()
                .find(|w| w.hwnd == parsed)
                .ok_or_else(|| format!("Window {parsed} is not open."));
        }
        if let Some(title) = args
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let needle = title.to_ascii_lowercase();
            let exact: Vec<_> = windows
                .iter()
                .filter(|w| w.title.to_ascii_lowercase() == needle)
                .cloned()
                .collect();
            if exact.len() == 1 {
                return Ok(exact[0].clone());
            }
            let partial: Vec<_> = windows
                .into_iter()
                .filter(|w| {
                    w.title.to_ascii_lowercase().contains(&needle)
                        || w.process.to_ascii_lowercase().contains(&needle)
                })
                .collect();
            if partial.is_empty() {
                return Err(format!("No visible window matches \"{title}\"."));
            }
            return Ok(partial[0].clone());
        }
        windows
            .into_iter()
            .find(|w| w.active)
            .ok_or_else(|| "Pass hwnd or title to identify a window.".to_string())
    }

    pub fn screenshot_window(args: &Value) -> Result<Value, String> {
        let win = resolve_window(args)?;
        if win.minimized {
            return Err(format!("Window \"{}\" is minimized. Focus or restore it first.", win.title));
        }
        let mut rect = Rect::default();
        if unsafe { GetWindowRect(win.hwnd, &mut rect) } == 0 {
            return Err("Could not read window bounds.".into());
        }
        let width = (rect.right - rect.left).max(1);
        let height = (rect.bottom - rect.top).max(1);
        let screen = ScreenDc(0, unsafe { GetDC(0) });
        if screen.1 == 0 {
            return Err("Could not open screen device context.".into());
        }
        let mem = MemDc(unsafe { CreateCompatibleDC(screen.1) });
        if mem.0 == 0 {
            return Err("Could not create compatible device context.".into());
        }
        let bmp = GdiObj(unsafe { CreateCompatibleBitmap(screen.1, width, height) });
        if bmp.0 == 0 {
            return Err("Could not create window capture bitmap.".into());
        }
        let _sel = SelectedObj(mem.0, unsafe { SelectObject(mem.0, bmp.0) });
        let ok = unsafe { PrintWindow(win.hwnd, mem.0, PW_RENDERFULLCONTENT) };
        let bgra = if ok != 0 {
            read_dib_bgra(mem.0, bmp.0, width, height)?
        } else if args["windowOnly"] == true {
            return Err("This app did not allow a window screenshot.".into());
        } else {
            capture_rect_bgra(rect.left, rect.top, width, height)?
        };
        let max_width = clamp_max_width(args);
        let (image, image_w, image_h) = encode_bgra_png(&bgra, width as u32, height as u32, max_width)?;
        let scale_x = width as f64 / image_w as f64;
        let scale_y = height as f64 / image_h as f64;
        Ok(json!({
            "text": format!(
                "Screenshot of window \"{}\" ({}). Origin ({}, {}), size {}x{}, image {}x{}, scaleX={scale_x:.4}, scaleY={scale_y:.4}.",
                win.title, win.process, rect.left, rect.top, width, height, image_w, image_h
            ),
            "image": image,
            "mimeType": "image/png",
            "hwnd": win.hwnd.to_string(),
            "title": win.title,
            "process": win.process,
            "originX": rect.left,
            "originY": rect.top,
            "windowWidth": width,
            "windowHeight": height,
            "imageWidth": image_w,
            "imageHeight": image_h,
            "scaleX": scale_x,
            "scaleY": scale_y
        }))
    }

    pub fn focus_window(args: &Value) -> Result<Value, String> {
        let win = resolve_window(args)?;
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("focus")
            .trim()
            .to_ascii_lowercase();
        match action.as_str() {
            "focus" => {
                unsafe {
                    if IsIconic(win.hwnd) != 0 {
                        ShowWindow(win.hwnd, SW_RESTORE);
                    } else {
                        ShowWindow(win.hwnd, SW_SHOW);
                    }
                    let fg = GetForegroundWindow();
                    let fg_tid = if fg != 0 {
                        GetWindowThreadProcessId(fg, std::ptr::null_mut())
                    } else {
                        0
                    };
                    let cur_tid = GetCurrentThreadId();
                    let attached = fg_tid != 0 && fg_tid != cur_tid
                        && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
                    let _ = SetForegroundWindow(win.hwnd);
                    let _ = BringWindowToTop(win.hwnd);
                    if attached {
                        AttachThreadInput(cur_tid, fg_tid, 0);
                    }
                }
            }
            "minimize" => {
                unsafe { ShowWindow(win.hwnd, SW_MINIMIZE) };
            }
            "maximize" => {
                unsafe { ShowWindow(win.hwnd, SW_MAXIMIZE) };
            }
            "restore" => {
                unsafe { ShowWindow(win.hwnd, SW_RESTORE) };
            }
            "close" => {
                if is_protected(&win) {
                    return Err(super::PROTECTED_CLOSE.into());
                }
                unsafe { PostMessageW(win.hwnd, WM_CLOSE, 0, 0) };
            }
            "move" => {
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(i64::from(win.x)) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(i64::from(win.y)) as i32;
                let w = args.get("width").and_then(Value::as_i64).unwrap_or(i64::from(win.width)).max(50) as i32;
                let h = args.get("height").and_then(Value::as_i64).unwrap_or(i64::from(win.height)).max(50) as i32;
                unsafe {
                    SetWindowPos(win.hwnd, 0, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
                }
            }
            _ => return Err("Unknown window action. Use focus, minimize, maximize, restore, move, or close.".into()),
        }
        Ok(json!({
            "hwnd": win.hwnd.to_string(),
            "title": win.title,
            "process": win.process,
            "action": action
        }))
    }

    pub fn launch_program(
        program: &str,
        args: &[String],
        working_dir: Option<&str>,
    ) -> Result<Value, String> {
        if let Some(win) = running_window(program) {
            return focus_existing(&win);
        }
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
        if let Some(dir) = working_dir {
            command.current_dir(dir);
        }
        match command.spawn().or_else(|_| {
            command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            command.spawn()
        }) {
            Ok(child) => Ok(json!({
                "launched": true,
                "program": program,
                "pid": child.id()
            })),
            Err(_) => {
                if let Some(win) = running_window(program) {
                    return focus_existing(&win);
                }
                let op_w: Vec<u16> = "open\0".encode_utf16().collect();
                let prog_w: Vec<u16> = program.encode_utf16().chain(std::iter::once(0)).collect();
                let params_joined = args.join(" ");
                let params_w: Vec<u16> = if params_joined.is_empty() {
                    Vec::new()
                } else {
                    params_joined
                        .encode_utf16()
                        .chain(std::iter::once(0))
                        .collect()
                };
                let dir_w: Vec<u16> = match working_dir {
                    Some(dir) => dir.encode_utf16().chain(std::iter::once(0)).collect(),
                    None => Vec::new(),
                };
                let res = unsafe {
                    ShellExecuteW(
                        std::ptr::null_mut(),
                        op_w.as_ptr(),
                        prog_w.as_ptr(),
                        if params_w.is_empty() { std::ptr::null() } else { params_w.as_ptr() },
                        if dir_w.is_empty() { std::ptr::null() } else { dir_w.as_ptr() },
                        SW_SHOW,
                    )
                };
                if res > 32 {
                    Ok(json!({
                        "launched": true,
                        "program": program,
                        "viaShell": true
                    }))
                } else {
                    Err(format!("Could not launch \"{program}\" (ShellExecute error {res})."))
                }
            }
        }
    }

    fn send_inputs(inputs: &[Input]) -> Result<(), String> {
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<Input>() as i32,
            )
        };
        if sent == 0 {
            Err("SendInput failed (the target window may be elevated or blocked).".into())
        } else {
            Ok(())
        }
    }

    fn mouse_input(dx: i32, dy: i32, mouse_data: u32, flags: u32) -> Input {
        Input {
            type_: INPUT_MOUSE,
            union: InputUnion {
                mi: MouseInput {
                    dx,
                    dy,
                    mouse_data,
                    dw_flags: flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    fn key_input(vk: u16, scan: u16, flags: u32) -> Input {
        Input {
            type_: INPUT_KEYBOARD,
            union: InputUnion {
                ki: KeybdInput {
                    w_vk: vk,
                    w_scan: scan,
                    dw_flags: flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    fn move_cursor_abs(x: i32, y: i32) -> Result<(), String> {
        let (vx, vy, vw, vh) = virtual_bounds();
        let nx = map_virtual_coord(x, vx, vw);
        let ny = map_virtual_coord(y, vy, vh);
        send_inputs(&[mouse_input(
            nx,
            ny,
            0,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )])
    }

    fn button_flags(button: &str) -> Result<(u32, u32), String> {
        match button {
            "left" | "" => Ok((MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)),
            "right" => Ok((MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)),
            "middle" => Ok((MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP)),
            _ => Err("Unknown mouse button. Use left, right, or middle.".into()),
        }
    }

    pub fn mouse_move(x: i32, y: i32) -> Result<Value, String> {
        move_cursor_abs(x, y)?;
        Ok(json!({ "moved": true, "x": x, "y": y }))
    }

    pub fn mouse_click(
        x: i32,
        y: i32,
        button: &str,
        clicks: u32,
        modifiers: &[String],
    ) -> Result<Value, String> {
        let (down_flag, up_flag) = button_flags(button)?;
        let mut mod_vks = Vec::new();
        for m in modifiers {
            let vk = modifier_vk(m).ok_or_else(|| format!("Unknown modifier: {m}"))?;
            mod_vks.push(vk);
        }
        if !mod_vks.is_empty() {
            let downs: Vec<Input> = mod_vks.iter().map(|&vk| key_input(vk, 0, 0)).collect();
            send_inputs(&downs)?;
        }
        move_cursor_abs(x, y)?;
        let (vx, vy, vw, vh) = virtual_bounds();
        let nx = map_virtual_coord(x, vx, vw);
        let ny = map_virtual_coord(y, vy, vh);
        let click_res = (|| {
            for i in 0..clicks {
                if i > 0 {
                    std::thread::sleep(Duration::from_millis(40));
                }
                send_inputs(&[
                    mouse_input(
                        nx,
                        ny,
                        0,
                        down_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ),
                    mouse_input(
                        nx,
                        ny,
                        0,
                        up_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ),
                ])?;
            }
            Ok::<(), String>(())
        })();
        if !mod_vks.is_empty() {
            let ups: Vec<Input> = mod_vks
                .iter()
                .rev()
                .map(|&vk| key_input(vk, 0, KEYEVENTF_KEYUP))
                .collect();
            let _ = send_inputs(&ups);
        }
        click_res?;
        Ok(json!({ "clicked": true, "x": x, "y": y, "button": button, "clicks": clicks }))
    }

    pub fn mouse_drag(
        from_x: i32,
        from_y: i32,
        to_x: i32,
        to_y: i32,
        button: &str,
        duration_ms: u64,
        steps: u32,
    ) -> Result<Value, String> {
        let (down_flag, up_flag) = button_flags(button)?;
        move_cursor_abs(from_x, from_y)?;
        let (vx, vy, vw, vh) = virtual_bounds();
        let start_nx = map_virtual_coord(from_x, vx, vw);
        let start_ny = map_virtual_coord(from_y, vy, vh);
        send_inputs(&[mouse_input(
            start_nx,
            start_ny,
            0,
            down_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )])?;
        let step_sleep = (duration_ms / u64::from(steps)).max(4);
        for step in 1..=steps {
            std::thread::sleep(Duration::from_millis(step_sleep));
            let t = f64::from(step) / f64::from(steps);
            let cx = (f64::from(from_x) + f64::from(to_x - from_x) * t).round() as i32;
            let cy = (f64::from(from_y) + f64::from(to_y - from_y) * t).round() as i32;
            let _ = move_cursor_abs(cx, cy);
        }
        let end_nx = map_virtual_coord(to_x, vx, vw);
        let end_ny = map_virtual_coord(to_y, vy, vh);
        send_inputs(&[mouse_input(
            end_nx,
            end_ny,
            0,
            up_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )])?;
        Ok(json!({
            "dragged": true,
            "fromX": from_x,
            "fromY": from_y,
            "toX": to_x,
            "toY": to_y,
            "button": button
        }))
    }

    pub fn mouse_scroll(x: Option<i32>, y: Option<i32>, dx: i32, dy: i32) -> Result<Value, String> {
        if let (Some(x), Some(y)) = (x, y) {
            move_cursor_abs(x, y)?;
        }
        let mut inputs = Vec::new();
        if dy != 0 {
            let delta = (dy * 120) as u32;
            inputs.push(mouse_input(0, 0, delta, MOUSEEVENTF_WHEEL));
        }
        if dx != 0 {
            let delta = (dx * 120) as u32;
            inputs.push(mouse_input(0, 0, delta, MOUSEEVENTF_HWHEEL));
        }
        send_inputs(&inputs)?;
        Ok(json!({ "scrolled": true, "dx": dx, "dy": dy }))
    }

    pub fn keyboard_type(text: &str, delay_ms: u64) -> Result<Value, String> {
        let mut count = 0usize;
        for unit in text.encode_utf16() {
            if delay_ms > 0 && count > 0 {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            if unit == b'\n' as u16 {
                send_inputs(&[
                    key_input(0x0D, 0, 0),
                    key_input(0x0D, 0, KEYEVENTF_KEYUP),
                ])?;
            } else if unit == b'\r' as u16 {
                continue;
            } else if unit == b'\t' as u16 {
                send_inputs(&[
                    key_input(0x09, 0, 0),
                    key_input(0x09, 0, KEYEVENTF_KEYUP),
                ])?;
            } else {
                send_inputs(&[
                    key_input(0, unit, KEYEVENTF_UNICODE),
                    key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
                ])?;
            }
            count += 1;
        }
        Ok(json!({ "typed": true, "characters": text.chars().count() }))
    }

    fn is_extended_vk(vk: u16) -> bool {
        matches!(
            vk,
            0x21..=0x28 | 0x2D | 0x2E | 0x5B | 0x5C
        )
    }

    pub fn keyboard_press(keys: &str) -> Result<Value, String> {
        let chord = parse_key_chord(keys)?;
        let mut inputs = Vec::new();
        for &vk in &chord.modifiers {
            let ext = if is_extended_vk(vk) { KEYEVENTF_EXTENDEDKEY } else { 0 };
            inputs.push(key_input(vk, 0, ext));
        }
        match chord.key {
            KeyStroke::Vk(vk) => {
                let ext = if is_extended_vk(vk) { KEYEVENTF_EXTENDEDKEY } else { 0 };
                inputs.push(key_input(vk, 0, ext));
                inputs.push(key_input(vk, 0, ext | KEYEVENTF_KEYUP));
            }
            KeyStroke::Unicode(unit) => {
                inputs.push(key_input(0, unit, KEYEVENTF_UNICODE));
                inputs.push(key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            }
        }
        for &vk in chord.modifiers.iter().rev() {
            let ext = if is_extended_vk(vk) { KEYEVENTF_EXTENDEDKEY } else { 0 };
            inputs.push(key_input(vk, 0, ext | KEYEVENTF_KEYUP));
        }
        send_inputs(&inputs)?;
        Ok(json!({ "pressed": keys }))
    }

    #[cfg(test)]
    pub(super) fn input_struct_size() -> usize {
        size_of::<Input>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_server_points_at_computer_mcp_flag() {
        let server = agent_server().unwrap();
        assert_eq!(server.name, SERVER_NAME);
        assert_eq!(server.transport, "stdio");
        assert_eq!(server.args, vec![MCP_FLAG]);
    }

    #[test]
    fn virtual_coord_maps_origin_and_far_edge() {
        assert_eq!(map_virtual_coord(-1920, -1920, 3840), 0);
        assert_eq!(map_virtual_coord(1919, -1920, 3840), 65535);
        assert_eq!(map_virtual_coord(0, 0, 1920), 0);
        assert_eq!(map_virtual_coord(1919, 0, 1920), 65535);
    }

    #[test]
    fn alt_f4_is_treated_as_closing_the_foreground_window() {
        assert!(closes_foreground_window("Alt+F4"));
        assert!(closes_foreground_window("alt+f4"));
        assert!(!closes_foreground_window("Alt+Tab"));
        assert!(!closes_foreground_window("Ctrl+W"));
        assert!(!closes_foreground_window("Enter"));
    }

    #[test]
    fn session_computer_use_defaults_off_and_round_trips() {
        let project = "computer-use-pref-test";
        let agent = "codex";
        let session = "toggle";
        assert!(!session_computer_use(project, agent, session));
        set_session_computer_use(project, agent, session, true).unwrap();
        assert!(session_computer_use(project, agent, session));
        set_session_computer_use(project, agent, session, false).unwrap();
        assert!(!session_computer_use(project, agent, session));
        let _ = std::fs::remove_file(session_pref_path(project, agent, session));
    }

    #[test]
    fn key_chords_parse_modifiers_and_keys() {
        let copy = parse_key_chord("Ctrl+C").unwrap();
        assert_eq!(copy.modifiers, vec![0x11]);
        assert_eq!(copy.key, KeyStroke::Vk(b'C' as u16));

        let alt_f4 = parse_key_chord("Alt+F4").unwrap();
        assert_eq!(alt_f4.modifiers, vec![0x12]);
        assert_eq!(alt_f4.key, KeyStroke::Vk(0x73));

        let enter = parse_key_chord("Enter").unwrap();
        assert!(enter.modifiers.is_empty());
        assert_eq!(enter.key, KeyStroke::Vk(0x0D));

        assert!(parse_key_chord("").is_err());
        assert!(parse_key_chord("Bogus+A").is_err());
    }

    #[test]
    fn bgra_buffer_downscales_and_encodes_png() {
        // 160x80 BGRA image
        let mut bgra = Vec::with_capacity(160 * 80 * 4);
        for _ in 0..(160 * 80) {
            bgra.extend_from_slice(&[255, 0, 0, 255]); // B=255, G=0, R=0
        }
        let (b64, w, h) = encode_bgra_png(&bgra, 160, 80, 80).unwrap();
        assert_eq!((w, h), (80, 40));
        let raw = BASE64.decode(&b64).unwrap();
        assert!(raw.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn win32_input_struct_matches_40_bytes() {
        assert_eq!(win::input_struct_size(), 40);
    }
}
