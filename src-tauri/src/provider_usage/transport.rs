use super::Status;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{ChildStdin, ChildStdout, Stdio};
use std::sync::mpsc;
use std::time::Duration;

type Reply = Result<Value, Status>;
const MAX: u64 = 1024 * 1024;

/// Only fixed, internal CLI names and arguments reach this runner.
pub(super) fn run(
    name: &'static str,
    args: &[&str],
    protocol: fn(ChildStdin, ChildStdout) -> Reply,
) -> Reply {
    let path = crate::agent_cli::usage_program(name).ok_or(Status::Unavailable)?;
    let mut cmd = crate::agent_cli::cli_command(&path, args);
    crate::agent_cli::hide_window(&mut cmd);
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Status::Unavailable)?;
    let input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = tx.send(protocol(input, output));
    });
    let result = rx
        .recv_timeout(Duration::from_secs(12))
        .unwrap_or(Err(Status::Failed));
    if matches!(child.try_wait(), Ok(None)) {
        crate::agent_cli::stop_tree(&mut child);
    }
    let _ = child.wait();
    result
}

pub(super) fn plain(input: ChildStdin, output: ChildStdout) -> Reply {
    drop(input);
    let mut text = String::new();
    output
        .take(MAX + 1)
        .read_to_string(&mut text)
        .map_err(|_| Status::Failed)?;
    if text.len() as u64 > MAX {
        return Err(Status::Failed);
    }
    Ok(Value::String(text))
}

pub(super) fn document(input: ChildStdin, output: ChildStdout) -> Reply {
    drop(input);
    let mut bytes = Vec::new();
    output
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Status::Failed)?;
    if bytes.len() as u64 > MAX {
        return Err(Status::Failed);
    }
    // OpenClaw may print diagnostics before the JSON document.
    let mut stream = bytes.split(|b| *b == b'\n').scan(0, |offset, line| {
        let start = *offset;
        *offset += line.len() + 1;
        Some((start, line))
    });
    let (start, _) = stream
        .find(|(_, line)| line.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{'))
        .ok_or(Status::Failed)?;
    serde_json::from_slice(&bytes[start..]).map_err(|_| Status::Failed)
}

struct Rpc<R, W> {
    reader: R,
    writer: W,
    framed: bool,
}

impl<R: BufRead, W: Write> Rpc<R, W> {
    fn send(&mut self, message: Value) -> Result<(), Status> {
        let data = message.to_string();
        if self.framed {
            write!(
                self.writer,
                "Content-Length: {}\r\n\r\n{}",
                data.len(),
                data
            )
        } else {
            writeln!(self.writer, "{data}")
        }
        .and_then(|_| self.writer.flush())
        .map_err(|_| Status::Failed)
    }

    fn call(&mut self, id: i32, method: &str, params: Value) -> Reply {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        loop {
            let mut line = String::new();
            if self
                .reader
                .read_line(&mut line)
                .map_err(|_| Status::Failed)?
                == 0
            {
                return Err(Status::Failed);
            }
            if self.framed {
                let Some((header, size)) = line.split_once(':') else {
                    continue;
                };
                if !header.eq_ignore_ascii_case("Content-Length") {
                    continue;
                }
                let size = size
                    .trim()
                    .parse::<usize>()
                    .ok()
                    .filter(|n| *n <= MAX as usize)
                    .ok_or(Status::Failed)?;
                loop {
                    line.clear();
                    if self
                        .reader
                        .read_line(&mut line)
                        .map_err(|_| Status::Failed)?
                        == 0
                    {
                        return Err(Status::Failed);
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let mut body = vec![0; size];
                self.reader
                    .read_exact(&mut body)
                    .map_err(|_| Status::Failed)?;
                line = String::from_utf8(body).map_err(|_| Status::Failed)?;
            }
            let Ok(mut msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if msg["id"] != id {
                continue;
            }
            if let Some(error) = msg.get("error") {
                let message = error["message"].as_str().unwrap_or("").to_ascii_lowercase();
                return Err(if error["code"] == -32601 {
                    Status::Unsupported
                } else if message.contains("auth")
                    || message.contains("login")
                    || message.contains("sign in")
                {
                    Status::Unauthenticated
                } else {
                    Status::Failed
                });
            }
            return msg.get_mut("result").map(Value::take).ok_or(Status::Failed);
        }
    }
}

pub(super) fn codex(input: ChildStdin, output: ChildStdout) -> Reply {
    let mut rpc = Rpc {
        reader: BufReader::new(output.take(MAX)),
        writer: input,
        framed: false,
    };
    rpc.call(
        1,
        "initialize",
        json!({"clientInfo":{"name":"ce-ade","version":"1"}}),
    )?;
    rpc.send(json!({"jsonrpc":"2.0","method":"initialized"}))?;
    let account = rpc.call(2, "account/read", json!({"refreshToken":false}))?;
    match account["account"]["type"].as_str() {
        None => return Err(Status::Unauthenticated),
        Some("apiKey") => return Err(Status::Unsupported),
        _ => (),
    }
    let mut limits = rpc.call(3, "account/rateLimits/read", json!({}))?;
    if !limits.is_object() {
        return Err(Status::Failed);
    }
    limits["plan"] = account["account"]["planType"].clone();
    Ok(limits)
}

pub(super) fn copilot(input: ChildStdin, output: ChildStdout) -> Reply {
    let mut rpc = Rpc {
        reader: BufReader::new(output.take(MAX)),
        writer: input,
        framed: true,
    };
    rpc.call(1, "account.getQuota", json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_notifications_and_framed_replies() {
        let body = r#"{"id":1,"result":{"ok":true}}"#;
        for framed in [true, false] {
            let data = if framed {
                format!("Content-Length: {}\r\n\r\n{}", body.len(), body)
            } else {
                format!("{{\"method\":\"notice\"}}\n{body}\n")
            };
            let mut rpc = Rpc {
                reader: data.as_bytes(),
                writer: Vec::new(),
                framed,
            };
            assert_eq!(rpc.call(1, "probe", json!({})).unwrap()["ok"], true);
        }
    }
}
