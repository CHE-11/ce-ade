//! Shared stdio JSON-RPC framing and dispatch for ce-ade's built-in MCP servers.
//!
//! Codex writes one JSON-RPC message per line; Content-Length headers are also
//! accepted, and each reply uses the same framing as the request.

use std::io::{BufRead, Write};

use serde_json::{Value, json};

const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy)]
pub enum Framing {
    Lines,
    Headers,
}

pub struct ServerMeta<'a> {
    pub name: &'a str,
    pub version: &'a str,
    pub instructions: &'a str,
}

pub fn run_loop(
    reader: &mut impl BufRead,
    out: &mut impl Write,
    meta: &ServerMeta<'_>,
    tools: &dyn Fn() -> Value,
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
        if let Some(response) = dispatch(&message, meta, tools, call) {
            write_frame(out, &response, framing)?;
        }
    }
}

pub fn dispatch(
    message: &Value,
    meta: &ServerMeta<'_>,
    tools: &dyn Fn() -> Value,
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
        "initialize" => Ok(initialize_result(&params, meta)),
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

fn initialize_result(params: &Value, meta: &ServerMeta<'_>) -> Value {
    let protocol = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .filter(|version| !version.is_empty())
        .unwrap_or("2024-11-05");
    json!({
        "protocolVersion": protocol,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": meta.name, "version": meta.version },
        "instructions": meta.instructions
    })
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

pub fn tool_result(value: Value, is_error: bool) -> Value {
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

pub fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

pub fn read_frame(reader: &mut impl BufRead) -> std::io::Result<Option<(Vec<u8>, Framing)>> {
    loop {
        let mut line = String::new();
        let read = std::io::Read::take(&mut *reader, MAX_FRAME_BYTES as u64 + 1).read_line(&mut line)?;
        if read == 0 {
            return Ok(None);
        }
        if line.len() > MAX_FRAME_BYTES {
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
    let mut remaining = 64 * 1024usize;
    loop {
        let mut line = String::new();
        let read = std::io::Read::take(&mut *reader, remaining as u64 + 1).read_line(&mut line)?;
        remaining = remaining.checked_sub(read).ok_or_else(||
            std::io::Error::new(std::io::ErrorKind::InvalidData, "headers too large"))?;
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
    if length > MAX_FRAME_BYTES {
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

pub fn write_frame(
    out: &mut impl Write,
    message: &Value,
    framing: Framing,
) -> std::io::Result<()> {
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
