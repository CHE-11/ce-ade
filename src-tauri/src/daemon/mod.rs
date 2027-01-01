//! ce-ade's agents run here, in a process of their own. Closing, restarting or rebuilding the
//! window does not stop them.
//!
//! - `server` accepts windows, runs one thread per turn and ends itself when nothing is left to do.
//! - `tray` shows that the daemon is running and can stop it when the window cannot.
//! - `turn` moves events, approvals and questions between a provider and the window.
//! - `driver` is what a provider has to implement, and what ce-ade supplies in return.
//! - `client` and `launch` are the window's side.
//!
//! Only `driver::Host` connects this module to the rest of ce-ade, so tests can run it alone.
pub mod client;
pub mod driver;
#[cfg(debug_assertions)]
pub mod fake;
pub mod launch;
pub mod log;
pub mod keep_awake;
pub mod process;
pub mod server;
pub mod transport;
pub mod tray;
pub mod turn;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, BufRead, Read};
use std::path::{Path, PathBuf};

/// Change this when the window and the daemon can no longer understand each other.
pub const PROTOCOL: u32 = 1;
pub const FLAG: &str = "--daemon";
pub const HOME_FLAG: &str = "--daemon-home";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hello {
    pub protocol: u32,
    /// Independent of local IPC. Older daemons advertise zero through serde's default.
    pub connect_protocol: u32,
    /// Names the exact executable. A rebuilt app replaces the daemon of the old build.
    pub build: String,
    pub pid: u32,
    /// Changes with every daemon, because event numbers start again.
    pub epoch: String,
}

/// Reads one message per line. `None` at the end of the stream.
pub fn read_frame(reader: &mut impl BufRead, limit: u64) -> io::Result<Option<Value>> {
    let mut line = Vec::new();
    if reader.by_ref().take(limit).read_until(b'\n', &mut line)? == 0 {
        return Ok(None);
    }
    if !line.ends_with(b"\n") {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "incomplete message"));
    }
    serde_json::from_slice(&line).map(Some).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

fn state_path(home: &Path) -> PathBuf {
    home.join("daemon.json")
}

/// The folder belongs to this user. A process of another user cannot claim to be the daemon,
/// because the window compares the pipe's owner with this file.
fn write_state(home: &Path, hello: &Hello) -> Result<(), String> {
    let write = || -> io::Result<()> {
        std::fs::create_dir_all(home)?;
        let temp = home.join(format!("daemon.{}.tmp", hello.pid));
        std::fs::write(&temp, serde_json::to_vec(hello)?)?;
        std::fs::rename(&temp, state_path(home))
    };
    write().map_err(|error| format!("Could not write the daemon's state: {error}"))
}

fn read_state(home: &Path) -> Option<Hello> {
    serde_json::from_slice(&std::fs::read(state_path(home)).ok()?).ok()
}

fn remove_state(home: &Path, hello: &Hello) {
    if read_state(home).is_some_and(|saved| saved.epoch == hello.epoch) {
        let _ = std::fs::remove_file(state_path(home));
    }
}
