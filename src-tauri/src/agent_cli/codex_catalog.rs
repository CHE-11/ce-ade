//! Short-lived app-server connection for the model picker. Never opens a chat.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::hash::Hash;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

pub(super) struct Client<W> {
    input: W,
    messages: Receiver<Vec<u8>>,
    serial: u64,
    failed: bool,
}

impl<W: Write> Client<W> {
    pub(super) fn connect(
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
                    if line.iter().all(u8::is_ascii_whitespace) {
                        continue;
                    }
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

    fn receive(&mut self, deadline: Instant) -> Result<Option<Value>, String> {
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
                Ok(packet) if packet.is_object() => Ok(Some(packet)),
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

    pub(super) fn request(
        &mut self,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> Result<Value, String> {
        let id = self.begin(method, params)?;
        loop {
            let Some(mut packet) = self.receive(deadline)? else {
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
    assert!(client.request("model/list", json!({}), deadline).is_err());
    let written = client.input.len();
    assert!(client.request("model/list", json!({}), deadline).is_err());
    assert_eq!(written, client.input.len());
}

// Share overlapping probes only. A later request must reflect account changes.
type Pending<T> = OnceLock<Result<T, String>>;
pub(super) struct Startups<K, T> {
    active: Mutex<HashMap<K, Weak<Pending<T>>>>,
}

impl<K: Eq + Hash, T: Clone> Startups<K, T> {
    pub(super) fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
        }
    }

    fn acquire(&self, key: K) -> Arc<Pending<T>> {
        let mut entries = self.active.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|_, v| v.strong_count() > 0);
        if let Some(pending) = entries.get(&key).and_then(Weak::upgrade)
            && pending.get().is_none()
        {
            return pending;
        }
        let pending = Arc::new(OnceLock::new());
        entries.insert(key, Arc::downgrade(&pending));
        pending
    }

    pub(super) fn run(
        &self,
        key: K,
        start: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let pending = self.acquire(key);
        pending.get_or_init(start).clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn simultaneous_startups_share_only_the_same_scope_and_expire() {
        let manager = Startups::<(&str, &str), usize>::new();
        let barrier = Barrier::new(8);
        let starts = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for i in 0..8 {
                let manager = &manager;
                let starts = &starts;
                let barrier = &barrier;
                scope.spawn(move || {
                    let key = (if i < 4 { "a" } else { "b" }, "same-name");
                    let pending = manager.acquire(key);
                    barrier.wait();
                    let result = pending.get_or_init(|| Ok(starts.fetch_add(1, Ordering::Relaxed)));
                    assert!(result.is_ok());
                });
            }
        });
        assert_eq!(starts.load(Ordering::Relaxed), 2);
        assert!(
            manager
                .run(("a", "same-name"), || Err("offline".into()))
                .is_err()
        );
        assert_eq!(manager.run(("a", "same-name"), || Ok(7)), Ok(7));
    }
}
