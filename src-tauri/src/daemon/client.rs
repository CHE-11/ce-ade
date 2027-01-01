//! The window's connection to its daemon.
use super::transport::{Stream, address};
use super::{Hello, PROTOCOL, read_frame, read_state};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufReader, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const FRAME: u64 = 256 * 1024 * 1024;
const HELLO_WAIT: Duration = Duration::from_secs(5);
pub const GONE: &str = "The connection to ce-ade's agents was lost.";
const LATE: &str = "ce-ade's agents did not answer in time.";

/// True when nobody knows whether the request was carried out.
pub fn unanswered(error: &str) -> bool {
    matches!(error, GONE | LATE)
}

type Calls = Arc<Mutex<Option<HashMap<u64, Sender<Result<Value, String>>>>>>;

pub struct Client {
    stream: Stream,
    output: Mutex<Stream>,
    /// `None` once the connection is gone, so a late call fails at once.
    calls: Calls,
    next: AtomicU64,
    alive: Arc<AtomicBool>,
    hello: Hello,
}

impl Client {
    /// Connects to the running daemon. `on_event` gets each numbered event, and `None` when the
    /// connection ends.
    pub fn connect(home: &Path, mut on_event: impl FnMut(Option<Value>) + Send + 'static) -> Result<Self, String> {
        let stream = Stream::connect(&address(home, "control")).map_err(|error| format!("ce-ade's agents are not running: {error}"))?;
        // Another user can create a pipe with this name while no daemon runs.
        let saved = read_state(home).ok_or("ce-ade's agents are still starting.")?;
        if stream.peer(true).map_err(|error| error.to_string())? != saved.pid {
            return Err("Another program answered for ce-ade's agents.".into());
        }
        let input = stream.try_clone().map_err(|error| error.to_string())?;
        let output = stream.try_clone().map_err(|error| error.to_string())?;
        let calls: Calls = Arc::new(Mutex::new(Some(HashMap::new())));
        let alive = Arc::new(AtomicBool::new(true));
        let mut client = Self {
            stream, output: Mutex::new(output), calls: calls.clone(), next: AtomicU64::new(1), alive: alive.clone(), hello: Hello::default(),
        };
        std::thread::spawn(move || {
            let mut reader = BufReader::new(input);
            while let Ok(Some(mut message)) = read_frame(&mut reader, FRAME) {
                if message["seq"].is_u64() {
                    on_event(Some(message));
                    continue;
                }
                let Some(id) = message["id"].as_u64() else { continue };
                let call = calls.lock().unwrap_or_else(|e| e.into_inner()).as_mut().and_then(|calls| calls.remove(&id));
                if let Some(call) = call {
                    let _ = call.send(match message["error"].as_str() {
                        Some(error) => Err(error.to_owned()),
                        None => Ok(message["result"].take()),
                    });
                }
            }
            alive.store(false, Ordering::SeqCst);
            // Dropping the senders fails every open call.
            calls.lock().unwrap_or_else(|e| e.into_inner()).take();
            on_event(None);
        });
        let hello = client.call(json!({"op": "hello", "protocol": PROTOCOL}), HELLO_WAIT)?;
        client.hello = serde_json::from_value(hello).map_err(|error| error.to_string())?;
        Ok(client)
    }

    pub fn hello(&self) -> &Hello {
        &self.hello
    }

    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Stop every turn and wait for the daemon to exit. A delayed update confirmation
    /// must never stop a different daemon that has since taken over this profile.
    pub fn stop(&self, expected_epoch: Option<&str>, wait: Duration) -> Result<(), String> {
        if expected_epoch.is_some_and(|epoch| epoch.is_empty() || epoch != self.hello.epoch) {
            return Err("The daemon changed. Check its status before updating.".into());
        }
        self.stop_and_wait(false, wait)
    }

    pub fn stop_on_close(&self, wait: Duration) -> Result<(), String> {
        self.stop_and_wait(true, wait)
    }

    fn stop_and_wait(&self, automatic: bool, wait: Duration) -> Result<(), String> {
        self.call(json!({"op": "shutdown", "force": true, "automatic": automatic}), wait)?;
        let end = Instant::now() + Duration::from_secs(25);
        while self.alive() {
            if Instant::now() >= end {
                return Err("The agents did not stop in time.".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(())
    }

    pub fn call(&self, mut message: Value, wait: Duration) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        message["id"] = json!(id);
        let (sender, reply) = channel();
        self.calls.lock().unwrap_or_else(|e| e.into_inner()).as_mut().ok_or(GONE)?.insert(id, sender);
        {
            let mut output = self.output.lock().unwrap_or_else(|e| e.into_inner());
            output.write_all(format!("{message}\n").as_bytes()).map_err(|_| GONE)?;
        }
        match reply.recv_timeout(wait) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => Err(GONE.into()),
            Err(RecvTimeoutError::Timeout) => {
                if let Some(calls) = self.calls.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                    calls.remove(&id);
                }
                Err(LATE.into())
            }
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.stream.close();
    }
}
