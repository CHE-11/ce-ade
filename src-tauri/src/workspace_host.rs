//! Local owner controls. Relay messages never enter the desktop command dispatcher.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::Mutex};

const LOGIN: &str = "--workspace-host-login";
const WORKER: &str = "--workspace-host";
static ADMIN: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    name: String,
    origin: String,
    projects: Vec<String>,
    edit: bool,
    files: String,
    execution: Execution,
    git: Git,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Execution {
    tasks: Vec<String>,
    terminal: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Git {
    commit: bool,
    merge: bool,
    publish: bool,
    #[serde(default)]
    sync: bool,
    #[serde(default)]
    discard: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Status {},
    Start { settings: Settings, enrollment: Option<String> },
    Stop {},
    CancelInvitation {},
    Invite { projects: Vec<String>, workspaces: Vec<String>, allow: Vec<String> },
    Revoke { device: String },
    Login { enabled: bool },
}

fn home() -> PathBuf {
    crate::app_settings::state_folder().join("workspace-host")
}

fn lease() -> Result<fs::File, String> {
    let file = fs::File::options().create(true).write(true).truncate(false)
        .open(home().join("host.lock")).map_err(|e| e.to_string())?;
    file.try_lock().map_err(|_| "Hosting is already active or starting.".to_string())?;
    Ok(file)
}

fn worker() -> Result<(), String> {
    let _lease = lease()?;
    let result = crate::daemon_cli::manage(&home(), json!({"action":"run"}));
    if let Err(message) = &result {
        let _ = fs::write(home().join("last-error.txt"), message);
    }
    result.map(drop)
}

pub(crate) fn headless() -> bool {
    let flag = std::env::args_os().nth(1);
    let result = match flag.as_deref().and_then(|v| v.to_str()) {
        Some(WORKER) => worker(),
        Some(LOGIN) => crate::daemon::launch::workspace_host(&home()),
        _ => return false,
    };
    if let Err(message) = result {
        eprintln!("Workspace host: {message}");
        std::process::exit(1);
    }
    true
}

fn startup_name() -> &'static str {
    if cfg!(debug_assertions) { "ce-ade-dev-host" } else { "ce-ade-host" }
}

#[cfg(windows)]
fn login(setting: Option<bool>) -> Result<bool, String> {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};
    let run = r"Software\Microsoft\Windows\CurrentVersion\Run";
    let user = RegKey::predef(HKEY_CURRENT_USER);
    if let Some(enabled) = setting {
        let (key, _) = user.create_subkey(run).map_err(|e| e.to_string())?;
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            key.set_value(startup_name(), &format!("\"{}\" {LOGIN}", exe.display())).map_err(|e| e.to_string())?;
        } else if let Err(error) = key.delete_value(startup_name()) {
            if error.kind() != std::io::ErrorKind::NotFound { return Err(error.to_string()); }
        }
    }
    Ok(user.open_subkey(run).and_then(|key| key.get_value::<String, _>(startup_name())).is_ok())
}

#[cfg(unix)]
fn login(setting: Option<bool>) -> Result<bool, String> {
    let user = std::env::var_os("HOME").map(PathBuf::from).ok_or("Missing home directory.")?;
    let name = startup_name();
    #[cfg(target_os = "macos")]
    let file = user.join(format!("Library/LaunchAgents/{name}.plist"));
    #[cfg(not(target_os = "macos"))]
    let file = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| user.join(".config"))
        .join(format!("autostart/{name}.desktop"));
    if let Some(true) = setting {
        let path = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = path.to_str().ok_or("Invalid application path.")?;
        if exe.contains(['\r', '\n']) { return Err("Invalid application path.".into()); }
        #[cfg(target_os = "macos")]
        let text = {
            let exe = exe.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
            format!("<plist version=\"1.0\"><dict><key>Label</key><string>{name}</string><key>ProgramArguments</key><array><string>{exe}</string><string>{LOGIN}</string></array><key>RunAtLoad</key><true/></dict></plist>")
        };
        #[cfg(not(target_os = "macos"))]
        let text = {
            let exe = exe.replace('\\', "\\\\\\\\").replace('"', "\\\\\"").replace('$', "\\\\$").replace('\x60', "\\\\\x60").replace('%', "%%");
            format!("[Desktop Entry]\nType=Application\nName=ce-ade host\nExec=\"{exe}\" {LOGIN}\n")
        };
        fs::create_dir_all(file.parent().unwrap()).and_then(|_| fs::write(&file, text)).map_err(|e| e.to_string())?;
    } else if setting == Some(false) && file.is_file() {
        fs::remove_file(&file).map_err(|e| e.to_string())?;
    }
    Ok(file.is_file())
}

fn admin(request: Request) -> Result<Value, String> {
    let _guard = ADMIN.lock().map_err(|_| "Host controls unavailable.")?;
    let dir = home();
    let error = dir.join("last-error.txt");
    let cmd = |value| crate::daemon_cli::manage(&dir, value);
    let status = || cmd(json!({"action": "status"}));
    let mut result = match request {
        Request::Start { settings, enrollment } => {
            // Initialize the private profile before acquiring the local file lock.
            if status()?["running"] == true { return Err("Stop the running host before changing its settings.".into()); }
            let guard = lease()?;
            cmd(json!({"action":"prepare", "settings": settings, "enrollment": enrollment}))?;
            fs::write(&error, "").map_err(|e| e.to_string())?;
            drop(guard);
            crate::daemon::launch::workspace_host(&dir)?;
            let mut state = status()?;
            for _ in 0..15 {
                if state["running"] == true || error.metadata().is_ok_and(|m| m.len() > 0) { break; }
                std::thread::sleep(std::time::Duration::from_millis(200));
                state = status()?;
            }
            state
        }
        Request::Login { enabled } => {
            if enabled && !dir.join("hosting.json").is_file() {
                return Err("Start hosting before enabling automatic startup.".into());
            }
            login(Some(enabled))?;
            status()?
        }
        other => cmd(serde_json::to_value(other).map_err(|e| e.to_string())?)?,
    };
    result["login"] = json!(login(None)?);
    if result["running"] != true {
        if let Ok(message) = fs::read_to_string(error) {
            if !message.is_empty() { result["error"] = json!(message); }
        }
        if lease().is_err() {
            result["running"] = json!(true);
            result["status"] = json!("Starting or stopping…");
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn workspace_host(window: tauri::WebviewWindow, request: Request) -> Result<Value, String> {
    if window.label() != "main" { return Err("Open Connect in the main window.".into()); }
    crate::spawn_git(move || admin(request)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_controls_do_not_expose_credentials_or_allow_worker_commands() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let call = |command| crate::daemon_cli::manage(&profile, command);
        let status = || call(json!({"action":"status"})).unwrap();
        let first = status();
        assert_eq!(first["running"], false);
        assert_eq!(first["id"].as_str().unwrap().len(), 64);
        let credential = "k".repeat(43);
        let mut prepare = json!({
            "action":"prepare", "enrollment":credential,
            "settings":{
                "name":"Host", "projects":[root.path()], "origin":"https://relay.example",
                "edit":false, "files":"none", "execution":{"tasks":[], "terminal":false},
                "git":{"commit":false, "merge":false, "publish":false}
            }
        });
        call(prepare.clone()).unwrap();
        let state = status();
        assert_eq!(state["id"], first["id"]);
        assert_eq!(state["enrolled"], true);
        assert!(!state.to_string().contains(&credential));
        prepare["settings"]["origin"] = json!("https://another.example");
        prepare["enrollment"] = Value::Null;
        call(prepare).unwrap();
        assert_eq!(status()["enrolled"], false);
        for invalid in [json!({"action":"run"}), json!({"action":"status","directory":"."})] {
            assert!(serde_json::from_value::<Request>(invalid).is_err());
        }
    }
}
