//! Stdio MCP server for the editor browser.
//!
//! The agent service launches this executable with `--ce-ade-browser-mcp`. The server talks
//! to the running app over the loopback bridge and does not open a window.

use std::cell::RefCell;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use crate::app_settings::state_folder;
use crate::mcp_stdio::{self, ServerMeta};

const META: ServerMeta<'_> = ServerMeta {
    name: "ce-ade-browser",
    version: "1.0.0",
    instructions: "Open and inspect http/https pages (including local dev servers like localhost:3000 or localhost:5173) in background tabs inside the ce-ade editor. Omit key to keep using the last tab addressed by this session. Pass a key from list_browsers to target a specific tab. Use list_browser_devices, devtools_browser and viewport_browser for responsive and installed web app previews on Windows. Use list_browsers to see already-open tabs, open_browser or navigate_browser to load a local URL, reload_browser after edits, read_browser to inspect DOM controls, headings, text, and recent errors, inspect_browser to inspect element styles/bounds/HTML, console_browser to inspect console logs and failed network requests, eval_browser to run JS or inspect app state, wait_browser to wait for async UI updates or loading spinners to disappear, and click_browser / hover_browser / select_browser / type_browser / press_browser / scroll_browser / screenshot_browser to interact and verify visually.",
};

struct Endpoint {
    port: u16,
    token: String,
    modified: SystemTime,
}

pub fn serve() {
    #[cfg(windows)]
    let _marker = crate::usage::mark_mcp("browser");
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    let mut stdout = std::io::stdout();
    let call = session_tools(call_tool);
    let _ = mcp_stdio::run_loop(&mut reader, &mut stdout, &META, &tools, &call);
}

// Each stdio server serves one agent. Keep its target independent of the user's
// editor selection and of other agents working in the same project.
fn session_tools(
    call: impl Fn(&str, &Value) -> Result<Value, String>,
) -> impl Fn(&str, &Value) -> Result<Value, String> {
    let target = RefCell::new(None::<String>);
    move |name, args| {
        if matches!(name, "list_browsers" | "list_browser_devices") {
            return call(name, args);
        }
        if name == "close_browser" {
            let result = call(name, args)?;
            if result["key"].as_str() == target.borrow().as_deref() {
                target.replace(None);
            }
            return Ok(result);
        }

        let explicit = args["key"].as_str().is_some_and(|s| !s.trim().is_empty());
        let result = if name == "open_browser" || explicit {
            call(name, args)?
        } else if let Some(key) = target.borrow().as_ref() {
            let mut args = args.clone();
            let fields = args.as_object_mut().ok_or("Expected browser arguments.")?;
            fields.insert("key".into(), json!(key));
            call(name, &args)?
        } else if name == "navigate_browser" {
            // Don't redirect an unrelated editor tab on the first navigation.
            call("open_browser", args)?
        } else {
            call(name, args)?
        };
        if let Some(key) = result.get("key").and_then(Value::as_str) {
            target.replace(Some(key.to_owned()));
        }
        Ok(result)
    }
}

pub fn tools() -> Value {
    json!([
        {
            "name": "open_browser",
            "description": "Open a new background browser tab in the ce-ade editor without changing editor focus and load an http(s) page. Localhost/127.0.0.1 defaults to http when no scheme is given. At most 12 browser tabs can be open.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Page to open." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "navigate_browser",
            "description": "Load a URL without changing editor focus. Omit key to use the last tab addressed by this session or open a new background tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Page to load." },
                    "key": { "type": "string", "description": "Browser tab key." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "reload_browser",
            "description": "Reload an open ce-ade browser tab after code changes. Omit key to reuse this session's last tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "back_browser",
            "description": "Navigate back in the browser tab history.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "forward_browser",
            "description": "Navigate forward in the browser tab history.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "list_browsers",
            "description": "List browser tabs open in the ce-ade editor with key, URL, title, and active state.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "list_browser_devices",
            "description": "List the in-app device presets with IDs, names, groups and CSS pixel dimensions. No tab required.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "devtools_browser",
            "description": "Check capabilities and current preview, open or close embedded DevTools for this tab. Closing resets emulation. Requires Windows and Embedded developer tools for previews.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." },
                    "command": { "type": "string", "enum": ["status", "open", "close"] }
                },
                "required": ["command"],
                "additionalProperties": false
            }
        },
        {
            "name": "viewport_browser",
            "description": "Preview a responsive page in embedded DevTools on Windows. Set a preset ID from list_browser_devices or both custom dimensions, or adjust the current preview. A new size starts with defaults. Mobile options apply to mobile previews only. Use preset full alone to reset. Inspect the rendered result with read_browser and screenshot_browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." },
                    "preset": { "type": "string", "description": "Device ID or full." },
                    "width": { "type": "integer", "minimum": 100, "maximum": 4096 },
                    "height": { "type": "integer", "minimum": 100, "maximum": 4096 },
                    "orientation": { "type": "string", "enum": ["portrait", "landscape"] },
                    "scale": { "enum": ["fit", 0.25, 0.5, 0.75, 1, 1.25, 1.5], "description": "Preview zoom, independent of CSS dimensions." },
                    "installed": { "type": "boolean", "description": "Simulate standalone display mode and safe areas." },
                    "keyboard": { "type": "boolean", "description": "Simulate the on-screen keyboard." },
                    "cutout": { "type": "boolean", "description": "Show the device cutout." },
                    "homeBar": { "type": "boolean", "description": "Show the home indicator." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "close_browser",
            "description": "Close one ce-ade browser tab by key.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." }
                },
                "required": ["key"],
                "additionalProperties": false
            }
        },
        {
            "name": "read_browser",
            "description": "Read the open editor browser tab: URL, title, readyState, viewport, consoleErrors, failedRequests, recentErrors, headings, emptyRoot hint, visible text, and interactive controls with ref, role, tag, name, selector, rect, value, checked, expanded/selected/invalid, and href.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." },
                    "selector": { "type": "string", "description": "Optional CSS selector to scope reading to a subtree." },
                    "maxText": { "type": "integer", "description": "Maximum text characters (200-24000, default 6000)." },
                    "maxElements": { "type": "integer", "description": "Maximum controls returned (1-300, default 150)." },
                    "includeHidden": { "type": "boolean", "description": "Include hidden controls (default false)." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "inspect_browser",
            "description": "Inspect one element in the editor browser by ref or CSS selector to get its rect, computed styles, overflow flags, key attributes, text, and outerHTML snippet.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." },
                    "ref": { "type": "string", "description": "Control ref from read_browser, such as e3." },
                    "selector": { "type": "string", "description": "CSS selector." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "click_browser",
            "description": "Click a control in the editor browser by ref, CSS selector, visible text, or viewport coordinates (x, y). Supports doubleClick, rightClick, and modifier keys.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key." },
                    "ref": { "type": "string", "description": "Control ref from read_browser, such as e3." },
                    "selector": { "type": "string", "description": "CSS selector." },
                    "text": { "type": "string", "description": "Visible label of the control." },
                    "x": { "type": "number", "description": "Viewport x in CSS pixels." },
                    "y": { "type": "number", "description": "Viewport y in CSS pixels." },
                    "doubleClick": { "type": "boolean" },
                    "rightClick": { "type": "boolean" },
                    "modifiers": { "type": "array", "items": { "type": "string" } }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "hover_browser",
            "description": "Hover over a control in the editor browser by ref, CSS selector, visible text, or (x, y) to trigger tooltips or hover menus.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "ref": { "type": "string" },
                    "selector": { "type": "string" },
                    "text": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "select_browser",
            "description": "Choose an option in a <select> dropdown by ref, CSS selector, or field label.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "ref": { "type": "string" },
                    "selector": { "type": "string" },
                    "field": { "type": "string" },
                    "value": { "type": "string", "description": "Option value attribute." },
                    "label": { "type": "string", "description": "Visible option text." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "type_browser",
            "description": "Type into a text field in the editor browser by ref, CSS selector, or field label. Clears the field by default unless clear is false. Set submit true to press Enter.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "ref": { "type": "string" },
                    "selector": { "type": "string" },
                    "field": { "type": "string" },
                    "text": { "type": "string" },
                    "clear": { "type": "boolean", "description": "Replace existing text (default true)." },
                    "submit": { "type": "boolean" }
                },
                "required": ["text"],
                "additionalProperties": false
            }
        },
        {
            "name": "press_browser",
            "description": "Send a key or shortcut (e.g., Enter, Escape, Tab, Ctrl+A, Shift+Tab, F5, ArrowDown) to the focused element.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "press": { "type": "string" }
                },
                "required": ["press"],
                "additionalProperties": false
            }
        },
        {
            "name": "scroll_browser",
            "description": "Scroll the editor browser page or a specific scrollable container (ref/selector). direction is up, down, left, right, top, or bottom.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "ref": { "type": "string" },
                    "selector": { "type": "string" },
                    "direction": { "type": "string" },
                    "amount": { "type": "number" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "console_browser",
            "description": "Read captured console logs (log, info, warn, error, debug), resource load errors, and fetch/XHR network requests with summary counts.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "level": { "type": "string", "description": "Optional log level filter (error, warn, log, info, debug)." },
                    "onlyErrors": { "type": "boolean", "description": "Only return warn/error logs and failed network requests (>=400 or status 0)." },
                    "includeNetwork": { "type": "boolean", "description": "Include captured fetch/XHR requests (default true)." },
                    "clear": { "type": "boolean", "description": "Clear buffers after reading." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "eval_browser",
            "description": "Evaluate a JavaScript expression (sync or Promise) inside the editor browser page and return its serialized value.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "expression": { "type": "string", "description": "JavaScript expression or IIFE to evaluate." },
                    "timeoutMs": { "type": "integer", "description": "Timeout for async promises (200-15000 ms, default 8000)." }
                },
                "required": ["expression"],
                "additionalProperties": false
            }
        },
        {
            "name": "wait_browser",
            "description": "Wait until a CSS selector becomes visible/hidden, text appears/disappears, URL matches, readyState completes, or wait a fixed duration ms.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "selector": { "type": "string" },
                    "selectorGone": { "type": "string", "description": "Wait until this selector is gone or hidden." },
                    "text": { "type": "string" },
                    "textGone": { "type": "string", "description": "Wait until this text disappears from the page." },
                    "urlContains": { "type": "string" },
                    "readyState": { "type": "string", "description": "interactive or complete." },
                    "timeoutMs": { "type": "integer", "description": "Condition timeout in ms (200-15000, default 8000)." },
                    "ms": { "type": "integer", "description": "Fixed delay in ms (50-10000) when no condition is given." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "screenshot_browser",
            "description": "Capture the editor browser page as an image. Supports fullPage, format (jpeg or png), and quality (1-100).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "fullPage": { "type": "boolean" },
                    "format": { "type": "string", "description": "jpeg (default) or png." },
                    "quality": { "type": "integer", "description": "JPEG quality 1-100 (default 75)." }
                },
                "additionalProperties": false
            }
        }
    ])
}

fn call_tool(name: &str, args: &Value) -> Result<Value, String> {
    let endpoint = live_endpoint()?;
    match name {
        "open_browser" => {
            let url = required_text(args, "url")?;
            post(&endpoint, "/browser/open", &json!({ "url": url }))
        }
        "navigate_browser" => {
            let url = required_text(args, "url")?;
            let key = args.get("key").and_then(Value::as_str).unwrap_or("").trim();
            let mut payload = json!({ "url": url });
            if !key.is_empty() {
                payload["key"] = json!(key);
            }
            post(&endpoint, "/browser/navigate", &payload)
        }
        "reload_browser" => post(&endpoint, "/browser/reload", args),
        "back_browser" => post(&endpoint, "/browser/back", args),
        "forward_browser" => post(&endpoint, "/browser/forward", args),
        "list_browsers" => post(&endpoint, "/browser/tabs", &json!({})),
        "list_browser_devices" => post(&endpoint, "/browser/devices", &json!({})),
        "devtools_browser" => post(&endpoint, "/browser/devtools", args),
        "viewport_browser" => post(&endpoint, "/browser/viewport", args),
        "close_browser" => {
            let key = required_text(args, "key")?;
            post(&endpoint, "/browser/close", &json!({ "key": key }))
        }
        "read_browser" => post(&endpoint, "/browser/read", args),
        "inspect_browser" => post(&endpoint, "/browser/inspect", args),
        "click_browser" => post(&endpoint, "/browser/click", args),
        "hover_browser" => post(&endpoint, "/browser/hover", args),
        "select_browser" => post(&endpoint, "/browser/select", args),
        "type_browser" => post(&endpoint, "/browser/type", args),
        "press_browser" => post(&endpoint, "/browser/press", args),
        "scroll_browser" => post(&endpoint, "/browser/scroll", args),
        "console_browser" => post(&endpoint, "/browser/console", args),
        "eval_browser" => post(&endpoint, "/browser/eval", args),
        "wait_browser" => post(&endpoint, "/browser/wait", args),
        "screenshot_browser" => post(&endpoint, "/browser/screenshot", args),
        _ => Err(format!("Unknown tool: {name}")),
    }
}

fn required_text(args: &Value, name: &str) -> Result<String, String> {
    let text = args.get(name).and_then(Value::as_str).unwrap_or("").trim();
    if text.is_empty() {
        Err(format!("Pass {name}."))
    } else {
        Ok(text.to_string())
    }
}

fn live_endpoint() -> Result<Endpoint, String> {
    let directory = state_folder().join("browsers");
    let mut endpoints = read_endpoints(&directory);
    endpoints.sort_by(|left, right| right.modified.cmp(&left.modified));
    if endpoints.is_empty() {
        return Err("ce-ade is not running.".into());
    }
    let mut last_error = "ce-ade is not running.".to_string();
    for endpoint in endpoints.into_iter().take(8) {
        match get(&endpoint, "/browser/health") {
            Ok(value) if value.get("ok") == Some(&Value::Bool(true)) => return Ok(endpoint),
            Ok(_) => {
                last_error = "ce-ade rejected the browser bridge token. Restart ce-ade.".into()
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

fn read_endpoints(directory: &std::path::Path) -> Vec<Endpoint> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                return None;
            }
            parse_endpoint(&path)
        })
        .collect()
}

fn parse_endpoint(path: &PathBuf) -> Option<Endpoint> {
    let text = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let port = u16::try_from(value.get("port")?.as_u64()?).ok()?;
    let token = value.get("token")?.as_str()?.to_string();
    if token.is_empty() || port == 0 {
        return None;
    }
    let modified = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH);
    Some(Endpoint {
        port,
        token,
        modified,
    })
}

fn get(endpoint: &Endpoint, path: &str) -> Result<Value, String> {
    exchange(endpoint, "GET", path, None)
}

fn post(endpoint: &Endpoint, path: &str, body: &Value) -> Result<Value, String> {
    let project = std::env::var("CE_ADE_PROJECT")
        .ok().filter(|path| !path.is_empty())
        .ok_or_else(|| "Browser project missing. Start a new agent session.".to_string())?;
    let mut payload = body.clone();
    payload["project"] = json!(project);
    let text = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
    exchange(endpoint, "POST", path, Some(text))
}

fn exchange(
    endpoint: &Endpoint,
    method: &str,
    path: &str,
    body: Option<String>,
) -> Result<Value, String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, endpoint.port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|_| "ce-ade is not running.".to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(25)))
        .map_err(|error| error.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|error| error.to_string())?;
    let body = body.unwrap_or_default();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        endpoint.token,
        body.len()
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|error| error.to_string())?;
    let mut buf = Vec::new();
    stream
        .read_to_end(&mut buf)
        .map_err(|_| "ce-ade did not answer.".to_string())?;
    let text = String::from_utf8_lossy(&buf);
    let (head, rest) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "ce-ade did not answer.".to_string())?;
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0);
    let payload: Value = serde_json::from_str(rest.trim())
        .unwrap_or_else(|_| json!({ "error": "ce-ade did not answer." }));
    if status == 200 {
        Ok(payload)
    } else {
        Err(payload
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("The browser request failed.")
            .to_string())
    }
}

#[cfg(test)]
fn dispatch(
    message: &Value,
    call: &dyn Fn(&str, &Value) -> Result<Value, String>,
) -> Option<Value> {
    mcp_stdio::dispatch(message, &META, &tools, call)
}

#[cfg(test)]
fn run(
    reader: &mut impl std::io::BufRead,
    out: &mut (impl Write + Send),
    call: &dyn Fn(&str, &Value) -> Result<Value, String>,
) -> std::io::Result<()> {
    mcp_stdio::run_loop(reader, out, &META, &tools, call)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::MCP_FLAG;

    #[test]
    fn background_targets_are_per_session_and_only_change_after_success() {
        let bridge = |name: &str, args: &Value| match name {
            "open_browser" => Ok(json!({ "key": args["url"] })),
            "list_browsers" => Ok(json!({ "tabs": [{ "key": "user", "active": true }] })),
            _ if args["key"] == "missing" => Err("Tab closed".to_string()),
            _ => Ok(json!({ "key": args["key"] })),
        };
        let first = session_tools(bridge);
        let second = session_tools(bridge);
        first("open_browser", &json!({ "url": "a" })).unwrap();
        second("navigate_browser", &json!({ "url": "b" })).unwrap();
        first("list_browsers", &json!({})).unwrap();
        first("list_browser_devices", &json!({})).unwrap();
        assert_eq!(first("viewport_browser", &json!({"preset": "small"})).unwrap()["key"], "a");
        assert_eq!(first("devtools_browser", &json!({"command": "status"})).unwrap()["key"], "a");
        assert_eq!(first("read_browser", &json!({})).unwrap()["key"], "a");
        assert_eq!(first("wait_browser", &json!({ "key": " " })).unwrap()["key"], "a");
        assert!(first("click_browser", &json!([])).is_err());
        assert_eq!(second("click_browser", &json!({})).unwrap()["key"], "b");
        first("read_browser", &json!({ "key": "c" })).unwrap();
        first("close_browser", &json!({ "key": "a" })).unwrap();
        assert!(first("read_browser", &json!({ "key": "missing" })).is_err());
        assert_eq!(first("screenshot_browser", &json!({})).unwrap()["key"], "c");
        first("close_browser", &json!({ "key": "c" })).unwrap();
        assert_eq!(first("navigate_browser", &json!({ "url": "d" })).unwrap()["key"], "d");
        assert_eq!(second("reload_browser", &json!({})).unwrap()["key"], "b");
    }

    #[test]
    fn initialize_and_tool_list_answer_and_notifications_do_not() {
        let init = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        });
        let response = dispatch(&init, &|_name, _args| Ok(json!({}))).unwrap();
        assert_eq!(response["id"], 1);
        assert_eq!(response["result"]["protocolVersion"], "2025-03-26");
        assert!(
            response["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("open_browser")
        );

        let list = json!({ "jsonrpc": "2.0", "id": "a", "method": "tools/list" });
        let response = dispatch(&list, &|_name, _args| Ok(json!({}))).unwrap();
        let names: Vec<&str> = response["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect();
        assert_eq!(
            names,
            [
                "open_browser",
                "navigate_browser",
                "reload_browser",
                "back_browser",
                "forward_browser",
                "list_browsers",
                "list_browser_devices",
                "devtools_browser",
                "viewport_browser",
                "close_browser",
                "read_browser",
                "inspect_browser",
                "click_browser",
                "hover_browser",
                "select_browser",
                "type_browser",
                "press_browser",
                "scroll_browser",
                "console_browser",
                "eval_browser",
                "wait_browser",
                "screenshot_browser"
            ]
        );

        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert!(dispatch(&note, &|_name, _args| Ok(json!({}))).is_none());
    }

    #[test]
    fn a_tool_call_uses_the_bridge_result() {
        let message = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": { "name": "open_browser", "arguments": { "url": "https://example.com" } }
        });
        let response = dispatch(&message, &|name, args| {
            assert_eq!(name, "open_browser");
            assert_eq!(args["url"], "https://example.com");
            Ok(json!({ "key": "b0011223344556677", "url": "https://example.com/" }))
        })
        .unwrap();
        assert_eq!(response["result"]["isError"], false);
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("b0011223344556677")
        );
    }

    #[test]
    fn the_mcp_flag_matches_the_process_argument() {
        assert_eq!(MCP_FLAG, "--ce-ade-browser-mcp");
    }

    #[test]
    fn codex_newline_messages_round_trip() {
        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            "\n",
        );
        let mut output = Vec::new();
        run(
            &mut std::io::Cursor::new(input.as_bytes()),
            &mut output,
            &|_name, _args| Ok(json!({})),
        )
        .unwrap();
        let text = String::from_utf8(output).unwrap();
        assert!(!text.contains("Content-Length"));
        let lines: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
        assert_eq!(lines.len(), 2);
        let init: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(init["id"], 1);
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        let list: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(list["id"], 2);
        assert_eq!(list["result"]["tools"], tools());
    }

    #[test]
    fn content_length_frames_still_round_trip() {
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        let input = format!("Content-Length: {}\r\n\r\n{body}", body.len());
        let mut output = Vec::new();
        run(
            &mut std::io::Cursor::new(input.as_bytes()),
            &mut output,
            &|_name, _args| Ok(json!({})),
        )
        .unwrap();
        let text = String::from_utf8(output).unwrap();
        let rest = text.split_once("\r\n\r\n").unwrap().1;
        let value: Value = serde_json::from_str(rest).unwrap();
        assert_eq!(value["id"], 1);
        assert_eq!(value["result"], json!({}));
        assert!(text.starts_with("Content-Length:"));
    }
}
