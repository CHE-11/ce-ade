use super::{Acpx, hide_window};
use serde::{Deserialize, Serialize};
use std::{fs, path::{Path, PathBuf}, process::Command};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    distro: String,
    acpx: String,
    pub(super) freehand: String,
    provider: String,
    model: String,
    #[serde(default)]
    home: String,
    #[serde(default)]
    node: String,
}

pub fn is(agent: &str) -> bool {
    agent.starts_with("freehand-wsl-")
}

pub(super) fn diagnostic(message: &str) -> &'static str {
    let lower = message.to_ascii_lowercase();
    if ["auth", "credential", "login", "api key", "401"].iter().any(|word| lower.contains(word)) {
        "FreeHand authentication failed. Run freehand login in the selected WSL distribution."
    } else if lower.contains("no named session") {
        "No named session found in WSL."
    } else {
        "FreeHand failed. Check the WSL distribution, provider and executable paths in Agent settings."
    }
}

// Normalize structured tool metadata only. Leave source text and tool output intact.
pub(super) fn prepare_event(message: &mut serde_json::Value, cwd: &str) {
    if let Some(error) = message.get_mut("error").filter(|e| !e.is_null()) {
        let safe = diagnostic(&error.to_string());
        *error = serde_json::json!({"code": error.get("code").and_then(|v| v.as_i64()).unwrap_or(-32000), "message": safe});
    }
    let Some(update) = message.pointer_mut("/params/update") else { return };
    if !matches!(update["sessionUpdate"].as_str(), Some("tool_call" | "tool_call_update")) { return; }
    let prefix = format!("{}/", cwd.trim_end_matches('/'));
    let normalize = |entry: &mut serde_json::Value| {
        for key in ["path", "file_path", "filePath", "oldPath", "newPath", "destination"] {
            let Some(value) = entry.get_mut(key) else { continue };
            if let Some(relative) = value.as_str().and_then(|p| p.strip_prefix(&prefix)) {
                if !relative.split('/').any(|part| part == "..") {
                    *value = serde_json::Value::String(relative.to_string());
                }
            }
        }
    };
    for key in ["locations", "content"] {
        if let Some(items) = update.get_mut(key).and_then(|v| v.as_array_mut()) {
            items.iter_mut().for_each(normalize);
        }
    }
    if let Some(input) = update.get_mut("rawInput") { normalize(input); }
}

fn file() -> PathBuf {
    #[cfg(test)]
    if let Some(dir) = std::env::var_os("CE_ADE_FREEHAND_TEST_DIR") {
        return PathBuf::from(dir).join("freehand-wsl.json");
    }
    crate::app_settings::default_settings_folder().join("freehand-wsl.json")
}

pub fn targets() -> Result<Vec<Target>, String> {
    match fs::read(file()) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Invalid freehand-wsl.json: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

pub fn target(agent: &str) -> Result<Target, String> {
    targets()?.into_iter().find(|t| t.id() == agent)
        .ok_or_else(|| "Connect FreeHand in Agent settings first.".into())
}

fn decode(bytes: &[u8]) -> String {
    if bytes.contains(&0) {
        String::from_utf16_lossy(&bytes.chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]])).collect::<Vec<_>>())
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

fn wsl(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("wsl.exe");
    hide_window(&mut cmd);
    use std::process::Stdio;
    let mut child = cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
        .map_err(|e| format!("Install WSL2 first. {e}"))?;
    let start = std::time::Instant::now();
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if start.elapsed().as_secs() >= 20 {
            let _ = child.kill();
            let _ = child.wait();
            return Err("WSL timed out. Check the distribution and try again.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = decode(&output.stdout);
    if !output.status.success() {
        return Err("WSL failed. Check the distribution and Linux executable paths.".into());
    }
    Ok(text.trim_start_matches('\u{feff}').trim().into())
}

pub fn distributions() -> Result<Vec<String>, String> {
    let names = wsl(&["--list", "--quiet"])?;
    let versions = wsl(&["--list", "--verbose"])?;
    Ok(names.lines().map(str::trim).filter(|name| !name.is_empty() &&
        versions.lines().any(|line| {
            let line = line.trim_start_matches([' ', '*']);
            line.strip_prefix(*name).is_some_and(|rest| rest.starts_with(char::is_whitespace)
                && rest.split_whitespace().last() == Some("2"))
        })).map(str::to_owned).collect())
}

impl Target {
    pub fn id(&self) -> String {
        format!("freehand-wsl-{}", self.distro.to_ascii_lowercase())
    }

    fn exec(&self, args: &[&str]) -> Result<String, String> {
        let mut command = vec!["-d", &self.distro, "--cd", "/", "--exec"];
        command.extend_from_slice(args);
        wsl(&command)
    }

    pub fn dir(&self) -> PathBuf {
        Path::new(&self.home).join(".acpx").join("sessions")
    }

    pub fn cwd(&self, project: &str) -> Result<String, String> {
        if !Path::new(project).is_dir() {
            return Err(format!("Project folder does not exist: {project}"));
        }
        let cwd = self.exec(&["/bin/sh", "-ec", r#"p=$(wslpath -a -u "$1"); test -d "$p"; printf %s "$p""#, "ce-ade", project])
            .map_err(|_| format!("Check {} and its mount for {project}.", self.distro))?;
        if !cwd.starts_with('/') {
            return Err(format!("Cannot access {project} in {}", self.distro));
        }
        Ok(cwd)
    }

    pub fn media_path(&self, path: &str) -> Result<String, String> {
        self.exec(&["wslpath", "-a", "-u", path])
    }

    pub fn status(&self) -> &'static str {
        match self.exec(&["/bin/sh", "-c", r#"
            export PATH="$1"
            test -x "$2" && test -x "$3" && test -x "$4" || exit 2
            if "$2" status >/dev/null 2>&1; then echo signed; else echo unknown; fi
        "#, "ce-ade", self.path().trim_start_matches("PATH="), &self.freehand, &self.acpx, &self.node]) {
            Ok(value) if value == "signed" => "authenticated",
            Ok(_) => "configured",
            Err(_) => "unavailable",
        }
    }

    fn path(&self) -> String {
        let bin = |p: &str| Path::new(p).parent().unwrap_or(Path::new("/")).display().to_string();
        format!("PATH={}:{}:{}:/usr/local/bin:/usr/bin:/bin", bin(&self.node), bin(&self.acpx), bin(&self.freehand))
    }

    fn adapt(&self, args: &mut [String], cwd: &str) -> Result<(), String> {
        let id = self.id();
        let index = args.iter().position(|arg| arg == &id).ok_or("Missing FreeHand agent")?;
        if index < 2 || args[0] != "--cwd" {
            return Err("Missing ACPX working directory".into());
        }
        args[index] = "freehand".into();
        args[1] = cwd.into();
        Ok(())
    }

    pub(super) fn runner(&self, project: &str, args: &mut [String]) -> Result<Acpx, String> {
        let cwd = self.cwd(project)?;
        self.adapt(args, &cwd)?;
        Ok(Acpx {
            program: "wsl.exe".into(),
            prefix: vec!["-d".into(), self.distro.clone(), "--cd".into(), cwd,
                "--exec".into(), "/usr/bin/env".into(), self.path(), self.acpx.clone()],
            via_npx: false,
        })
    }
}

static SAVE: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn save(targets: &[Target]) -> Result<(), String> {
    fs::create_dir_all(file().parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = file().with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&tmp, serde_json::to_vec_pretty(targets).map_err(|e| e.to_string())?)
        .and_then(|_| fs::rename(tmp, file())).map_err(|e| e.to_string())
}

pub fn disconnect(distro: &str) -> Result<(), String> {
    let _guard = SAVE.lock().map_err(|_| "FreeHand setup interrupted")?;
    let mut saved = targets()?;
    let t = saved.iter().find(|t| t.distro == distro).ok_or("Unknown distribution")?;
    if super::running_lock().values().any(|run| run.agent == t.id()) {
        return Err("Stop running FreeHand turns before disconnecting.".into());
    }
    saved.retain(|t| t.distro != distro);
    save(&saved)
}

pub fn connect(mut t: Target) -> Result<Target, String> {
    let _guard = SAVE.lock().map_err(|_| "FreeHand setup interrupted")?;
    let mut saved = targets()?;
    if !distributions()?.contains(&t.distro) {
        return Err("Select an available WSL2 distribution.".into());
    }
    if t.id().len() > 40 || !t.distro.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err("Use a distribution name up to 27 characters with letters, digits, dots, underscores or hyphens.".into());
    }
    for value in [&t.provider, &t.model].into_iter().filter(|s| !s.is_empty()) {
        super::validate_token(value, "provider or model")?;
    }
    // A fixed script with no interpolated user input. Exclude Windows npm shims.
    let found = t.exec(&["/bin/sh", "-c", r#"
        PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.local/share/ce-ade-freehand/bin:/usr/local/bin:/usr/bin:/bin"
        for dir in "$HOME"/.nvm/versions/node/*/bin; do
            if [ -x "$dir/node" ]; then PATH="$dir:$PATH"; fi
        done
        wslpath -w "$HOME"
        for tool in freehand acpx node; do command -v "$tool" || echo missing; done
    "#])?;
    let mut lines = found.lines();
    t.home = lines.next().ok_or("Missing WSL home")?.into();
    let freehand = lines.next().unwrap_or("");
    let acpx = lines.next().unwrap_or("");
    if t.freehand.is_empty() { t.freehand = freehand.into(); }
    if t.acpx.is_empty() { t.acpx = acpx.into(); }
    let sibling = Path::new(&t.acpx).parent().unwrap_or(Path::new("")).join("node").display().to_string();
    t.node = if sibling.starts_with('/') && t.exec(&["test", "-x", &sibling]).is_ok() {
        sibling
    } else { lines.next().unwrap_or("").into() };
    for (path, help) in [
        (&t.freehand, "Run uv tool install freehand-ai and freehand login"),
        (&t.acpx, "Install Linux Node.js and run npm install -g acpx"),
        (&t.node, "Install Linux Node.js in WSL"),
    ] {
        if !path.starts_with('/') || path.starts_with("/mnt/") || path.contains([':', '\n'])
            || t.exec(&["/bin/sh", "-c", r#"test -f "$1" && test -x "$1""#, "ce-ade", path]).is_err() {
            return Err(format!("{help} in {} or check executable paths.", t.distro));
        }
    }
    let path = t.path();
    t.exec(&["/usr/bin/env", &path, &t.acpx, "--version"])?;
    t.exec(&["/usr/bin/env", &path, &t.freehand, "acp", "--help"])?;
    let mut argv = vec![t.freehand.as_str()];
    for (flag, value) in [("--provider", &t.provider), ("--model", &t.model)] {
        if !value.is_empty() { argv.extend([flag, value.as_str()]); }
    }
    argv.push("acp");
    let json = serde_json::to_string(&argv).map_err(|e| e.to_string())?;
    t.exec(&["/usr/bin/env", &path, &t.node, "-e", include_str!("freehand-config.cjs"), &json])
        .map_err(|_| "Check FreeHand ACP session support, provider, and ~/.acpx/config.json in WSL.".to_string())?;
    saved.retain(|old| old.id() != t.id());
    saved.push(t.clone());
    save(&saved)?;
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Registers FreeHand in Ubuntu and creates two temporary named ACPX sessions"]
    fn ubuntu_smoke() {
        let t = targets().unwrap().into_iter().find(|t| t.distro == "Ubuntu")
            .unwrap_or_else(|| Target { distro: "Ubuntu".into(), ..Default::default() });
        assert!(connect(Target { distro: "ce-ade-missing-distro".into(), ..Default::default() }).is_err());
        for bad in ["C:/windows/acpx", "/mnt/c/bin/acpx", "/missing/bin/acpx", "/"] {
            assert!(connect(Target { acpx: bad.into(), ..t.clone() }).is_err());
        }
        assert!(t.cwd("missing-project-ce-ade-smoke").is_err());
        let configured = connect(t).unwrap();
        let agent = configured.id();
        if std::env::var_os("CE_ADE_FREEHAND_TEST_DIR").is_some() {
            disconnect("Ubuntu").unwrap();
            assert!(target(&agent).is_err());
            connect(configured).unwrap();
            assert_eq!(target(&agent).unwrap().distro, "Ubuntu");
        }
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().display().to_string();
        let cwd = target(&agent).unwrap().cwd(&project).unwrap();
        let names = ["a", "b"].map(|suffix| format!("ce-ade-smoke-{}-{suffix}", std::process::id()));
        std::thread::scope(|scope| {
            for name in &names {
                scope.spawn(|| {
                    let s = super::super::session_command(&project, &agent, "ensure", name, &[]).unwrap();
                    assert_eq!(s.cwd, cwd);
                    assert!(super::super::sessions(&project, &agent).unwrap().iter().any(|r| r.record_id == s.record_id));
                    let again = super::super::session_command(&project, &agent, "ensure", name, &[]).unwrap();
                    assert_eq!(s.record_id, again.record_id);
                    super::super::session_history(&project, &agent, name, 10, Some(&s.record_id)).unwrap();
                    super::super::rename_session(&project, &agent, name, &s.record_id, "Renamed").unwrap();
                    super::super::close_session(&project, &agent, name).unwrap();
                    super::super::reopen_session(&project, &agent, name, &s.record_id).unwrap();
                    assert!(super::super::sessions(&project, &agent).unwrap().iter()
                        .any(|r| r.record_id == s.record_id && r.title.as_deref() == Some("Renamed")));
                    super::super::close_session(&project, &agent, name).unwrap();
                    super::super::discard_empty_session(&project, &agent, name, &s.record_id).unwrap();
                });
            }
        });
    }

    #[test]
    fn review_and_privacy() {
        let mut event = serde_json::json!({"params":{"update":{"sessionUpdate":"tool_call",
            "rawInput":{"path":"/mnt/c/repo/src/file.rs","file_path":"/mnt/c/repo/../secret"},
            "locations":[{"path":"/mnt/c/repo2/file.rs"},{"path":"/mnt/c/repo/a b.txt"}]}}});
        prepare_event(&mut event, "/mnt/c/repo");
        let update = &event["params"]["update"];
        assert_eq!(update["rawInput"]["path"], "src/file.rs");
        assert_eq!(update["rawInput"]["file_path"], "/mnt/c/repo/../secret");
        assert_eq!(update["locations"][0]["path"], "/mnt/c/repo2/file.rs");
        assert_eq!(update["locations"][1]["path"], "a b.txt");
        let mut err = serde_json::json!({"error":{"code":401,"data":{"details":"authentication sensitive-example"}}});
        prepare_event(&mut err, "/mnt/c/repo");
        assert!(!err.to_string().contains("sensitive-example"));
        assert!(err.to_string().contains("freehand login"));
    }

    #[test]
    fn distro_and_session_are_independent() {
        let t = Target { distro: "Ubuntu".into(), ..Default::default() };
        let mut args = ["--cwd", "C:\\my repo", "freehand-wsl-ubuntu", "cancel", "-s", "chat-a"].map(String::from);
        t.adapt(&mut args, "/mnt/c/my repo").unwrap();
        assert_eq!(args, ["--cwd", "/mnt/c/my repo", "freehand", "cancel", "-s", "chat-a"]);
        assert!(t.adapt(&mut args, "/wrong").is_err());
        assert_eq!(decode(b"W\0S\0L\0"), "WSL");
    }
}
