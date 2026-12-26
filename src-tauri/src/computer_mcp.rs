//! Stdio MCP server for desktop computer use.
//!
//! The agent service launches this executable with `--ce-ade-computer-mcp`.

use serde_json::{Value, json};

use crate::computer;
use crate::mcp_stdio::{self, ServerMeta};

const META: ServerMeta<'_> = ServerMeta {
    name: "ce-ade-computer",
    version: "1.0.0",
    instructions: "Control desktop applications, windows, mouse, and keyboard on this computer. Take a screenshot with screenshot_screen or screenshot_window first to inspect what is on screen. Every screenshot reports originX, originY, scaleX, and scaleY so you can convert image pixel coordinates (ix, iy) to screen coordinates (originX + ix * scaleX, originY + iy * scaleY) for mouse_click and mouse_drag. Prefer keyboard_press or focus_window before typing. Leave applications that were already open when computer use started running: do not close those windows, and if launch_program reports alreadyRunning, use that existing window.",
};

pub fn serve() {
    #[cfg(windows)]
    let _marker = crate::usage::mark_mcp("computer");
    computer::init_dpi_awareness();
    computer::protect_open_windows();
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    let mut stdout = std::io::stdout();
    let _ = mcp_stdio::run_loop(&mut reader, &mut stdout, &META, &tools, &call_tool);
}

pub fn tools() -> Value {
    json!([
        {
            "name": "screen_info",
            "description": "Return display monitors, virtual desktop bounds, and current cursor position in screen coordinates.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "screenshot_screen",
            "description": "Capture the desktop screen (or a specific monitor or region) as a PNG image. Returns originX, originY, scaleX, and scaleY to map image pixels back to screen coordinates.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "monitor": { "type": "integer", "description": "Optional zero-based monitor index from screen_info." },
                    "region": {
                        "type": "object",
                        "description": "Optional screen-coordinate rectangle to capture.",
                        "properties": {
                            "x": { "type": "integer" },
                            "y": { "type": "integer" },
                            "width": { "type": "integer" },
                            "height": { "type": "integer" }
                        },
                        "required": ["x", "y", "width", "height"],
                        "additionalProperties": false
                    },
                    "maxWidth": { "type": "integer", "description": "Maximum image width in pixels (320-3840, default 1440)." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "list_windows",
            "description": "List visible desktop windows with their hwnd, title, process name, bounds (x, y, width, height), active, and minimized state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional substring filter matching window title or process name." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "screenshot_window",
            "description": "Capture a single desktop window as a PNG image by hwnd or title substring. Returns window origin and scale metadata.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "hwnd": { "type": "string", "description": "Window handle from list_windows." },
                    "title": { "type": "string", "description": "Window title or process substring." },
                    "maxWidth": { "type": "integer", "description": "Maximum image width in pixels (320-3840, default 1440)." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "focus_window",
            "description": "Focus, restore, minimize, maximize, move/resize, or close a desktop window by hwnd or title.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "hwnd": { "type": "string", "description": "Window handle from list_windows." },
                    "title": { "type": "string", "description": "Window title or process substring." },
                    "action": { "type": "string", "description": "focus (default), minimize, maximize, restore, move, or close." },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "launch_program",
            "description": "Launch a desktop application, executable, file, or URI (e.g., notepad, calc, code, or full path).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "program": { "type": "string", "description": "Executable name, path, file, or URI." },
                    "args": { "type": "array", "items": { "type": "string" }, "description": "Optional command-line arguments." },
                    "workingDir": { "type": "string", "description": "Optional working directory." },
                    "waitMs": { "type": "integer", "description": "Milliseconds to wait after launch (0-5000, default 400)." }
                },
                "required": ["program"],
                "additionalProperties": false
            }
        },
        {
            "name": "mouse_move",
            "description": "Move the mouse cursor to screen coordinates (x, y).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "x": { "type": "number" },
                    "y": { "type": "number" }
                },
                "required": ["x", "y"],
                "additionalProperties": false
            }
        },
        {
            "name": "mouse_click",
            "description": "Click the mouse at screen coordinates (x, y). Supports left, right, or middle button, single/double/triple clicks, and modifier keys.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "button": { "type": "string", "description": "left (default), right, or middle." },
                    "clicks": { "type": "integer", "description": "1 (default), 2 (double-click), or 3." },
                    "modifiers": { "type": "array", "items": { "type": "string" }, "description": "Optional modifiers such as ctrl, shift, alt." }
                },
                "required": ["x", "y"],
                "additionalProperties": false
            }
        },
        {
            "name": "mouse_drag",
            "description": "Press and drag the mouse smoothly from (fromX, fromY) to (toX, toY) in screen coordinates.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fromX": { "type": "number" },
                    "fromY": { "type": "number" },
                    "toX": { "type": "number" },
                    "toY": { "type": "number" },
                    "button": { "type": "string", "description": "left (default), right, or middle." },
                    "durationMs": { "type": "integer", "description": "Drag duration in milliseconds (20-5000, default 250)." },
                    "steps": { "type": "integer", "description": "Interpolation steps (2-60, default 16)." }
                },
                "required": ["fromX", "fromY", "toX", "toY"],
                "additionalProperties": false
            }
        },
        {
            "name": "mouse_scroll",
            "description": "Scroll the mouse wheel by dx/dy notches (positive dy scrolls up, negative dy scrolls down), optionally moving to (x, y) first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "dx": { "type": "integer", "description": "Horizontal wheel notches (-20 to 20)." },
                    "dy": { "type": "integer", "description": "Vertical wheel notches (-20 to 20). Positive is up, negative is down." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "keyboard_type",
            "description": "Type Unicode text into the currently focused desktop window.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string" },
                    "delayMs": { "type": "integer", "description": "Delay between characters in milliseconds (0-200, default 0)." }
                },
                "required": ["text"],
                "additionalProperties": false
            }
        },
        {
            "name": "keyboard_press",
            "description": "Press a key or keyboard shortcut chord such as Enter, Escape, Tab, Ctrl+C, Alt+F4, or Win+R.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "keys": { "type": "string" }
                },
                "required": ["keys"],
                "additionalProperties": false
            }
        },
        {
            "name": "wait_computer",
            "description": "Wait for a short duration (50-10000 ms) while an application launches or finishes rendering.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ms": { "type": "integer", "description": "Milliseconds to wait (default 500)." }
                },
                "additionalProperties": false
            }
        }
    ])
}

fn call_tool(name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "screen_info" => computer::screen_info(),
        "screenshot_screen" => computer::screenshot_screen(args),
        "list_windows" => computer::list_windows(args),
        "screenshot_window" => computer::screenshot_window(args),
        "focus_window" => computer::focus_window(args),
        "launch_program" => computer::launch_program(args),
        "mouse_move" => computer::mouse_move(args),
        "mouse_click" => computer::mouse_click(args),
        "mouse_drag" => computer::mouse_drag(args),
        "mouse_scroll" => computer::mouse_scroll(args),
        "keyboard_type" => computer::keyboard_type(args),
        "keyboard_press" => computer::keyboard_press(args),
        "wait_computer" => computer::wait_computer(args),
        _ => Err(format!("Unknown tool: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computer_mcp_advertises_all_tools_and_dispatches() {
        let init = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        });
        let resp = mcp_stdio::dispatch(&init, &META, &tools, &|_name, _args| Ok(json!({}))).unwrap();
        assert_eq!(resp["result"]["serverInfo"]["name"], "ce-ade-computer");

        let list = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let resp = mcp_stdio::dispatch(&list, &META, &tools, &|_name, _args| Ok(json!({}))).unwrap();
        let names: Vec<&str> = resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            [
                "screen_info",
                "screenshot_screen",
                "list_windows",
                "screenshot_window",
                "focus_window",
                "launch_program",
                "mouse_move",
                "mouse_click",
                "mouse_drag",
                "mouse_scroll",
                "keyboard_type",
                "keyboard_press",
                "wait_computer"
            ]
        );

        let call = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": { "name": "wait_computer", "arguments": { "ms": 50 } }
        });
        let resp = mcp_stdio::dispatch(&call, &META, &tools, &call_tool).unwrap();
        assert_eq!(resp["result"]["isError"], false);
        assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("50"));
    }
}
