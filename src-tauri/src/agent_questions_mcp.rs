//! Stdio MCP server for clarifying questions (`ce-ade-questions`).
//!
//! The agent service launches this executable with `--ce-ade-question-mcp`. The server talks
//! to the running app over the loopback bridge so agents can ask the user
//! clarifying questions and wait for their answers mid-turn.

use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use crate::agent_questions::SERVER_NAME;
use crate::app_settings::state_folder;
use crate::mcp_stdio::{self, ServerMeta};

const META: ServerMeta<'_> = ServerMeta {
    name: SERVER_NAME,
    version: "1.0.0",
    instructions: "Ask the user one or more clarifying questions when requirements, scope, or design decisions are genuinely ambiguous. Inspect the codebase first so your questions are grounded in facts. Do not call this for trivial yes/no confirmations or things you can look up in the repository. Calling ask_question pauses until the user submits their answers (or skips) in the chat UI.",
};

/// Set for chats that the daemon runs. The window may be closed when the agent asks.
pub(crate) const DAEMON_ADDRESS: &str = "CE_ADE_DAEMON_TOOLS";
pub(crate) const DAEMON_TOKEN: &str = "CE_ADE_DAEMON_TOKEN";

const ASK_HTTP_TIMEOUT: Duration = Duration::from_secs(3660);
const HEALTH_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

struct Endpoint {
    port: u16,
    token: String,
    modified: SystemTime,
}

pub fn serve() {
    #[cfg(windows)]
    let _marker = crate::usage::mark_mcp("questions");
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    let mut stdout = std::io::stdout();
    let _ = mcp_stdio::run_loop(&mut reader, &mut stdout, &META, &tools, &call_tool);
}

pub fn tools() -> Value {
    json!([
        {
            "name": "ask_question",
            "description": "Ask the user one or more multiple-choice clarifying questions in the chat UI and wait for their response before continuing. Use when genuinely unsure about requirements, scope, or design tradeoffs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Optional short heading summarizing what you are clarifying."
                    },
                    "questions": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 6,
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": {
                                    "type": "string",
                                    "description": "The question without 'select all that apply' or similar; the UI adds that."
                                },
                                "options": {
                                    "type": "array",
                                    "items": { "type": "string" },
                                    "description": "Choices unnumbered and without an 'Other' option; the UI adds both. Put a recommended answer first, prefixed with '(Recommended)'."
                                },
                                "multiSelect": {
                                    "type": "boolean",
                                    "description": "Whether the user can select several options."
                                }
                            },
                            "required": ["question", "options"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["questions"],
                "additionalProperties": false
            }
        }
    ])
}

fn call_tool(name: &str, args: &Value) -> Result<Value, String> {
    if name != "ask_question" {
        return Err(format!("Unknown tool: {name}"));
    }
    if let Ok(address) = std::env::var(DAEMON_ADDRESS) {
        return ask_daemon(&address, args);
    }
    let endpoint = live_endpoint()?;
    let project = std::env::var("CE_ADE_PROJECT").unwrap_or_default();
    let key = std::env::var("CE_ADE_QUESTION_SESSION")
        .map_err(|_| "Reconnect the agent session to enable questions.".to_string())?;
    let mut payload = args.clone();
    if let Some(map) = payload.as_object_mut() {
        map.insert("project".into(), Value::String(project));
        map.insert("sessionKey".into(), Value::String(key));
    } else {
        return Err("Invalid arguments for ask_question.".into());
    }
    post(&endpoint, "/questions/ask", &payload, ASK_HTTP_TIMEOUT)
}

fn ask_daemon(address: &str, args: &Value) -> Result<Value, String> {
    use std::io::{BufRead, BufReader};
    // Reject a malformed question before the user sees it.
    let (_, questions) = crate::agent_questions::normalize_questions(args)?;
    let gone = |error: std::io::Error| format!("ce-ade's agents are not reachable: {error}");
    let mut stream = crate::daemon::transport::Stream::connect(address).map_err(gone)?;
    let token = std::env::var(DAEMON_TOKEN).unwrap_or_default();
    writeln!(stream, "{}", json!({"id": 1, "op": "question", "token": token, "body": args})).map_err(gone)?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).map_err(gone)?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| "ce-ade's agents closed before the user answered.")?;
    if let Some(error) = reply["error"].as_str() {
        return Err(error.to_owned());
    }
    let answers = reply["result"]["answers"].as_array().cloned().unwrap_or_default();
    if !answers.iter().any(Value::is_string) {
        return Ok(json!({"status": "skipped", "message": "The user skipped answering these questions. Proceed using your best judgment and reasonable defaults."}));
    }
    let questions = serde_json::to_value(questions).map_err(|error| error.to_string())?;
    let rows: Vec<Value> = questions.as_array().into_iter().flatten().zip(answers)
        .map(|(question, answer)| json!({"question": question["question"], "answer": answer})).collect();
    Ok(json!({"status": "answered", "answers": rows}))
}

pub(crate) fn code_request(name: &str, args: &Value) -> Result<Value, String> {
    let endpoint = live_endpoint()?;
    let payload = json!({
        "project":std::env::var("CE_ADE_PROJECT").unwrap_or_default(),
        "key":std::env::var("CE_ADE_QUESTION_SESSION").unwrap_or_default(),
        "epoch":std::env::var("CE_ADE_CODE_EPOCH").ok().and_then(|s|s.parse::<u64>().ok()),
        "name":name,"args":args
    });
    post(&endpoint, "/codemode", &payload, ASK_HTTP_TIMEOUT)
}

fn live_endpoint() -> Result<Endpoint, String> {
    let directory = state_folder().join("questions");
    // A newer app sharing this profile must not receive another window's questions.
    let mut endpoints = match std::env::var("CE_ADE_QUESTION_HOST") {
        Ok(value) => {
            let pid = value.parse::<u32>().map_err(|_| "Invalid question host.")?;
            vec![parse_endpoint(&directory.join(format!("{pid}.json")))
                .ok_or("The original question host has closed. Reconnect the agent session.")?]
        }
        Err(_) => read_endpoints(&directory),
    };
    endpoints.sort_by(|left, right| right.modified.cmp(&left.modified));
    if endpoints.is_empty() {
        return Err("ce-ade is not running.".into());
    }
    let mut last_error = "ce-ade is not running.".to_string();
    for endpoint in endpoints.into_iter().take(8) {
        match get(&endpoint, "/questions/health", HEALTH_HTTP_TIMEOUT) {
            Ok(value) if value.get("ok") == Some(&Value::Bool(true)) => return Ok(endpoint),
            Ok(_) => {
                last_error = "ce-ade rejected the questions bridge token. Restart ce-ade.".into();
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

fn read_endpoints(directory: &Path) -> Vec<Endpoint> {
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

fn get(endpoint: &Endpoint, path: &str, timeout: Duration) -> Result<Value, String> {
    exchange(endpoint, "GET", path, None, timeout)
}

fn post(endpoint: &Endpoint, path: &str, body: &Value, timeout: Duration) -> Result<Value, String> {
    let text = serde_json::to_string(body).map_err(|error| error.to_string())?;
    exchange(endpoint, "POST", path, Some(text), timeout)
}

fn exchange(
    endpoint: &Endpoint,
    method: &str,
    path: &str,
    body: Option<String>,
    read_timeout: Duration,
) -> Result<Value, String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, endpoint.port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|_| "ce-ade is not running.".to_string())?;
    stream
        .set_read_timeout(Some(read_timeout))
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
            .unwrap_or("The question request failed.")
            .to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_questions::MCP_FLAG;

    #[test]
    fn mcp_flag_matches_expected_cli_argument() {
        assert_eq!(MCP_FLAG, "--ce-ade-question-mcp");
    }

    #[test]
    fn initialize_and_tools_list_expose_ask_question() {
        let init = mcp_stdio::dispatch(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
            &META,
            &tools,
            &call_tool,
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], SERVER_NAME);
        assert!(
            init["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("ask_question")
        );

        let listed = mcp_stdio::dispatch(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
            &META,
            &tools,
            &call_tool,
        )
        .unwrap();
        let tools_arr = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(tools_arr.len(), 1);
        assert_eq!(tools_arr[0]["name"], "ask_question");
    }

    #[test]
    fn unknown_tool_returns_error_payload() {
        let called = mcp_stdio::dispatch(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "nope", "arguments": {} }
            }),
            &META,
            &tools,
            &call_tool,
        )
        .unwrap();
        assert_eq!(called["result"]["isError"], true);
    }
}
