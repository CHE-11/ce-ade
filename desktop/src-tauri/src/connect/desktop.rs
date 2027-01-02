//! What this computer's own user can do with Connect: the window's command, starting at login and
//! `ce-ade daemon`. Devices never reach anything in this file.
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::path::Path;
#[cfg(unix)]
use std::path::PathBuf;
use std::time::Duration;

/// Starts the daemon without a window. It then hosts when remote access is on.
const LOGIN: &str = "--connect-login";
/// What an earlier version wrote into the login items.
const OLD_LOGIN: &str = "--workspace-host-login";

// Browser tabs share the main window. Check the invoking webview, not its parent window.
#[tauri::command]
pub(crate) async fn connect(webview: tauri::Webview, request: Value) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("Open Connect in the main window.".into());
    }
    crate::spawn_git(move || {
        if let Some(enabled) = request["login"].as_bool() {
            login(Some(enabled))?;
        }
        // Looking at the status must not start a daemon that nothing needs.
        if request["passive"] == true && !hosting() && saved()["devices"].as_array().is_none_or(|devices| devices.is_empty()) {
            return Ok(Value::Null);
        }
        let mut view = call(request)?;
        if view["revision"].is_u64() && view["devices"].is_array() {
            view["login"] = json!(login(None)?);
        }
        Ok(view)
    }).await?
}

fn saved() -> Value {
    std::fs::read(super::home().join("connect.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn hosting() -> bool {
    saved()["hosting"] == true
}

/// A daemon that was stopped, or never started since the last login, hosts again with the window.
pub(crate) fn resume() {
    std::thread::spawn(|| {
        if hosting() && let Err(error) = crate::agents::remote::connect(json!({"action": "state"})) {
            eprintln!("Could not resume remote access: {error}");
        }
    });
}

/// Runs when the user logs in. False for every other start.
pub(crate) fn headless() -> bool {
    if !std::env::args_os().nth(1).is_some_and(|flag| flag == LOGIN || flag == OLD_LOGIN) {
        return false;
    }
    if hosting() && let Err(error) = crate::agents::remote::connect(json!({"action": "state"})) {
        eprintln!("Could not resume remote access: {error}");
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
        let (key, _) = user.create_subkey(run).map_err(|error| error.to_string())?;
        if enabled {
            let exe = std::env::current_exe().map_err(|error| error.to_string())?;
            key.set_value(startup_name(), &format!("\"{}\" {LOGIN}", exe.display())).map_err(|error| error.to_string())?;
        } else if let Err(error) = key.delete_value(startup_name()) && error.kind() != std::io::ErrorKind::NotFound {
            return Err(error.to_string());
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
    if setting == Some(true) {
        let path = std::env::current_exe().map_err(|error| error.to_string())?;
        let exe = path.to_str().filter(|exe| !exe.contains(['\r', '\n'])).ok_or("Invalid application path.")?;
        #[cfg(target_os = "macos")]
        let text = {
            let exe = exe.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
            format!("<plist version=\"1.0\"><dict><key>Label</key><string>{name}</string><key>ProgramArguments</key><array><string>{exe}</string><string>{LOGIN}</string></array><key>RunAtLoad</key><true/></dict></plist>")
        };
        #[cfg(not(target_os = "macos"))]
        let text = {
            let exe = exe.replace('\\', "\\\\\\\\").replace('"', "\\\\\"").replace('$', "\\\\$").replace('\x60', "\\\\\x60").replace('%', "%%");
            format!("[Desktop Entry]\nType=Application\nName=ce-ade remote access\nExec=\"{exe}\" {LOGIN}\n")
        };
        std::fs::create_dir_all(file.parent().ok_or("Invalid login folder.")?).and_then(|()| std::fs::write(&file, text))
            .map_err(|error| error.to_string())?;
    } else if setting == Some(false) && file.is_file() {
        std::fs::remove_file(&file).map_err(|error| error.to_string())?;
    }
    Ok(file.is_file())
}

/// Earlier versions hosted from a separate Node.js program. Its relay registration, projects and
/// worktrees move over once. Devices pair again, because they were given rights one by one.
pub(super) fn adopt_previous_host(home: &Path) -> Result<(), String> {
    if home.join("identity.json").exists() {
        return Ok(());
    }
    let mut previous = home.with_file_name("workspace-host");
    if !previous.join("identity.json").is_file() && cfg!(not(debug_assertions)) {
        // Where `ce-ade daemon serve` kept the same files.
        previous = std::env::home_dir().unwrap_or_default().join(".ce-ade-remote");
    }
    let read = |name: &str| std::fs::read(previous.join(name)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    if !previous.join("identity.json").is_file() { return Ok(()); }
    // Two hosts with one identity would push each other off the relay.
    if let Some(session) = read("session.json") {
        stop_previous_host(&session);
    }
    // Migrate the old file in place before copying any identity metadata.
    super::wire::Identity::load(&previous)?;
    let identity = read("identity.json").ok_or("Could not open the previous host identity.")?;
    let saved = read("hosting.json").unwrap_or_default();
    let settings = &saved["settings"];
    let projects: Vec<super::Project> = settings["projects"].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(|path| {
        let path = Path::new(path).canonicalize().ok().filter(|path| path.is_dir())?;
        Some(super::Project { id: worktrees_of(&previous, &path).unwrap_or_else(|| super::project_id(&path)), path })
    }).collect();
    let origin = settings["origin"].as_str().and_then(|origin| super::relay::origin(origin).ok()).unwrap_or_default();
    let config = super::Config {
        version: super::VERSION, name: settings["name"].as_str().map(super::label).unwrap_or_default(),
        retired_proof: None,
        // Hosting again is the user's decision, because every device has to pair again.
        relay: origin, companion: String::new(), hosting: false, projects, all_projects: None, devices: Vec::new(),
    };
    std::fs::create_dir_all(home).map_err(|error| error.to_string())?;
    for entry in std::fs::read_dir(&previous).into_iter().flatten().flatten() {
        if entry.file_name().to_str().is_some_and(|name| name.starts_with("worktrees-") && name.ends_with(".json")) {
            let _ = std::fs::copy(entry.path(), home.join(entry.file_name()));
        }
    }
    super::write_private(&home.join("connect.json"), &json!(config))?;
    // Last, because this file tells the next start that everything moved.
    super::write_private(&home.join("identity.json"), &identity)
}

/// The ID that a project had, read from the list of worktrees that belong to it.
fn worktrees_of(previous: &Path, project: &Path) -> Option<uuid::Uuid> {
    let shown = |path: &Path| crate::files::display_path(path).to_string_lossy().into_owned();
    std::fs::read_dir(previous).ok()?.flatten().find_map(|entry| {
        let id = uuid::Uuid::parse_str(entry.file_name().to_str()?.strip_prefix("worktrees-")?.strip_suffix(".json")?).ok()?;
        let rows: Value = serde_json::from_slice(&std::fs::read(entry.path()).ok()?).ok()?;
        rows.as_array()?.iter().filter_map(|row| row["path"].as_str())
            .any(|path| crate::git::worktrees::chat_directory(&shown(project), &shown(Path::new(path))).is_ok()).then_some(id)
    })
}

fn stop_previous_host(session: &Value) {
    let (Some(address), Some(key)) = (session["address"].as_str(), session["key"].as_str()) else { return };
    let Ok(mut stream) = crate::daemon::transport::Stream::connect(address) else { return };
    let _ = stream.write_all(format!("{}\n", json!([key, "stop"])).as_bytes());
    // It answers once it has left the relay, and closes the connection.
    let _ = std::io::copy(&mut stream, &mut std::io::sink());
}

const HELP: &str = "Usage: ce-ade daemon <command>

  start [--relay https://HOST] [--companion https://SITE] [--project PATH ...] [--name NAME]
                             Let paired devices use these projects. Later starts keep the settings.
                             Ask the relay operator to allow the ID printed by ce-ade daemon id.
  pair [--access phone|chat|edit|full]
                             Show a link and a code for a phone or another computer.
  status                     Show the relay connection and the shared projects.
  devices                    List the paired devices.
  access DEVICE phone|chat|edit|full
  forget DEVICE              Disconnect a device and remove its access.
  id                         Print this computer's relay ID.
  stop                       Turn off remote access. Agents and pairings stay.

phone Chat and queue messages without direct file, Git or terminal access.
chat  Work with agents in their own worktrees, answer their requests and read files.
edit  Also edit and commit in those worktrees.
full  Also edit the original folders, use terminals and tasks, merge and publish.
";

/// `ce-ade daemon`, for computers without a screen.
pub fn command_line() -> i32 {
    // Release builds have no console of their own.
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn AttachConsole(process_id: u32) -> i32;
        }
        // SAFETY: ATTACH_PARENT_PROCESS takes no pointers. Debug builds already have a console.
        unsafe { AttachConsole(u32::MAX) };
        // The daemon outlives this command. If it held on to these, a caller such as SSH would wait for it.
        for handle in [std::io::stdin().as_raw_handle(), std::io::stdout().as_raw_handle(), std::io::stderr().as_raw_handle()] {
            // SAFETY: the standard handles stay open for the life of the process. A missing one only makes the call fail.
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
        }
    }
    let args: Vec<String> = std::env::args().skip(2).collect();
    match run(&args) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

fn call(request: Value) -> Result<Value, String> {
    let mut view = crate::agents::remote::connect(request)?;
    // A busy v5 daemon may predate the role rename and outlive its window.
    if let Some(devices) = view.get_mut("devices").and_then(Value::as_array_mut) {
        for device in devices {
            match device["role"].as_str() {
                Some("controller") => device["role"] = json!("pilot"),
                Some("agent") => device["role"] = json!("host"),
                _ => {}
            }
        }
    }
    Ok(view)
}

fn run(args: &[String]) -> Result<(), String> {
    let (command, rest) = args.split_first().map_or(("help", &[][..]), |(first, rest)| (first.as_str(), rest));
    let options = Options::read(rest)?;
    match (command, options.words.as_slice()) {
        ("start", []) => {
            let mut request = json!({"action": "configure", "hosting": true});
            for (key, value) in [("relay", options.relay), ("companion", options.companion), ("name", options.name)] {
                if let Some(value) = value {
                    request[key] = json!(value);
                }
            }
            if !options.projects.is_empty() {
                request["projects"] = options.projects.iter().map(|path| std::path::absolute(path).map(|path| json!(path)))
                    .collect::<Result<_, _>>().map_err(|error| error.to_string())?;
            }
            let mut view = call(request)?;
            for _ in 0..3 {
                if view["status"] != "connecting" {
                    break;
                }
                view = call(json!({"action": "state", "after": view["revision"]}))?;
            }
            print_status(&view)
        }
        ("pair", []) => pair(options.access.as_deref().unwrap_or("edit")),
        ("status", []) => print_status(&call(json!({"action": "state", "statusOnly": true}))?),
        ("devices", []) => {
            for device in call(json!({"action": "state"}))?["devices"].as_array().into_iter().flatten() {
                let text = |key: &str| device[key].as_str().unwrap_or("-");
                println!("{}  {:<10}  {:<5}  {}{}", text("id"), text("role"), text("access"), text("name"),
                    if device["online"] == true { "  (connected)" } else { "" });
            }
            Ok(())
        }
        ("access", [device, access]) => call(json!({"action": "update", "device": device, "access": access})).map(drop),
        ("forget", [device]) => call(json!({"action": "forget", "device": device})).map(drop),
        ("id", []) => {
            println!("{}", call(json!({"action": "state"}))?["id"].as_str().unwrap_or_default());
            Ok(())
        }
        ("stop", []) => call(json!({"action": "configure", "hosting": false})).map(drop),
        ("help" | "--help" | "-h", _) => {
            print!("{HELP}");
            Ok(())
        }
        _ => Err(HELP.into()),
    }
}

#[derive(Default)]
struct Options {
    relay: Option<String>,
    companion: Option<String>,
    name: Option<String>,
    access: Option<String>,
    projects: Vec<String>,
    words: Vec<String>,
}

impl Options {
    fn read(args: &[String]) -> Result<Self, String> {
        let mut options = Self::default();
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            let mut value = || args.next().cloned().ok_or_else(|| format!("{arg} needs a value."));
            match arg.as_str() {
                "--companion" => options.companion = Some(value()?),
                "--relay" => options.relay = Some(value()?),
                "--name" => options.name = Some(value()?),
                "--access" => options.access = Some(value()?),
                "--project" => options.projects.push(value()?),
                _ if arg.starts_with("--") => return Err(format!("Unknown option {arg}.\n\n{HELP}")),
                _ => options.words.push(arg.clone()),
            }
        }
        Ok(options)
    }
}

fn print_status(view: &Value) -> Result<(), String> {
    let text = |key: &str| view[key].as_str().unwrap_or_default();
    println!("{}: {}", text("name"), match text("status") {
        "off" => "Remote access is off.".to_owned(),
        "online" => format!("Connected to {}.", text("relay")),
        "unregistered" => "The relay does not know this computer.".to_owned(),
        "failed" => text("error").to_owned(),
        _ => format!("Connecting to {}…", text("relay")),
    });
    for project in view["projects"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        println!("  {project}");
    }
    if text("status") == "unregistered" {
        return Err(format!("Ask the operator to add this computer ID to COMPANION_DESKTOP_IDS and retry.\n{}", text("id")));
    }
    Ok(())
}

fn pair(access: &str) -> Result<(), String> {
    if !["phone", "chat", "edit", "full"].contains(&access) {
        return Err("Choose phone, chat, edit or full access.".into());
    }
    let known = |view: &Value| view["devices"].as_array().map_or(0, |devices| devices.iter().filter(|device| device["role"] == "pilot").count());
    let state = call(json!({"action": "state"}))?;
    // An older daemon would silently grant Edit for an unrecognized level.
    if access == "phone" && !state["shareAll"].is_boolean() {
        return Err("Restart the daemon to enable Phone permissions.".into());
    }
    let before = known(&state);
    let mut view = call(json!({"action": "pair", "access": access}))?;
    let (mut shown, mut asked) = (false, String::new());
    loop {
        if let Some(code) = view["invite"]["code"].as_str().filter(|_| !shown) {
            shown = true;
            if let Some(link) = view["invite"]["link"].as_str().filter(|s| !s.is_empty()) {
                println!("Open this private Companion link on your device or use the code below.\n\n  {link}\n");
            }
            println!("Enter this code on the other device within five minutes.\n\n  {} {} {}\n",
                &code[..3], &code[3..6], &code[6..]);
        }
        if let Some(matching) = view["request"]["match"].as_str().filter(|matching| *matching != asked) {
            asked = matching.to_owned();
            print!("{} wants to connect and has to show {matching}. Allow it? [y/N] ", view["request"]["name"].as_str().unwrap_or("A device"));
            let _ = std::io::stdout().flush();
            let mut answer = String::new();
            std::io::stdin().lock().read_line(&mut answer).map_err(|error| error.to_string())?;
            if !answer.trim().eq_ignore_ascii_case("y") {
                call(json!({"action": "cancelPairing"}))?;
                return Err("Declined.".into());
            }
            view = call(json!({"action": "approve", "match": asked}))?;
        }
        if known(&view) > before || (shown && view["invite"].is_null() && view["request"].is_null()) {
            break;
        }
        if view["status"] != "online" {
            return Err("The relay connection was lost. Try again.".into());
        }
        view = call(json!({"action": "state", "after": view["revision"]}))?;
        std::thread::sleep(Duration::from_millis(50));
    }
    if known(&view) > before {
        println!("Paired.");
        return Ok(());
    }
    Err("The code expired or a known device used it.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_previous_host_keeps_its_registration_and_projects_but_not_its_devices() {
        let root = tempfile::tempdir().unwrap();
        let (old, home) = (root.path().join("workspace-host"), root.path().join("connect"));
        let project = root.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let project = project.canonicalize().unwrap();
        for args in [&["init", "-q"][..], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]] {
            crate::git::command::git(&project, args).unwrap();
        }
        let shown = crate::files::display_path(&project);
        let worktree = crate::git::worktrees::create(shown.to_str().unwrap(), ".", "agent-1", "agent-1", Some("HEAD".into())).unwrap();
        let first = super::super::wire::Identity::load(&old).unwrap();
        let id = uuid::Uuid::new_v4();
        let save = |name: &str, value: Value| std::fs::write(old.join(name), value.to_string()).unwrap();
        save("hosting.json", json!({"enrollment": "proof", "settings": {"name": "Office", "origin": "https://relay.example", "projects": [project]}}));
        save(&format!("worktrees-{id}.json"), json!([{"path": worktree}]));
        adopt_previous_host(&home).unwrap();
        let config: super::super::Config = serde_json::from_slice(&std::fs::read(home.join("connect.json")).unwrap()).unwrap();
        assert_eq!(super::super::wire::Identity::load(&home).unwrap().id, first.id);
        assert_eq!((config.name.as_str(), config.relay.as_str()), ("Office", "https://relay.example"));
        assert_eq!(config.projects, [super::super::Project { id, path: project }]);
        assert!(!config.hosting && config.devices.is_empty() && home.join(format!("worktrees-{id}.json")).is_file());
        // A second start leaves what the user changed since then.
        std::fs::write(home.join("connect.json"), "{}").unwrap();
        adopt_previous_host(&home).unwrap();
        assert_eq!(std::fs::read(home.join("connect.json")).unwrap(), b"{}");
    }

    #[test]
    fn options_need_values() {
        let read = |args: &[&str]| Options::read(&args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>());
        let options = read(&["--project", "a", "device", "--project", "b"]).unwrap();
        assert_eq!((options.projects, options.words), (vec!["a".to_owned(), "b".to_owned()], vec!["device".to_owned()]));
        assert!(read(&["--relay"]).is_err() && read(&["--terminal"]).is_err());
    }
}
