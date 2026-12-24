//! A connection owns exactly one app-server. A transport error permanently
//! invalidates it: a lost reply cannot tell us whether a turn ran.
#[path = "agent_runtime/provider.rs"]
pub(crate) mod provider;
#[path = "agent_runtime/lifecycle.rs"]
pub(crate) mod lifecycle;

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

pub(crate) struct Client<W> {
    input: W,
    messages: Receiver<Vec<u8>>,
    serial: u64,
    failed: bool,
}

impl<W: Write> Client<W> {
    pub(crate) fn connect(
        input: W,
        output: impl Read + Send + 'static,
        deadline: Instant,
    ) -> Result<Self, String> {
        // Retain at most two complete wire frames during idle periods. Parsing
        // only on receipt avoids a queue of expanded JSON object trees.
        let (tx, rx) = mpsc::sync_channel(2);
        std::thread::Builder::new()
            .name("codex-reader".into())
            .spawn(move || {
                let mut reader = BufReader::new(output);
                loop {
                    let mut line = Vec::new();
                    if reader
                        .by_ref()
                        .take(16 * 1024 * 1024)
                        .read_until(b'\n', &mut line)
                        .is_err()
                        || !line.ends_with(b"\n")
                    {
                        break;
                    }
                    if line.iter().all(u8::is_ascii_whitespace) { continue; }
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let mut client = Self {
            input,
            messages: rx,
            serial: 0,
            failed: false,
        };
        client.request(
            "initialize",
            json!({"clientInfo":{"name":"ce-ade","version":env!("CARGO_PKG_VERSION")}}),
            deadline,
        )?;
        client.write(json!({"method":"initialized"}))?;
        Ok(client)
    }

    fn write(&mut self, value: Value) -> Result<(), String> {
        if self.failed {
            return Err("Codex connection closed.".into());
        }
        writeln!(self.input, "{value}")
            .and_then(|_| self.input.flush())
            .map_err(|e| {
                self.failed = true;
                format!("Codex connection failed: {e}")
            })
    }

    fn begin(&mut self, method: &str, params: Value) -> Result<u64, String> {
        self.serial += 1;
        self.write(json!({"method":method,"id":self.serial,"params":params}))?;
        Ok(self.serial)
    }

    fn receive(&mut self, deadline: Instant) -> Result<Option<(Value, Vec<u8>)>, String> {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            self.failed = true;
            return Err("Codex app-server timed out.".into());
        }
        match self
            .messages
            .recv_timeout(remaining.min(Duration::from_millis(50)))
        {
            Ok(line) => match serde_json::from_slice::<Value>(&line) {
                Ok(packet) if packet.is_object() => Ok(Some((packet, line))),
                _ => {
                    self.failed = true;
                    Err("Codex app-server returned an invalid protocol message.".into())
                }
            },
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                self.failed = true;
                Err("Codex app-server disconnected.".into())
            }
        }
    }

    // Server requests share the ID space with client calls. An approval can
    // never acknowledge a command, even if both use the same numeric ID.
    fn reject_request(&mut self, packet: &Value) -> Result<bool, String> {
        if packet.get("id").is_none() || packet.get("method").is_none() {
            return Ok(false);
        }
        let id = &packet["id"];
        let result = match packet["method"].as_str() {
            Some("item/commandExecution/requestApproval" | "item/fileChange/requestApproval") => {
                json!({"id":id,"result":{"decision":"decline"}})
            }
            Some("item/permissions/requestApproval") => {
                json!({"id":id,"result":{"permissions":{},"scope":"turn"}})
            }
            _ => json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}}),
        };
        self.write(result)?;
        Ok(true)
    }

    pub(crate) fn request(
        &mut self,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> Result<Value, String> {
        let id = self.begin(method, params)?;
        loop {
            let Some((mut packet, _)) = self.receive(deadline)? else {
                continue;
            };
            if self.reject_request(&packet)? || packet["id"] != id {
                continue;
            }
            if packet.get("error").is_some() || packet.get("result").is_none() {
                return Err(format!("Codex rejected {method}."));
            }
            return Ok(packet["result"].take());
        }
    }
}

#[test]
fn invalid_response_permanently_closes_connection_before_any_resubmit() {
    let deadline = Instant::now() + Duration::from_secs(2);
    let frames = b"{\"id\":1,\"result\":{}}\n\nmalformed\n{\"id\":2,\"result\":{}}\n";
    let mut client = Client::connect(Vec::new(), std::io::Cursor::new(frames), deadline).unwrap();
    assert!(client.request("model/list",json!({}),deadline).is_err());
    let written = client.input.len();
    assert!(client.request("model/list",json!({}),deadline).is_err());
    assert_eq!(written,client.input.len());
}

// Compile the adapter with the desktop binary. Routing stays disabled until
// provider sandbox and transcript parity have been verified.
#[path = "agent_runtime/bindings.rs"]
pub(crate) mod bindings;
#[path = "agent_runtime/turn.rs"]
pub(crate) mod turn;
