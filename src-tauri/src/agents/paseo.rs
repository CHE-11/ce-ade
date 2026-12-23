//! Discovery runs in a new, private profile directory. No project is passed.
pub mod managed;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

static CHECKING: AtomicBool = AtomicBool::new(false);
struct Checking;
impl Checking {
    fn acquire() -> Result<Self, String> {
        CHECKING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| "A Paseo connection check is already running.".to_string())
    }
}
impl Drop for Checking {
    fn drop(&mut self) {
        CHECKING.store(false, Ordering::Release);
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Report {
    version: String,
    models: Vec<String>,
    modes: Vec<String>,
}

fn parse(bytes: &[u8]) -> Result<Report, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "Invalid Paseo diagnostics response")?;
    if let Some(phase) = value.get("failure") {
        return Err(match phase.as_str() {
            Some("configuration") => "Check Node.js 22 or newer and the local Paseo installation.",
            Some("startup") => {
                "Could not start the local Paseo daemon. Check the CLI installation."
            }
            Some("identity") => "Paseo returned an unexpected local endpoint or version.",
            Some("connection") => "Could not authenticate the local Paseo connection.",
            Some("discovery") => {
                "Codex discovery failed. Check the provider installation and sign-in."
            }
            Some("shutdown") => {
                "Paseo shutdown was not confirmed. Inspect the diagnostic home before retrying."
            }
            _ => "Paseo diagnostics failed.",
        }
        .into());
    }
    let report: Report =
        serde_json::from_value(value).map_err(|_| "Invalid Paseo discovery fields")?;
    if report.version != super::runtime::PASEO_VERSION
        || report.models.is_empty()
        || report.models.iter().chain(&report.modes).any(|s| {
            s.is_empty()
                || s.len() > 128
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
        })
    {
        return Err("Invalid Paseo provider catalog".into());
    }
    Ok(report)
}

fn script(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/paseo-diagnostics.mjs"));
    #[cfg(not(debug_assertions))]
    {
        use tauri::Manager;
        Ok(_app
            .path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("paseo-resources/diagnostics.mjs"))
    }
}

pub fn diagnose(app: &tauri::AppHandle) -> Result<Report, String> {
    run_diagnostics(script(app)?, crate::app_settings::state_folder().join("paseo-diagnostics"))
}

fn run_diagnostics(script: PathBuf, root: PathBuf) -> Result<Report, String> {
    let _guard = Checking::acquire()?;
    let (mut child,home) = launch(script,root,false)?;
    collect(&mut child, home)
}

fn launch(script: PathBuf, root: PathBuf, managed: bool) -> Result<(std::process::Child, PathBuf), String> {
    launch_worker(script, root, managed, None)
}

fn launch_worker(script: PathBuf, root: PathBuf, managed: bool, project: Option<&str>) -> Result<(std::process::Child, PathBuf), String> {
    let (cli, version) = crate::agent_cli::paseo_installation()
        .ok_or("Install the Paseo CLI and restart ce-ade.")?;
    if version != super::runtime::PASEO_VERSION {
        return Err(format!("This diagnostic requires Paseo CLI {}.", super::runtime::PASEO_VERSION));
    }
    let node = crate::editor::resolve_program("node")?;
    if !script.is_file() {
        return Err("The Paseo diagnostic resource is missing.".into());
    }
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let home = if project.is_some() { root } else {
        let path = root.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        path
    };
    let mut cmd = Command::new(node);
    cmd.arg(script)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env("CE_ADE_PASEO_CLI", cli)
        .current_dir(&home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if managed { cmd.arg("--managed"); }
    if let Some(project) = project { cmd.arg(project); }
    crate::agent_cli::hide_window(&mut cmd);
    let child = cmd
        .spawn()
        .map_err(|e| format!("Cannot launch Node.js: {e}"))?;
    Ok((child,home))
}

fn collect(child: &mut std::process::Child, home: PathBuf) -> Result<Report, String> {
    let start = Instant::now();
    let stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(65536).read_to_end(&mut bytes).map(|_| bytes)
    });
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            if !status.success() {
                return Err(format!(
                    "Paseo diagnostics exited unexpectedly. Check Node.js 22+ and {}",
                    home.display()
                ));
            }
            break;
        }
        if start.elapsed() > Duration::from_secs(150) {
            drop(child.stdin.take());
        }
        if start.elapsed() > Duration::from_secs(185) {
            crate::agent_cli::stop_tree(child);
            return Err(format!(
                "Paseo diagnostics timed out. Check {}",
                home.display()
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let bytes = reader
        .join()
        .map_err(|_| "Failed to collect Paseo response")?
        .map_err(|e| e.to_string())?;
    parse(&bytes).map_err(|e| format!("{e} Diagnostic home: {}", home.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "starts an installed Paseo CLI and queries local Codex models"]
    fn live_packaged_diagnostic() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let report = run_diagnostics(
            root.join("paseo-resources/diagnostics.mjs"),
            root.join("../_reference_/paseo/paseo-testing/probe-native Ω"),
        ).unwrap();
        assert!(!report.models.is_empty());
        println!("Discovered {} Codex models", report.models.len());
    }
    #[test]
    fn diagnostics_are_serialized_and_released() {
        let guard = Checking::acquire().unwrap();
        assert!(Checking::acquire().is_err());
        drop(guard);
        assert!(Checking::acquire().is_ok());
    }
    #[test]
    fn rejects_invalid_catalogs_and_never_echoes_daemon_errors() {
        assert!(parse(br#"{"version":"0.22.3","models":["gpt-6"],"modes":["auto"]}"#).is_ok());
        for bad in [
            r#"{"failure":"secret"}"#,
            r#"{"version":"other","models":["a"],"modes":[]}"#,
            r#"{"version":"0.22.1","models":["gpt-6"],"modes":[]}"#,
            r#"{"version":"0.22.3","models":[],"modes":[]}"#,
        ] {
            assert!(!parse(bad.as_bytes()).unwrap_err().contains("secret"));
        }
    }
}
