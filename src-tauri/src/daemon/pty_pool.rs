//! Daemon-hosted `portable-pty` terminal pool with an 8 MiB per-PTY circular byte scrollback
//! buffer (indexed by monotonic 64-bit byte offset) so laptop sleep / Wi-Fi reconnects replay
//! missed terminal output losslessly without unbounded host RAM growth, and survive `daemon reload`.
use crate::files::base64_encode;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use portable_pty::{Child, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

pub const MAX_DAEMON_PTYS: usize = 32;
pub const PTY_RING_CAP_BYTES: usize = 8 * 1024 * 1024;
const ANSI_TRUNCATION_BANNER: &[u8] =
    b"\x1b[0m\r\n[ce-ade: older terminal output rolled off 8 MiB scrollback buffer while disconnected]\r\n";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonPtyInfo {
    pub id: u64,
    pub cwd: String,
    pub shell: String,
    pub name: Option<String>,
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub start_offset: u64,
    pub end_offset: u64,
    pub windows_build: Option<u32>,
}

struct ScrollbackRing {
    /// Earliest byte offset still present in `bytes`.
    start_offset: u64,
    /// Total bytes ever appended (`start_offset + bytes.len() as u64`).
    end_offset: u64,
    bytes: VecDeque<u8>,
    exit_code: Option<i32>,
    exited: bool,
}

impl Default for ScrollbackRing {
    fn default() -> Self {
        Self {
            start_offset: 0,
            end_offset: 0,
            bytes: VecDeque::new(),
            exit_code: None,
            exited: false,
        }
    }
}

impl ScrollbackRing {
    fn append(&mut self, chunk: &[u8]) -> (u64, u64) {
        let from = self.end_offset;
        self.bytes.extend(chunk.iter().copied());
        self.end_offset = self.end_offset.saturating_add(chunk.len() as u64);
        if self.bytes.len() > PTY_RING_CAP_BYTES {
            let mut excess = self.bytes.len() - PTY_RING_CAP_BYTES;
            for _ in 0..excess {
                let _ = self.bytes.pop_front();
            }
            // Advance up to 3 extra bytes to align on a clean UTF-8 lead byte boundary.
            let mut align = 0usize;
            while align < 3
                && self
                    .bytes
                    .front()
                    .is_some_and(|&b| (b & 0b1100_0000) == 0b1000_0000)
            {
                let _ = self.bytes.pop_front();
                align += 1;
            }
            excess += align;
            self.start_offset = self.start_offset.saturating_add(excess as u64);
        }
        (from, self.end_offset)
    }

    /// Returns `(truncated, new_end_offset, raw_bytes)` since `after_offset`.
    fn slice_since(&self, after_offset: u64) -> (bool, u64, Vec<u8>) {
        if after_offset >= self.end_offset {
            return (false, self.end_offset, Vec::new());
        }
        if after_offset < self.start_offset {
            let mut out = Vec::with_capacity(ANSI_TRUNCATION_BANNER.len() + self.bytes.len());
            out.extend_from_slice(ANSI_TRUNCATION_BANNER);
            let (a, b) = self.bytes.as_slices();
            out.extend_from_slice(a);
            out.extend_from_slice(b);
            return (true, self.end_offset, out);
        }
        let skip = (after_offset - self.start_offset) as usize;
        let len = self.bytes.len().saturating_sub(skip);
        let mut out = Vec::with_capacity(len);
        for &b in self.bytes.iter().skip(skip) {
            out.push(b);
        }
        (false, self.end_offset, out)
    }
}

struct PtyEntry {
    id: u64,
    cwd: String,
    shell: String,
    name: Option<String>,
    windows_build: Option<u32>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    ring: Arc<Mutex<ScrollbackRing>>,
    alive: Arc<AtomicBool>,
}

pub type PtyEventSink = Arc<dyn Fn(Value) + Send + Sync>;

pub struct DaemonPtyPool {
    next_id: AtomicU64,
    sessions: Mutex<HashMap<u64, Arc<PtyEntry>>>,
    listeners: Mutex<Vec<PtyEventSink>>,
}

impl Default for DaemonPtyPool {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            sessions: Mutex::new(HashMap::new()),
            listeners: Mutex::new(Vec::new()),
        }
    }
}

#[cfg(windows)]
fn detect_windows_build() -> Option<u32> {
    use winreg::RegKey;
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let current = hklm
        .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        .ok()?;
    let raw: String = current.get_value("CurrentBuildNumber").ok()?;
    raw.trim().parse().ok()
}

#[cfg(not(windows))]
fn detect_windows_build() -> Option<u32> {
    None
}

impl DaemonPtyPool {
    pub fn add_listener(&self, sink: PtyEventSink) {
        self.listeners
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(sink);
    }

    fn broadcast(&self, event: Value) {
        let sinks = self
            .listeners
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        for sink in sinks {
            sink(event.clone());
        }
    }

    pub fn list(&self, cwd_filter: Option<&str>) -> Vec<DaemonPtyInfo> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<DaemonPtyInfo> = guard
            .values()
            .filter(|e| cwd_filter.is_none_or(|f| e.cwd == f))
            .map(|e| {
                let ring = e.ring.lock().unwrap_or_else(|p| p.into_inner());
                DaemonPtyInfo {
                    id: e.id,
                    cwd: e.cwd.clone(),
                    shell: e.shell.clone(),
                    name: e.name.clone(),
                    alive: e.alive.load(Ordering::Relaxed) && !ring.exited,
                    exit_code: ring.exit_code,
                    start_offset: ring.start_offset,
                    end_offset: ring.end_offset,
                    windows_build: e.windows_build,
                }
            })
            .collect();
        out.sort_by_key(|i| i.id);
        out
    }

    pub fn create(
        self: &Arc<Self>,
        cwd: &Path,
        shell: Option<&str>,
        rows: u16,
        cols: u16,
        name: Option<String>,
        env_pairs: &[(String, String)],
    ) -> Result<DaemonPtyInfo, String> {
        if !cwd.is_dir() {
            return Err(format!("Terminal directory does not exist: {}", cwd.display()));
        }
        let clean_cwd = crate::files::display_path(cwd);
        let cwd_str = clean_cwd.to_string_lossy().into_owned();
        {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            // Reap exited sessions first if approaching cap.
            if guard.len() >= MAX_DAEMON_PTYS {
                guard.retain(|_, entry| entry.alive.load(Ordering::Relaxed));
            }
            if guard.len() >= MAX_DAEMON_PTYS {
                return Err(format!("Maximum of {MAX_DAEMON_PTYS} active remote terminals reached."));
            }
        }

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Could not open PTY: {e}"))?;

        let chosen_shell = shell
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(crate::terminal::default_shell);

        let mut cmd = crate::terminal::shell_command(&clean_cwd, &chosen_shell, &[]);
        for (k, v) in env_pairs {
            cmd.env(k, v);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Could not start shell \"{chosen_shell}\": {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Could not clone PTY reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Could not acquire PTY writer: {e}"))?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let windows_build = detect_windows_build();
        let ring = Arc::new(Mutex::new(ScrollbackRing::default()));
        let alive = Arc::new(AtomicBool::new(true));
        let child_arc: Arc<Mutex<Box<dyn Child + Send + Sync>>> = Arc::new(Mutex::new(child));

        let entry = Arc::new(PtyEntry {
            id,
            cwd: cwd_str.clone(),
            shell: chosen_shell.clone(),
            name: name.clone(),
            windows_build,
            writer: Arc::new(Mutex::new(writer)),
            master: Arc::new(Mutex::new(pair.master)),
            child: child_arc.clone(),
            ring: ring.clone(),
            alive: alive.clone(),
        });

        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, entry);

        let pool = self.clone();
        thread::Builder::new()
            .name(format!("daemon-pty-{id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let slice = &buf[..n];
                            let (from, to) = ring.lock().unwrap_or_else(|e| e.into_inner()).append(slice);
                            pool.broadcast(json!({
                                "topic": "terminal.chunk",
                                "data": {
                                    "id": id,
                                    "data": base64_encode(slice),
                                    "fromOffset": from,
                                    "endOffset": to,
                                }
                            }));
                        }
                    }
                }
                alive.store(false, Ordering::SeqCst);
                let code = child_arc
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .wait()
                    .ok()
                    .map(|status| status.exit_code() as i32);
                {
                    let mut r = ring.lock().unwrap_or_else(|e| e.into_inner());
                    r.exited = true;
                    r.exit_code = code;
                }
                pool.broadcast(json!({
                    "topic": "terminal.exit",
                    "data": {
                        "id": id,
                        "code": code,
                    }
                }));
            })
            .map_err(|e| e.to_string())?;

        Ok(DaemonPtyInfo {
            id,
            cwd: cwd_str,
            shell: chosen_shell,
            name,
            alive: true,
            exit_code: None,
            start_offset: 0,
            end_offset: 0,
            windows_build,
        })
    }

    pub fn write(&self, id: u64, data_b64_or_utf8: &str, is_base64: bool) -> Result<(), String> {
        let entry = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("Terminal {id} does not exist."))?;
        let bytes = if is_base64 {
            STANDARD
                .decode(data_b64_or_utf8)
                .map_err(|_| "Invalid base64 terminal input.".to_owned())?
        } else {
            data_b64_or_utf8.as_bytes().to_vec()
        };
        let mut writer = entry.writer.lock().unwrap_or_else(|e| e.into_inner());
        writer
            .write_all(&bytes)
            .and_then(|()| writer.flush())
            .map_err(|e| format!("Failed writing to terminal {id}: {e}"))
    }

    pub fn resize(&self, id: u64, rows: u16, cols: u16) -> Result<(), String> {
        let entry = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("Terminal {id} does not exist."))?;
        let master = entry.master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed resizing terminal {id}: {e}"))
    }

    pub fn replay(&self, id: u64, after_offset: u64) -> Result<Value, String> {
        let entry = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("Terminal {id} does not exist."))?;
        let ring = entry.ring.lock().unwrap_or_else(|e| e.into_inner());
        let (truncated, end_offset, bytes) = ring.slice_since(after_offset);
        Ok(json!({
            "id": id,
            "truncated": truncated,
            "startOffset": ring.start_offset,
            "endOffset": end_offset,
            "data": base64_encode(&bytes),
            "exited": ring.exited,
            "exitCode": ring.exit_code,
        }))
    }

    pub fn kill(&self, id: u64) -> Result<(), String> {
        let removed = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        if let Some(entry) = removed {
            entry.alive.store(false, Ordering::SeqCst);
            let _ = entry.child.lock().unwrap_or_else(|e| e.into_inner()).kill();
        }
        Ok(())
    }

    pub fn kill_all(&self) {
        let drained: Vec<Arc<PtyEntry>> = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .map(|(_, v)| v)
            .collect();
        for entry in drained {
            entry.alive.store(false, Ordering::SeqCst);
            let _ = entry.child.lock().unwrap_or_else(|e| e.into_inner()).kill();
        }
    }

    pub fn active_count(&self) -> usize {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|e| e.alive.load(Ordering::Relaxed))
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrollback_ring_replays_exact_delta_and_truncates_cleanly_at_8mib() {
        let mut ring = ScrollbackRing::default();
        let (_, end1) = ring.append(b"hello ");
        let (_, end2) = ring.append(b"world\r\n");
        assert_eq!(end1, 6);
        assert_eq!(end2, 13);

        let (trunc, end, data) = ring.slice_since(6);
        assert!(!trunc);
        assert_eq!(end, 13);
        assert_eq!(data, b"world\r\n");

        // Overflow 8 MiB ring buffer with multi-byte UTF-8 ("é" = 0xC3 0xA9) to verify lead-byte alignment.
        let pattern = "é".repeat(5 * 1024 * 1024); // 10 MiB > 8 MiB
        ring.append(pattern.as_bytes());
        assert!(ring.start_offset > 13);

        let (trunc2, _, data2) = ring.slice_since(6);
        assert!(trunc2);
        assert!(data2.starts_with(ANSI_TRUNCATION_BANNER));
        // Tail after banner must be valid UTF-8!
        assert!(std::str::from_utf8(&data2[ANSI_TRUNCATION_BANNER.len()..]).is_ok());
    }
}
