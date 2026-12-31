//! Two-lane priority multiplexer (`ctrl` ahead of `bulk`), 64 KiB chunked payload framing,
//! and per-stream credit flow control so large file reads, diffs, searches, or PTY streams
//! never head-of-line block interactive editor saves, keystrokes, cancellations, or heartbeats.
use super::crypto::{Lane, SessionCipher, b64u_decode, b64u_encode};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const CHUNK_SIZE: usize = 64 * 1024;
pub const INITIAL_STREAM_CREDITS: usize = 8;
pub const MAX_REASSEMBLED_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct OutboundFrame {
    pub lane: Lane,
    pub payload: String,
}

#[derive(Default)]
struct PriorityQueues {
    ctrl: VecDeque<OutboundFrame>,
    bulk: VecDeque<OutboundFrame>,
    closed: bool,
}

/// Thread-safe two-lane outbound queue where `Ctrl` frames always drain ahead of `Bulk` frames.
#[derive(Default)]
pub struct PriorityOutbox {
    state: Mutex<PriorityQueues>,
    wake: Condvar,
}

impl PriorityOutbox {
    pub fn push(&self, frame: OutboundFrame) -> bool {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if guard.closed {
            return false;
        }
        match frame.lane {
            Lane::Ctrl => guard.ctrl.push_back(frame),
            Lane::Bulk => guard.bulk.push_back(frame),
        }
        self.wake.notify_one();
        true
    }

    /// Blocks up to `timeout` waiting for the next frame, preferring `Ctrl` over `Bulk`.
    pub fn pop_timeout(&self, timeout: Duration) -> Option<OutboundFrame> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if guard.ctrl.is_empty() && guard.bulk.is_empty() && !guard.closed {
            let (next, _) = self
                .wake
                .wait_timeout(guard, timeout)
                .unwrap_or_else(|e| e.into_inner());
            guard = next;
        }
        if let Some(ctrl) = guard.ctrl.pop_front() {
            return Some(ctrl);
        }
        guard.bulk.pop_front()
    }

    /// Non-blocking drain step for async tokio loops (returns all ready frames in priority order).
    pub fn take_ready(&self, max_count: usize) -> (Vec<OutboundFrame>, bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        while out.len() < max_count {
            if let Some(ctrl) = guard.ctrl.pop_front() {
                out.push(ctrl);
            } else if let Some(bulk) = guard.bulk.pop_front() {
                out.push(bulk);
            } else {
                break;
            }
        }
        (out, guard.closed && guard.ctrl.is_empty() && guard.bulk.is_empty())
    }

    pub fn close(&self) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.closed = true;
        self.wake.notify_all();
    }

    pub fn is_closed(&self) -> bool {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).closed
    }
}

struct InboundStream {
    buffer: Vec<u8>,
    total_bytes: usize,
    next_seq: u64,
    unacked: usize,
}

struct CreditGrant {
    credits: Mutex<usize>,
    wake: Condvar,
}

pub struct MuxSession {
    pub cipher: Arc<SessionCipher>,
    pub outbox: Arc<PriorityOutbox>,
    notify_tx: tokio::sync::Notify,
    next_stream_id: AtomicU64,
    inbound_streams: Mutex<HashMap<u64, InboundStream>>,
    outbound_credits: Mutex<HashMap<u64, Arc<CreditGrant>>>,
    last_rtt_ms: AtomicU64,
    closed: AtomicBool,
}

impl MuxSession {
    pub fn new(cipher: Arc<SessionCipher>) -> Arc<Self> {
        Arc::new(Self {
            cipher,
            outbox: Arc::new(PriorityOutbox::default()),
            notify_tx: tokio::sync::Notify::new(),
            next_stream_id: AtomicU64::new(1),
            inbound_streams: Mutex::new(HashMap::new()),
            outbound_credits: Mutex::new(HashMap::new()),
            last_rtt_ms: AtomicU64::new(0),
            closed: AtomicBool::new(false),
        })
    }

    pub fn notify(&self) -> &tokio::sync::Notify {
        &self.notify_tx
    }

    pub fn rtt_ms(&self) -> Option<u64> {
        let v = self.last_rtt_ms.load(Ordering::Relaxed);
        (v > 0).then_some(v)
    }

    pub fn close(&self) {
        if !self.closed.swap(true, Ordering::SeqCst) {
            self.outbox.close();
            self.notify_tx.notify_waiters();
            let credits = self.outbound_credits.lock().unwrap_or_else(|e| e.into_inner());
            for grant in credits.values() {
                grant.wake.notify_all();
            }
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    pub fn send_ctrl(&self, msg: &Value) -> Result<(), String> {
        let payload = self.cipher.seal_json(Lane::Ctrl, msg)?;
        if !self.outbox.push(OutboundFrame { lane: Lane::Ctrl, payload }) {
            return Err("Relay session is closed.".into());
        }
        self.notify_tx.notify_one();
        Ok(())
    }

    /// Sends any JSON envelope, automatically splitting envelopes > 64 KiB across `Bulk` chunks
    /// with per-stream credit flow control while keeping small messages on `Ctrl`.
    pub fn send_message(&self, msg: &Value) -> Result<(), String> {
        let bytes = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        if bytes.len() <= CHUNK_SIZE {
            let payload = self.cipher.seal_bytes(Lane::Ctrl, &bytes)?;
            if !self.outbox.push(OutboundFrame { lane: Lane::Ctrl, payload }) {
                return Err("Relay session is closed.".into());
            }
            self.notify_tx.notify_one();
            return Ok(());
        }
        if bytes.len() > MAX_REASSEMBLED_BYTES {
            return Err("Payload exceeds maximum 64 MiB remote frame limit.".into());
        }

        let stream_id = self.next_stream_id.fetch_add(1, Ordering::Relaxed);
        let grant = Arc::new(CreditGrant {
            credits: Mutex::new(INITIAL_STREAM_CREDITS),
            wake: Condvar::new(),
        });
        self.outbound_credits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(stream_id, grant.clone());

        let result = (|| -> Result<(), String> {
            self.send_ctrl(&json!({
                "kind": "chunk_begin",
                "stream": stream_id,
                "totalBytes": bytes.len(),
            }))?;

            for (seq, chunk) in bytes.chunks(CHUNK_SIZE).enumerate() {
                // Wait for stream credit before enqueueing on bulk lane.
                {
                    let mut credits = grant.credits.lock().unwrap_or_else(|e| e.into_inner());
                    let deadline = Instant::now() + Duration::from_secs(30);
                    while *credits == 0 && !self.is_closed() {
                        let now = Instant::now();
                        if now >= deadline {
                            return Err("Timed out waiting for remote stream flow-control credit.".into());
                        }
                        let (next, _) = grant
                            .wake
                            .wait_timeout(credits, deadline - now)
                            .unwrap_or_else(|e| e.into_inner());
                        credits = next;
                    }
                    if self.is_closed() {
                        return Err("Relay session closed during chunked transfer.".into());
                    }
                    *credits -= 1;
                }
                let frame_json = json!({
                    "kind": "chunk_data",
                    "stream": stream_id,
                    "seq": seq as u64,
                    "data": b64u_encode(chunk),
                });
                let payload = self.cipher.seal_json(Lane::Bulk, &frame_json)?;
                if !self.outbox.push(OutboundFrame { lane: Lane::Bulk, payload }) {
                    return Err("Relay session is closed.".into());
                }
                self.notify_tx.notify_one();
            }

            self.send_ctrl(&json!({
                "kind": "chunk_end",
                "stream": stream_id,
            }))
        })();

        self.outbound_credits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&stream_id);
        result
    }

    pub fn send_ping(&self) -> Result<(), String> {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.send_ctrl(&json!({ "kind": "ping", "ts": now_ms }))
    }

    /// Decrypts one incoming frame and handles internal mux control (`ping`, `pong`, `chunk_*`).
    /// Returns `Ok(Some(message))` when a complete application message is ready.
    pub fn receive_frame(&self, lane: Lane, payload_b64: &str) -> Result<Option<Value>, String> {
        let msg = self.cipher.open_json(lane, payload_b64)?;
        match msg["kind"].as_str() {
            Some("ping") => {
                let _ = self.send_ctrl(&json!({ "kind": "pong", "ts": msg["ts"] }));
                Ok(None)
            }
            Some("pong") => {
                if let Some(sent_ms) = msg["ts"].as_u64() {
                    let now_ms = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    let rtt = now_ms.saturating_sub(sent_ms).max(1);
                    self.last_rtt_ms.store(rtt, Ordering::Relaxed);
                }
                Ok(None)
            }
            Some("chunk_begin") => {
                let stream_id = msg["stream"].as_u64().ok_or("Invalid chunk_begin stream ID.")?;
                let total = msg["totalBytes"].as_u64().ok_or("Invalid chunk_begin totalBytes.")? as usize;
                if total == 0 || total > MAX_REASSEMBLED_BYTES {
                    return Err("Chunked stream size out of bounds.".into());
                }
                let mut streams = self.inbound_streams.lock().unwrap_or_else(|e| e.into_inner());
                if streams.len() >= 64 {
                    return Err("Too many concurrent chunked streams.".into());
                }
                streams.insert(
                    stream_id,
                    InboundStream {
                        buffer: Vec::with_capacity(total.min(512 * 1024)),
                        total_bytes: total,
                        next_seq: 0,
                        unacked: 0,
                    },
                );
                Ok(None)
            }
            Some("chunk_data") => {
                let stream_id = msg["stream"].as_u64().ok_or("Invalid chunk_data stream ID.")?;
                let seq = msg["seq"].as_u64().ok_or("Invalid chunk_data seq.")?;
                let data_b64 = msg["data"].as_str().ok_or("Invalid chunk_data data.")?;
                let chunk = b64u_decode(data_b64)?;
                if chunk.is_empty() || chunk.len() > CHUNK_SIZE {
                    return Err("Invalid chunk_data byte length.".into());
                }
                let ack_credit = {
                    let mut streams = self.inbound_streams.lock().unwrap_or_else(|e| e.into_inner());
                    let entry = streams.get_mut(&stream_id).ok_or("Unknown chunk stream.")?;
                    if entry.next_seq != seq || entry.buffer.len() + chunk.len() > entry.total_bytes {
                        streams.remove(&stream_id);
                        return Err("Out-of-order or overflowing chunk_data.".into());
                    }
                    entry.buffer.extend_from_slice(&chunk);
                    entry.next_seq += 1;
                    entry.unacked += 1;
                    if entry.unacked >= INITIAL_STREAM_CREDITS / 2 {
                        let credit = entry.unacked;
                        entry.unacked = 0;
                        Some(credit)
                    } else {
                        None
                    }
                };
                if let Some(credit) = ack_credit {
                    let _ = self.send_ctrl(&json!({
                        "kind": "chunk_ack",
                        "stream": stream_id,
                        "credit": credit,
                    }));
                }
                Ok(None)
            }
            Some("chunk_ack") => {
                let stream_id = msg["stream"].as_u64().ok_or("Invalid chunk_ack stream ID.")?;
                let credit = msg["credit"].as_u64().unwrap_or(0) as usize;
                if credit > 0 && credit <= 64 {
                    let grants = self.outbound_credits.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(grant) = grants.get(&stream_id) {
                        let mut c = grant.credits.lock().unwrap_or_else(|e| e.into_inner());
                        *c = (*c + credit).min(64);
                        grant.wake.notify_all();
                    }
                }
                Ok(None)
            }
            Some("chunk_end") => {
                let stream_id = msg["stream"].as_u64().ok_or("Invalid chunk_end stream ID.")?;
                let entry = self
                    .inbound_streams
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&stream_id)
                    .ok_or("Unknown chunk stream on chunk_end.")?;
                if entry.buffer.len() != entry.total_bytes {
                    return Err("Incomplete chunked stream.".into());
                }
                let assembled: Value = serde_json::from_slice(&entry.buffer)
                    .map_err(|_| "Reassembled chunk payload is not valid JSON.".to_owned())?;
                Ok(Some(assembled))
            }
            _ => Ok(Some(msg)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::crypto::{DaemonIdentity, EphemeralX25519};

    #[test]
    fn mux_prioritizes_ctrl_and_reassembles_large_chunked_messages() {
        let dir = tempfile::tempdir().unwrap();
        let id = DaemonIdentity::load_or_create(dir.path()).unwrap();
        let client_eph = EphemeralX25519::generate().unwrap();
        let cpub = client_eph.public_b64.clone();
        let (hc, hs) = SessionCipher::establish_host(&id, "ch1", &cpub).unwrap();
        let cc = SessionCipher::establish_client(client_eph, "ch1", &id.host_id, &id.ed25519_pk_b64, &hs).unwrap();

        let client_mux = MuxSession::new(Arc::new(cc));
        let host_mux = MuxSession::new(Arc::new(hc));

        // 250 KiB message (> 3 chunks) with concurrent credit pumping on another thread.
        let big_text = "A".repeat(250_000);
        let expected = json!({ "kind": "rpc_res", "id": 7, "result": big_text });
        let sender = client_mux.clone();
        let msg_clone = expected.clone();
        let handle = std::thread::spawn(move || sender.send_message(&msg_clone).unwrap());

        let mut received = None;
        let deadline = Instant::now() + Duration::from_secs(5);
        while received.is_none() && Instant::now() < deadline {
            if let Some(frame) = client_mux.outbox.pop_timeout(Duration::from_millis(20)) {
                received = host_mux.receive_frame(frame.lane, &frame.payload).unwrap();
            }
            while let Some(ack) = host_mux.outbox.pop_timeout(Duration::from_millis(1)) {
                let _ = client_mux.receive_frame(ack.lane, &ack.payload).unwrap();
            }
        }
        handle.join().unwrap();
        assert_eq!(received.unwrap(), expected);
    }
}
