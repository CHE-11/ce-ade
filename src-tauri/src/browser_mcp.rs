//! Stdio MCP server for the editor browser.
//!
//! acpx launches this executable with `--ce-ade-browser-mcp`. The server talks
//! to the running app over the loopback bridge and does not open a window.
//!
//! Codex writes one JSON-RPC message per line. A Content-Length header is still
//! accepted, and the reply uses the same framing as the request.

use std::fs;
use std::io::{BufRead, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use crate::app_settings::default_settings_folder;
use crate::browser::MCP_FLAG;

struct Endpoint {
    port: u16,
    token: String,
    modified: SystemTime,
}

pub fn serve() {
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    let mut stdout = std::io::stdout();
    let _ = run(&mut reader, &mut stdout, &|name, args| {
        call_tool(name, args)
    });
}

fn run(
    reader: &mut impl BufRead,
    out: &mut impl Write,
    call: &dyn Fn(&str, &Value) -> Result<Value, String>,
) -> std::io::Result<()> {
    loop {
        let Some((frame, framing)) = read_frame(reader)? else {
            return Ok(());
        };
        let message = match serde_json::from_slice::<Value>(&frame) {
            Ok(message) => message,
            Err(_) => {
                write_frame(
                    out,
                    &rpc_error(&Value::Null, -32700, "Parse error"),
                    framing,
                )?;
                continue;
            }
        };
        if let Some(response) = dispatch(&message, call) {
            write_frame(out, &response, framing)?;
        }
    }
}

fn dispatch(
    message: &Value,
    call: &dyn Fn(&str, &Value) -> Result<Value, String>,
) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let id = message.get("id");
    if id.is_none() {
        return None;
    }
    let id = id.unwrap_or(&Value::Null);
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = match method {
        "initialize" => Ok(initialize_result(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => call_from(&params, call),
        _ => Err((-32601, "Method not found".to_string())),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => rpc_error(id, code, &message),
    })
}

fn initialize_result(params: &Value) -> Value {
    let protocol = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .filter(|version| !version.is_empty())
        .unwrap_or("2024-11-05");
    json!({
        "protocolVersion": protocol,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "ce-ade-browser", "version": "1.0.0" },
        "instructions": "Open http or https pages as tabs in the ce-ade editor. open_browser creates a new tab. navigate_browser changes a tab that is already open. read_browser lists the controls on that page. click_browser, type_browser, press_browser, and scroll_browser act on those controls. screenshot_browser returns the page image. These tools drive the editor browser, not the system browser."
    })
}

fn tools() -> Value {
    json!([
        {
            "name": "open_browser",
            "description": "Open a new browser tab in the ce-ade editor and load an http(s) page. Each call opens another tab. This is the in-app browser, not the system browser. At most 12 browser tabs can be open.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Page to open. A host without a scheme becomes https." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "navigate_browser",
            "description": "Load a URL in a browser tab that is already open in ce-ade. Pass key from list_browsers or open_browser. Without key, the focused browser tab is used, or a new tab opens when none is open.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Page to load. A host without a scheme becomes https." },
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "list_browsers",
            "description": "List browser tabs open in the ce-ade editor. Each entry has a key, URL, title, and whether that tab is focused.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "close_browser",
            "description": "Close one ce-ade browser tab by the key from list_browsers or open_browser.",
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
            "description": "Read the open editor browser tab. Returns the URL, title, visible text, and controls. Each control has a ref, role, and name. Pass a ref to click_browser or type_browser. Omit key to use the focused browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "click_browser",
            "description": "Click a control in the editor browser. Pass ref from read_browser, or text that appears on the control, such as a button label. x and y are viewport pixels when the control has no text. Omit key to use the focused browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." },
                    "ref": { "type": "string", "description": "Control ref from read_browser, such as e3." },
                    "text": { "type": "string", "description": "Visible label of the control to click." },
                    "x": { "type": "number", "description": "Viewport x in CSS pixels. Pass y as well." },
                    "y": { "type": "number", "description": "Viewport y in CSS pixels. Pass x as well." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "type_browser",
            "description": "Type into a text field in the editor browser. Pass ref from read_browser, or field as the field's label or placeholder. text is the value to write. Set submit true to press Enter after typing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." },
                    "ref": { "type": "string", "description": "Field ref from read_browser." },
                    "field": { "type": "string", "description": "Label or placeholder of the text field." },
                    "text": { "type": "string", "description": "Text to write into the field." },
                    "submit": { "type": "boolean", "description": "Press Enter after typing." }
                },
                "required": ["text"],
                "additionalProperties": false
            }
        },
        {
            "name": "press_browser",
            "description": "Send a key to the focused element in the editor browser. press is Enter, Escape, Tab, Backspace, Space, or an arrow key.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." },
                    "press": { "type": "string", "description": "Key to send, such as Enter or ArrowDown." }
                },
                "required": ["press"],
                "additionalProperties": false
            }
        },
        {
            "name": "scroll_browser",
            "description": "Scroll the editor browser page. direction is up, down, left, right, or top. amount is pixels, and defaults to 640.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." },
                    "direction": { "type": "string", "description": "up, down, left, right, or top." },
                    "amount": { "type": "number", "description": "Pixels to scroll. Defaults to 640." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "screenshot_browser",
            "description": "Capture the editor browser page as a JPEG image. Omit key to use the focused browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Browser tab key. Omit to use the focused browser tab." }
                },
                "additionalProperties": false
            }
        }
    ])
}

fn call_from(
    params: &Value,
    call: &dyn Fn(&str, &Value) -> Result<Value, String>,
) -> Result<Value, (i32, String)> {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    match call(name, &args) {
        Ok(value) => Ok(tool_result(value, false)),
        Err(error) => Ok(tool_result(json!({ "error": error }), true)),
    }
}

fn tool_result(value: Value, is_error: bool) -> Value {
    if let Some(data) = value
        .get("image")
        .and_then(Value::as_str)
        .filter(|data| !data.is_empty())
    {
        let mime = value
            .get("mimeType")
            .and_then(Value::as_str)
            .unwrap_or("image/jpeg");
        let text = value
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("Screenshot");
        return json!({
            "content": [
                { "type": "text", "text": text },
                { "type": "image", "data": data, "mimeType": mime }
            ],
            "isError": is_error
        });
    }
    let text = if let Some(text) = value.as_str() {
        text.to_string()
    } else {
        value.to_string()
    };
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error
    })
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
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
        "list_browsers" => get(&endpoint, "/browser/tabs"),
        "close_browser" => {
            let key = required_text(args, "key")?;
            post(&endpoint, "/browser/close", &json!({ "key": key }))
        }
        "read_browser" => post(&endpoint, "/browser/read", args),
        "click_browser" => post(&endpoint, "/browser/click", args),
        "type_browser" => post(&endpoint, "/browser/type", args),
        "press_browser" => post(&endpoint, "/browser/press", args),
        "scroll_browser" => post(&endpoint, "/browser/scroll", args),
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
    let directory = default_settings_folder().join("state").join("browsers");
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
    let text = serde_json::to_string(body).map_err(|error| error.to_string())?;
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
        .set_read_timeout(Some(Duration::from_secs(20)))
        .map_err(|error| error.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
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

#[derive(Clone, Copy)]
enum Framing {
    Lines,
    Headers,
}

fn read_frame(reader: &mut impl BufRead) -> std::io::Result<Option<(Vec<u8>, Framing)>> {
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            return Ok(None);
        }
        if line.len() > 1024 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "message too large",
            ));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']).trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_content_length(trimmed) {
            let body = read_headers(reader, trimmed)?;
            return Ok(Some((body, Framing::Headers)));
        }
        return Ok(Some((trimmed.as_bytes().to_vec(), Framing::Lines)));
    }
}

fn read_headers(reader: &mut impl BufRead, first: &str) -> std::io::Result<Vec<u8>> {
    let mut length = content_length(first);
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "incomplete headers",
            ));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']).trim();
        if trimmed.is_empty() {
            break;
        }
        if is_content_length(trimmed) {
            length = content_length(trimmed);
        }
    }
    let Some(length) = length else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "missing content length",
        ));
    };
    if length > 1024 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "message too large",
        ));
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    Ok(body)
}

fn is_content_length(line: &str) -> bool {
    line.split_once(':')
        .is_some_and(|(name, _)| name.eq_ignore_ascii_case("content-length"))
}

fn content_length(line: &str) -> Option<usize> {
    let value = line.split_once(':')?.1.trim();
    value.parse().ok()
}

fn write_frame(out: &mut impl Write, message: &Value, framing: Framing) -> std::io::Result<()> {
    let body = message.to_string();
    match framing {
        Framing::Lines => {
            out.write_all(body.as_bytes())?;
            out.write_all(b"\n")?;
        }
        Framing::Headers => {
            write!(out, "Content-Length: {}\r\n\r\n", body.len())?;
            out.write_all(body.as_bytes())?;
        }
    }
    out.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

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
                "list_browsers",
                "close_browser",
                "read_browser",
                "click_browser",
                "type_browser",
                "press_browser",
                "scroll_browser",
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
        assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 10);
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
