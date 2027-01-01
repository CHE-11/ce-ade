//! libsecret's CLI talks to the desktop Secret Service. Never pass key bytes
//! as arguments, environment variables or shell text.
use super::{BROKEN, Key, Location, STANDARD, SecretKey, Uuid, Zeroizing};
use base64::Engine;
use std::io::Write;
use std::process::{Command, Stdio};

const UNAVAILABLE: &str = "Connect requires /usr/bin/secret-tool (libsecret) and an unlocked desktop Secret Service. Check the original login keyring.";

fn command(action: &str, id: Uuid) -> Command {
    let mut command = Command::new("/usr/bin/secret-tool");
    command.arg(action);
    if action == "store" {
        command.arg("--label=ce-ade Connect identity");
    }
    command.args(["application", "ce-ade.connect", "id", &id.to_string()])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command
}

pub(super) fn protect(bytes: &[u8]) -> Result<Location, String> {
    let id = Uuid::new_v4();
    let mut child = command("store", id).stdin(Stdio::piped()).spawn().map_err(|_| UNAVAILABLE)?;
    let text = Zeroizing::new(STANDARD.encode(bytes));
    let sent = child.stdin.take().ok_or(UNAVAILABLE)?.write_all(text.as_bytes());
    let status = child.wait().map_err(|_| UNAVAILABLE)?;
    if sent.is_err() || !status.success() { return Err(UNAVAILABLE.into()); }
    Ok(Location::SecretService { id })
}

pub(super) fn unprotect(location: &Location) -> Result<Zeroizing<Vec<u8>>, String> {
    let Location::SecretService { id } = location;
    let output = command("lookup", *id).stdout(Stdio::piped()).output().map_err(|_| UNAVAILABLE)?;
    let text = Zeroizing::new(output.stdout);
    if !output.status.success() || text.is_empty() { return Err(UNAVAILABLE.into()); }
    let bytes = Zeroizing::new(STANDARD.decode(text.trim_ascii()).map_err(|_| BROKEN)?);
    Ok(bytes)
}

pub(super) fn open(location: &Location) -> Result<Key, String> {
    let bytes = unprotect(location)?;
    SecretKey::from_slice(&bytes).map(Key::Software).map_err(|_| BROKEN.into())
}

pub(super) fn discard(location: &Location) {
    let Location::SecretService { id } = location;
    let _ = command("clear", *id).status();
}
