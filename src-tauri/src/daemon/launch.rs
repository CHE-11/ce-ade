//! Starts the daemon so that nothing that ends the window can end it too.
use super::client::Client;
use super::{FLAG, HOME_FLAG};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};

/// Starts the real daemon and exits. The daemon's parent is then gone, so ending the window's
/// process tree, as `taskkill /T` does, cannot find it.
pub const LAUNCH_FLAG: &str = "--daemon-launch";
pub(super) const WINDOW_EXE: &str = "CE_ADE_WINDOW_EXE";
const START_WAIT: Duration = Duration::from_secs(20);

/// Names one exact executable. Reading its size and time is instant, unlike hashing a debug build.
pub fn build_id(exe: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(exe).map_err(|error| format!("Could not read {}: {error}", exe.display()))?;
    let changed = meta.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    Ok(format!("{}-{:x}-{:x}", env!("CARGO_PKG_VERSION"), meta.len(), changed.as_millis()))
}

/// Strip the size and timestamp from a build ID, preserving any prerelease suffix.
pub fn build_version(build: &str) -> &str {
    build.rsplitn(3, '-').nth(2).unwrap_or(build)
}

/// Copies the executable into a folder of its own. Windows locks a running program, so a daemon
/// that ran from the original would block every update and rebuild.
fn install(home: &Path, exe: &Path, build: &str) -> Result<PathBuf, String> {
    let failed = |error: std::io::Error| format!("Could not prepare ce-ade's agents: {error}");
    let versions = home.join("bin");
    let folder = versions.join(build);
    let name = exe.file_name().ok_or("Could not find ce-ade's own program.")?;
    let target = folder.join(name);
    if !target.is_file() {
        std::fs::create_dir_all(&folder).map_err(failed)?;
        // Two windows can do this at once. A rename never leaves half a program behind.
        let temp = folder.join(format!("{}.tmp", uuid::Uuid::new_v4()));
        std::fs::copy(exe, &temp).map_err(failed)?;
        if let Err(error) = std::fs::rename(&temp, &target) {
            let _ = std::fs::remove_file(&temp);
            if !target.is_file() {
                return Err(failed(error));
            }
        }
    }
    // Windows refuses to delete the copy that an older daemon still runs from. The next start gets it.
    for old in std::fs::read_dir(&versions).into_iter().flatten().flatten().filter(|entry| entry.file_name() != *build) {
        let _ = std::fs::remove_dir_all(old.path());
    }
    Ok(target)
}

fn detached(program: &Path, flag: &str, home: &Path) -> Command {
    let mut command = Command::new(program);
    command.arg(flag).arg(HOME_FLAG).arg(home).current_dir(home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // Set for the window's own test runs. It means nothing to the daemon.
    command.env_remove("CE_ADE_DEV_HIDDEN").env_remove("CE_ADE_PAIR_PIPE");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
}

#[cfg(windows)]
fn start(mut command: Command) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};
    let flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    // A terminal can hold its programs in a job that ends with it. Not every job lets one leave.
    command.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB).spawn().or_else(|_| command.creation_flags(flags).spawn())
}

#[cfg(unix)]
fn start(mut command: Command) -> std::io::Result<std::process::Child> {
    command.spawn()
}

/// Runs in the short-lived process between the window and the daemon.
pub fn relay(home: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    start(detached(&exe, FLAG, home)).map(drop).map_err(|error| error.to_string())
}

pub(crate) fn workspace_host(home: &Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let program = install(home, &exe, &build_id(&exe)?)?;
    let child = start(detached(&program, "--workspace-host", home)).map_err(|e| e.to_string())?;
    std::thread::spawn(move || { let mut child = child; let _ = child.wait(); });
    Ok(())
}

/// Connects to the profile's daemon, starting one when none runs. The caller compares
/// `Client::hello` with its own build.
pub fn ensure(home: &Path, exe: &Path, on_event: impl Fn(Option<Value>) + Clone + Send + 'static) -> Result<Client, String> {
    if let Ok(client) = Client::connect(home, on_event.clone()) {
        return Ok(client);
    }
    let error_file = home.join("daemon-error.txt");
    let _ = std::fs::remove_file(&error_file);
    let program = install(home, exe, &build_id(exe)?)?;
    let mut command = detached(&program, LAUNCH_FLAG, home);
    // The tray must reopen the installed app, not the daemon's versioned copy.
    command.env(WINDOW_EXE, exe);
    let mut launcher = start(command).map_err(|error| format!("Could not start ce-ade's agents: {error}"))?;
    let status = launcher.wait().map_err(|error| format!("Could not wait for ce-ade's agent launcher: {error}"))?;
    if !status.success() {
        let logged = std::fs::read_to_string(&error_file).ok().map(|text| text.trim().to_owned()).filter(|text| !text.is_empty());
        let detail = logged.unwrap_or_else(|| format!("Launcher exited with {status}."));
        return Err(format!("ce-ade's agents did not start. {detail}"));
    }
    let started = Instant::now();
    let end = started + START_WAIT;
    loop {
        match Client::connect(home, on_event.clone()) {
            Ok(client) => return Ok(client),
            Err(error) => {
                let logged = std::fs::read_to_string(&error_file).ok().map(|text| text.trim().to_owned()).filter(|text| !text.is_empty());
                if let Some(detail) = logged.filter(|_| started.elapsed() >= Duration::from_millis(500) || Instant::now() >= end) {
                    return Err(format!("ce-ade's agents did not start. {detail}"));
                }
                if Instant::now() >= end {
                    return Err(format!("ce-ade's agents did not start. {error}"));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}
