use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::app_settings::McpPair;
use crate::files::{self, base64_encode};

const MAX_SESSIONS: usize = 32;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
pub(crate) fn usage_owners(owners: &mut crate::usage::Owners) {
    for session in lock().values() {
        if let Some(pid) = session.pid {
            owners.insert(pid, session.owner.clone());
        }
    }
}

struct Session {
    #[cfg(windows)]
    pid: Option<u32>,
    #[cfg(windows)]
    owner: String,
    app: AppHandle,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    alive: Arc<AtomicBool>,
}

fn session_lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: u64,
    pub cwd: String,
    pub shell: String,
    /// Windows build behind ConPTY. xterm.js needs it to keep ConPTY's screen in step on resize.
    pub windows_build: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalChunk {
    id: u64,
    data: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    id: u64,
    /// Exit code of the shell, when it could be read.
    code: Option<i32>,
}

fn sessions() -> &'static Mutex<HashMap<u64, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<u64, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<u64, Session>> {
    sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn normalize_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err(format!("Folder does not exist: {}", path.display()));
    }
    Ok(files::display_path(path))
}

fn pty_size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub(crate) fn default_shell() -> String {
    #[cfg(windows)]
    {
        pwsh_program()
            .map(|program| program.to_string_lossy().into_owned())
            .unwrap_or_else(|| "powershell.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

/// A shell the terminal menu can start. `id` is what the webview sends back.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOption {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub group: String,
    pub program: String,
    /// The shell opened when the user has not picked one.
    pub default_shell: bool,
}

#[derive(Clone)]
struct Profile {
    id: String,
    label: String,
    detail: String,
    group: &'static str,
    program: PathBuf,
    args: Vec<String>,
}

/// Shells that can be started on this machine. Missing programs are left out.
pub fn list_shells() -> Result<Vec<ShellOption>, String> {
    let found = profiles();
    let preferred = preferred_id(&found);
    Ok(found
        .into_iter()
        .map(|profile| ShellOption {
            default_shell: preferred.as_deref() == Some(profile.id.as_str()),
            program: files::display_path(&profile.program)
                .to_string_lossy()
                .into_owned(),
            id: profile.id,
            label: profile.label,
            detail: profile.detail,
            group: profile.group.to_string(),
        })
        .collect())
}

fn profiles() -> Vec<Profile> {
    let mut found = local_profiles();
    let insert_at = found
        .iter()
        .position(|profile| {
            matches!(
                profile.id.as_str(),
                "bash"
                    | "zsh"
                    | "fish"
                    | "sh"
                    | "dash"
                    | "ksh"
                    | "tcsh"
                    | "nu"
                    | "elvish"
                    | "xonsh"
            )
        })
        .unwrap_or(found.len());
    for (offset, profile) in wsl_profiles().into_iter().enumerate() {
        found.insert(insert_at + offset, profile);
    }
    found
}

fn preferred_id(profiles: &[Profile]) -> Option<String> {
    #[cfg(windows)]
    let wanted = if profiles.iter().any(|profile| profile.id == "pwsh") {
        "pwsh".to_string()
    } else {
        "powershell".to_string()
    };
    #[cfg(not(windows))]
    let wanted = std::env::var("SHELL")
        .ok()
        .and_then(|shell| {
            let shell = PathBuf::from(shell);
            profiles
                .iter()
                .find(|profile| same_program(&profile.program, &shell))
                .map(|profile| profile.id.clone())
        })
        .or_else(|| {
            ["zsh", "bash", "sh"]
                .into_iter()
                .find(|id| profiles.iter().any(|profile| profile.id == *id))
                .map(str::to_string)
        })
        .unwrap_or_default();
    if profiles.iter().any(|profile| profile.id == wanted) {
        Some(wanted)
    } else {
        profiles.first().map(|profile| profile.id.clone())
    }
}

fn resolve_shell(requested: &str) -> Result<(String, Vec<String>), String> {
    if requested.len() > 260
        || requested
            .chars()
            .any(|character| matches!(character, '\n' | '\r' | '\0'))
    {
        return Err("The shell must be one program.".into());
    }
    let direct =
        requested.contains(['\\', '/']) || requested.to_ascii_lowercase().ends_with(".exe");
    if !direct {
        if let Some(profile) = profiles()
            .into_iter()
            .find(|profile| profile.id == requested)
        {
            return Ok((
                files::display_path(&profile.program)
                    .to_string_lossy()
                    .into_owned(),
                profile.args,
            ));
        }
        if requested.starts_with("wsl:") {
            return Err("That shell is not installed.".into());
        }
    }
    Ok((requested.to_string(), Vec::new()))
}

fn local_profiles() -> Vec<Profile> {
    let mut found = Vec::new();
    if let Some(program) = powershell_program() {
        push_unique(
            &mut found,
            Profile {
                id: "powershell".into(),
                label: "PowerShell".into(),
                detail: "5.1".into(),
                group: "Windows",
                program,
                args: Vec::new(),
            },
        );
    }
    if let Some(program) = pwsh_program() {
        push_unique(
            &mut found,
            Profile {
                id: "pwsh".into(),
                label: if cfg!(windows) {
                    "PowerShell 7".into()
                } else {
                    "PowerShell".into()
                },
                detail: "7".into(),
                group: if cfg!(windows) { "Windows" } else { "Other" },
                program,
                args: Vec::new(),
            },
        );
    }
    if let Some(program) = cmd_program() {
        push_unique(
            &mut found,
            Profile {
                id: "cmd".into(),
                label: "Command Prompt".into(),
                detail: "cmd".into(),
                group: "Windows",
                program,
                args: Vec::new(),
            },
        );
    }
    for profile in windows_unix_profiles() {
        push_unique(&mut found, profile);
    }
    for (id, label, detail, group, name) in [
        ("bash", "Bash", "bash", "Unix", "bash"),
        ("zsh", "zsh", "zsh", "Unix", "zsh"),
        ("fish", "Fish", "fish", "Unix", "fish"),
        ("sh", "sh", "sh", "Unix", "sh"),
        ("dash", "dash", "dash", "Unix", "dash"),
        ("ksh", "ksh", "ksh", "Unix", "ksh"),
        ("tcsh", "tcsh", "tcsh", "Unix", "tcsh"),
        ("nu", "Nushell", "nu", "Other", "nu"),
        ("elvish", "Elvish", "elvish", "Other", "elvish"),
        ("xonsh", "Xonsh", "xonsh", "Other", "xonsh"),
    ] {
        if let Some(profile) = named_profile(id, label, detail, group, name) {
            push_unique(&mut found, profile);
        }
    }
    found
}

fn push_unique(profiles: &mut Vec<Profile>, profile: Profile) {
    if profiles.iter().any(|existing| existing.id == profile.id) {
        return;
    }
    if !profile.id.starts_with("wsl:")
        && profiles.iter().any(|existing| {
            !existing.id.starts_with("wsl:") && same_program(&existing.program, &profile.program)
        })
    {
        return;
    }
    profiles.push(profile);
}

fn same_program(left: &Path, right: &Path) -> bool {
    if let (Ok(left), Ok(right)) = (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        return left == right;
    }
    left == right
        || left
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
}

fn named_profile(
    id: &str,
    label: &str,
    detail: &str,
    group: &'static str,
    name: &str,
) -> Option<Profile> {
    which(name).map(|program| Profile {
        id: id.into(),
        label: label.into(),
        detail: detail.into(),
        group,
        program,
        args: Vec::new(),
    })
}

fn executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() || metadata.len() == 0 {
        return false;
    }
    !path
        .to_string_lossy()
        .to_ascii_lowercase()
        .contains("windowsapps")
}

fn which(name: &str) -> Option<PathBuf> {
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let direct = Path::new(name);
    if direct.is_absolute() {
        return executable(direct).then(|| direct.to_path_buf());
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join("scoop").join("shims"));
    }
    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("pnpm"));
        }
        let has_extension = Path::new(name).extension().is_some();
        for dir in dirs {
            if has_extension {
                let candidate = dir.join(name);
                if executable(&candidate) {
                    return Some(candidate);
                }
                continue;
            }
            for extension in ["exe", "cmd", "bat", "com"] {
                let candidate = dir.join(format!("{name}.{extension}"));
                if executable(&candidate) {
                    return Some(candidate);
                }
            }
        }
        return None;
    }
    #[cfg(not(windows))]
    {
        dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
        ]);
        for dir in &dirs {
            let candidate = dir.join(name);
            if executable(&candidate) {
                return Some(candidate);
            }
        }
        None
    }
}

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).map(PathBuf::from)
}

fn first_file(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|path| executable(path))
}

fn powershell_program() -> Option<PathBuf> {
    which("powershell").or_else(|| {
        env_dir("SystemRoot").and_then(|root| {
            let path = root
                .join("System32")
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe");
            executable(&path).then_some(path)
        })
    })
}

fn cmd_program() -> Option<PathBuf> {
    which("cmd").or_else(|| {
        env_dir("SystemRoot").and_then(|root| {
            let path = root.join("System32").join("cmd.exe");
            executable(&path).then_some(path)
        })
    })
}

fn pwsh_program() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(found) = which("pwsh") {
        candidates.push(found);
    }
    for key in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = env_dir(key) {
            candidates.push(root.join("PowerShell").join("7").join(if cfg!(windows) {
                "pwsh.exe"
            } else {
                "pwsh"
            }));
        }
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        candidates.push(
            local
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("pwsh.exe"),
        );
    }
    first_file(candidates)
}

#[cfg(windows)]
fn windows_unix_profiles() -> Vec<Profile> {
    let mut found = Vec::new();
    let mut git_bash = Vec::new();
    for key in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = env_dir(key) {
            git_bash.push(root.join("Git").join("bin").join("bash.exe"));
        }
    }
    if let Some(local) = env_dir("LOCALAPPDATA") {
        git_bash.push(
            local
                .join("Programs")
                .join("Git")
                .join("bin")
                .join("bash.exe"),
        );
    }
    if let Some(git) = which("git") {
        if let Some(parent) = git.parent() {
            git_bash.push(parent.join("..").join("bin").join("bash.exe"));
            git_bash.push(parent.join("bash.exe"));
        }
    }
    if let Some(program) = first_file(git_bash) {
        found.push(Profile {
            id: "git-bash".into(),
            label: "Git Bash".into(),
            detail: "bash".into(),
            group: "Unix",
            program,
            args: Vec::new(),
        });
    }
    for (id, label, paths) in [
        (
            "msys2",
            "MSYS2",
            [r"C:\msys64\usr\bin\bash.exe", r"C:\msys32\usr\bin\bash.exe"],
        ),
        (
            "cygwin",
            "Cygwin",
            [r"C:\cygwin64\bin\bash.exe", r"C:\cygwin\bin\bash.exe"],
        ),
    ] {
        if let Some(program) = first_file(paths.into_iter().map(PathBuf::from)) {
            found.push(Profile {
                id: id.into(),
                label: label.into(),
                detail: "bash".into(),
                group: "Unix",
                program,
                args: Vec::new(),
            });
        }
    }
    found
}

#[cfg(not(windows))]
fn windows_unix_profiles() -> Vec<Profile> {
    Vec::new()
}

#[cfg(any(windows, test))]
fn parse_wsl_list(text: &str) -> Vec<(String, bool)> {
    let mut found = Vec::new();
    for raw in text.lines() {
        let line = raw
            .trim()
            .trim_matches('\u{feff}')
            .trim_matches('\0')
            .trim();
        let Some((name, default)) = parse_distro_line(line) else {
            continue;
        };
        if found
            .iter()
            .any(|(existing, _): &(String, bool)| existing.eq_ignore_ascii_case(&name))
        {
            continue;
        }
        found.push((name, default));
    }
    found.sort_by(|left, right| {
        right.1.cmp(&left.1).then_with(|| {
            left.0
                .to_ascii_lowercase()
                .cmp(&right.0.to_ascii_lowercase())
        })
    });
    found
}

#[cfg(any(windows, test))]
fn parse_distro_line(line: &str) -> Option<(String, bool)> {
    let default = line.starts_with('*');
    let line = line.trim_start_matches('*').trim();
    if line.is_empty() || line.to_ascii_lowercase().starts_with("name") {
        return None;
    }
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() < 3 {
        return None;
    }
    let version = parts.last()?;
    let state = parts[parts.len() - 2];
    if !version.chars().all(|character| character.is_ascii_digit()) {
        return None;
    }
    if !matches!(
        state.to_ascii_lowercase().as_str(),
        "running" | "stopped" | "installing" | "converting"
    ) {
        return None;
    }
    let name = parts[..parts.len() - 2].join(" ");
    valid_distro(&name).then_some((name, default))
}

#[cfg(any(windows, test))]
fn valid_distro(name: &str) -> bool {
    if name.is_empty() || name.len() > 80 || name.starts_with('-') {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    if lower.contains("docker-desktop") {
        return false;
    }
    name.chars()
        .all(|character| character.is_ascii_graphic() || character == ' ')
}

#[cfg(windows)]
fn wsl_profiles() -> Vec<Profile> {
    static CACHE: OnceLock<Mutex<Option<(std::time::Instant, Vec<Profile>)>>> = OnceLock::new();
    let slot = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, profiles)) = guard.as_ref() {
        if at.elapsed() < std::time::Duration::from_secs(30) {
            return profiles.clone();
        }
    }
    let profiles = load_wsl_profiles();
    *guard = Some((std::time::Instant::now(), profiles.clone()));
    profiles
}

#[cfg(not(windows))]
fn wsl_profiles() -> Vec<Profile> {
    Vec::new()
}

#[cfg(windows)]
fn load_wsl_profiles() -> Vec<Profile> {
    let Some(program) = which("wsl").or_else(|| {
        env_dir("SystemRoot").and_then(|root| {
            let path = root.join("System32").join("wsl.exe");
            executable(&path).then_some(path)
        })
    }) else {
        return Vec::new();
    };
    let Some(text) = read_wsl_list(&program) else {
        return Vec::new();
    };
    parse_wsl_list(&text)
        .into_iter()
        .map(|(name, _default)| Profile {
            id: format!("wsl:{name}"),
            label: name.clone(),
            detail: "WSL".into(),
            group: "Unix",
            program: program.clone(),
            args: vec!["-d".into(), name],
        })
        .collect()
}

#[cfg(windows)]
fn read_wsl_list(program: &Path) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let mut child = Command::new(program)
        .args(["--list", "--verbose"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout.read_to_end(&mut buffer);
        let _ = sender.send(buffer);
    });
    match receiver.recv_timeout(std::time::Duration::from_millis(800)) {
        Ok(bytes) => {
            let _ = child.wait();
            Some(decode_output(&bytes))
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            None
        }
    }
}

#[cfg(any(windows, test))]
fn decode_output(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes);
    let wide = bytes.len() >= 4
        && bytes
            .chunks(2)
            .any(|chunk| chunk.len() == 2 && chunk[1] == 0);
    if wide {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    static BUILD: OnceLock<Option<u32>> = OnceLock::new();
    *BUILD.get_or_init(|| {
        use winreg::RegKey;
        use winreg::enums::HKEY_LOCAL_MACHINE;

        let key = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .ok()?;
        let build: String = key.get_value("CurrentBuildNumber").ok()?;
        build.trim().parse().ok()
    })
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

/// Lines of a task command, so the terminal shows what it is running. The shell does not echo `-Command`.
fn command_lines(run: &str) -> impl Iterator<Item = &str> {
    run.lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
}

/// PowerShell treats the typographic single quotes as quotes too, so each one is doubled.
fn powershell_quote(text: &str) -> String {
    let mut quoted = String::with_capacity(text.len() + 2);
    quoted.push('\'');
    for character in text.chars() {
        if matches!(
            character,
            '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}'
        ) {
            quoted.push(character);
        }
        quoted.push(character);
    }
    quoted.push('\'');
    quoted
}

fn posix_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

pub(crate) fn shell_command(
    cwd: &Path,
    shell: &str,
    prefix: &[String],
    run: Option<&str>,
) -> Result<CommandBuilder, String> {
    if let Some(script) = run {
        if script.is_empty()
            || script.len() > 16 * 1024
            || script.chars().any(|character| character == '\0')
        {
            return Err("That command cannot run in a terminal.".into());
        }
    }
    let mut command = CommandBuilder::new(shell);
    for arg in prefix {
        command.arg(arg);
    }
    let name = Path::new(shell)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name == "wsl" && run.is_none() {
        command.arg("--cd");
        command.arg(cwd.as_os_str());
    } else if name == "powershell" || name == "pwsh" {
        command.arg("-NoLogo");
        if run.is_some() {
            command.arg("-NoProfile");
            command.arg("-ExecutionPolicy");
            command.arg("Bypass");
        } else {
            command.arg("-NoExit");
        }
        command.arg("-Command");
        let mut script = "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()".to_string();
        if let Some(run) = run {
            for line in command_lines(run) {
                script.push_str("\r\nWrite-Host ");
                script.push_str(&powershell_quote(&format!("> {line}")));
                script.push_str(" -ForegroundColor DarkGray");
            }
            script.push_str("\r\n");
            script.push_str(run);
        }
        command.arg(script);
    } else if run.is_none() && login_bash(shell) {
        command.arg("--login");
        command.arg("-i");
    } else if let Some(run) = run {
        let mut script = r"printf '\033[90m> %s\033[0m\n'".to_string();
        for line in command_lines(run) {
            script.push(' ');
            script.push_str(&posix_quote(line));
        }
        script.push('\n');
        script.push_str(run);
        command.arg("-lc");
        command.arg(script);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.cwd(cwd);
    Ok(command)
}

/// Git Bash, MSYS2, and Cygwin need a login shell so their profile puts the Unix tools on PATH.
fn login_bash(shell: &str) -> bool {
    let name = Path::new(shell)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name != "bash" {
        return false;
    }
    let lower = shell.replace('/', "\\").to_ascii_lowercase();
    lower.contains("\\git\\") || lower.contains("\\msys") || lower.contains("\\cygwin")
}

fn shutdown(session: &Session) -> bool {
    session.alive.store(false, Ordering::SeqCst);
    let mut child = session_lock(&session.child);
    if matches!(child.try_wait(), Ok(None)) {
        if let Some(pid) = child.process_id() {
            // Unix PTYs own a process group. Give it a chance to clean up before SIGKILL.
            // On Windows keep the shell alive until taskkill has enumerated descendants.
            #[cfg(not(windows))]
            {
                let _ = std::process::Command::new("kill")
                    .args(["-TERM", "--", &format!("-{pid}")]).status();
                thread::sleep(std::time::Duration::from_millis(250));
            }
            kill_tree(pid);
        }
        let _ = child.kill();
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !matches!(child.try_wait(), Ok(Some(_))) {
        if std::time::Instant::now() >= deadline { return false; }
        thread::sleep(std::time::Duration::from_millis(25));
    }
    true
}

pub(crate) fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .status();
    }
}

fn report_exit(
    app: &AppHandle,
    id: u64,
    code: Option<i32>,
    task: &Option<(TaskOwner, u64)>,
    reported: &AtomicBool,
) {
    if reported.swap(true, Ordering::SeqCst) {
        return;
    }
    // Only the thread that removed this session may announce its exit.
    // During a forced shutdown the reader can observe EOF before taskkill returns.
    let Some(session) = lock().remove(&id) else { return };
    if code.is_none() && !shutdown(&session) {
        lock().insert(id, session);
        return;
    }
    if let Some((owner, generation)) = task {
        crate::tasks::terminal_finished(app, &owner.project, &owner.name, *generation, code);
    }
    let _ = app.emit("terminal-exit", TerminalExit { id, code });
}

fn drain_task_lines(pending: &mut Vec<u8>, mut on_line: impl FnMut(&str)) {
    let mut start = 0;
    while let Some(offset) = pending[start..].iter().position(|byte| *byte == b'\n') {
        let end = start + offset;
        let text = String::from_utf8_lossy(&pending[start..end]);
        on_line(text.trim_end());
        start = end + 1;
    }
    if start > 0 {
        pending.drain(..start);
    }
    if pending.len() > 16384 {
        let text = String::from_utf8_lossy(pending);
        on_line(&text);
        pending.clear();
    }
}

fn spawn_reader(
    app: AppHandle,
    id: u64,
    alive: Arc<AtomicBool>,
    mut reader: Box<dyn Read + Send>,
    task: Option<(TaskOwner, u64)>,
    reported: Arc<AtomicBool>,
) {
    const EMIT_COALESCE_INTERVAL: std::time::Duration = std::time::Duration::from_millis(16);
    const EMIT_BATCH_LIMIT: usize = 32 * 1024;

    thread::Builder::new()
        .name(format!("terminal-{id}"))
        .spawn(move || {
            let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(64);
            let emit_app = app.clone();
            let emit_handle = thread::Builder::new()
                .name(format!("terminal-emit-{id}"))
                .spawn(move || {
                    let mut last_emit: Option<std::time::Instant> = None;
                    while let Ok(first) = rx.recv() {
                        let mut batch = first;
                        let immediate = last_emit
                            .is_none_or(|at| at.elapsed() >= EMIT_COALESCE_INTERVAL)
                            && batch.len() < EMIT_BATCH_LIMIT;
                        if immediate {
                            match rx.try_recv() {
                                Ok(next) => batch.extend_from_slice(&next),
                                Err(std::sync::mpsc::TryRecvError::Empty) => {
                                    let _ = emit_app.emit(
                                        "terminal-data",
                                        TerminalChunk {
                                            id,
                                            data: base64_encode(&batch),
                                        },
                                    );
                                    last_emit = Some(std::time::Instant::now());
                                    continue;
                                }
                                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                                    let _ = emit_app.emit(
                                        "terminal-data",
                                        TerminalChunk {
                                            id,
                                            data: base64_encode(&batch),
                                        },
                                    );
                                    break;
                                }
                            }
                        }
                        let deadline = last_emit
                            .map(|at| at + EMIT_COALESCE_INTERVAL)
                            .unwrap_or_else(|| std::time::Instant::now() + EMIT_COALESCE_INTERVAL);
                        while batch.len() < EMIT_BATCH_LIMIT {
                            let now = std::time::Instant::now();
                            if now >= deadline {
                                break;
                            }
                            match rx.recv_timeout(deadline - now) {
                                Ok(next) => batch.extend_from_slice(&next),
                                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                                | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                            }
                        }
                        let _ = emit_app.emit(
                            "terminal-data",
                            TerminalChunk {
                                id,
                                data: base64_encode(&batch),
                            },
                        );
                        last_emit = Some(std::time::Instant::now());
                    }
                })
                .ok();

            let mut buffer = [0u8; 8192];
            let mut pending = Vec::new();
            loop {
                if !alive.load(Ordering::SeqCst) {
                    break;
                }
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(size) => {
                        if !alive.load(Ordering::SeqCst) {
                            break;
                        }
                        if let Some((owner, generation)) = &task {
                            pending.extend_from_slice(&buffer[..size]);
                            drain_task_lines(&mut pending, |line| {
                                crate::tasks::terminal_line(
                                    &owner.project,
                                    &owner.name,
                                    *generation,
                                    line,
                                );
                            });
                        }
                        if tx.send(buffer[..size].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
            drop(tx);
            if let Some(handle) = emit_handle {
                let _ = handle.join();
            }
            let was_alive = alive.swap(false, Ordering::SeqCst);
            let code = if was_alive { exit_code(id) } else { None };
            if let Some((owner, generation)) = &task {
                if !pending.is_empty() {
                    crate::tasks::terminal_line(
                        &owner.project,
                        &owner.name,
                        *generation,
                        &String::from_utf8_lossy(&pending),
                    );
                }
            }
            if was_alive || task.is_some() {
                report_exit(&app, id, code, &task, &reported);
            }
        })
        .ok();
}

fn spawn_exit_watcher(
    app: AppHandle,
    id: u64,
    alive: Arc<AtomicBool>,
    task: Option<(TaskOwner, u64)>,
    reported: Arc<AtomicBool>,
) {
    thread::Builder::new()
        .name(format!("terminal-exit-{id}"))
        .spawn(move || {
            while alive.load(Ordering::SeqCst) && !reported.load(Ordering::SeqCst) {
                let Some(child) = lock().get(&id).map(|session| Arc::clone(&session.child)) else {
                    return;
                };
                let result = session_lock(&child).try_wait();
                match result {
                    Ok(Some(status)) => {
                        thread::sleep(std::time::Duration::from_millis(250));
                        if alive.load(Ordering::SeqCst) {
                            report_exit(&app, id, Some(status.exit_code() as i32), &task, &reported);
                        }
                        return;
                    }
                    Err(_) => return,
                    Ok(None) => thread::sleep(std::time::Duration::from_millis(50)),
                }
            }
        })
        .ok();
}

/// The output can end a moment before the process does, so this polls briefly without holding the lock.
fn exit_code(id: u64) -> Option<i32> {
    let child = {
        let sessions = lock();
        Arc::clone(&sessions.get(&id)?.child)
    };
    for _ in 0..40 {
        match session_lock(&child).try_wait() {
            Ok(Some(status)) => return Some(status.exit_code() as i32),
            Ok(None) => {}
            Err(_) => return None,
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    None
}

/// Opens a shell in `cwd`. `shell` is a program on PATH or a full path; empty uses the platform shell.
#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOwner {
    pub project: String,
    pub name: String,
    pub run_id: u64,
}

pub fn open_session(
    app: AppHandle,
    cwd: &Path,
    rows: u16,
    cols: u16,
    shell: Option<&str>,
    run: Option<&str>,
    env: &[McpPair],
    task: Option<TaskOwner>,
) -> Result<TerminalInfo, String> {
    // Claim the run before validation so all startup failures reach the same
    // task and a delayed fallback cannot start another copy.
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let alive = Arc::new(AtomicBool::new(true));
    let task = if let Some(owner) = task {
        let generation = owner.run_id;
        crate::tasks::attach_terminal(&owner.project, &owner.name, id, generation)?;
        Some((owner, generation))
    } else { None };
    let opened = (|| {
        let cwd = normalize_directory(cwd)?;
        if lock().len() >= MAX_SESSIONS {
            return Err("Too many terminals are open. Close one first.".into());
        }
        let requested = shell.map(str::trim).filter(|value| !value.is_empty());
        let (shell, prefix) = match requested {
            Some(value) => resolve_shell(value)?,
            None => (default_shell(), Vec::new()),
        };
        let mut command = shell_command(&cwd, &shell, &prefix, run)?;
        for pair in env {
            let name = pair.name.trim();
            if name.is_empty() || name.contains(['=', '\0']) || pair.value.contains('\0') {
                return Err(format!("The environment variable \"{name}\" is not valid."));
            }
            command.env(name, &pair.value);
        }
        let pair = native_pty_system().openpty(pty_size(rows, cols))
            .map_err(|error| format!("Could not open a terminal: {error}"))?;
        let reader = pair.master.try_clone_reader()
            .map_err(|error| format!("Could not open a terminal: {error}"))?;
        let writer = pair.master.take_writer()
            .map_err(|error| format!("Could not open a terminal: {error}"))?;
        let child = pair.slave.spawn_command(command)
            .map_err(|error| format!("Could not start {shell}: {error}"))?;
        Ok::<_, String>((cwd, shell, pair, reader, writer, child))
    })();
    let (cwd, shell, pair, reader, writer, child) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            if let Some((owner, generation)) = &task {
                crate::tasks::terminal_failed(&app, &owner.project, &owner.name, *generation, error.clone());
            }
            return Err(error);
        }
    };
    let info = TerminalInfo {
        id,
        cwd: cwd.display().to_string(),
        shell: shell.clone(),
        windows_build: windows_build(),
    };
    lock().insert(
        id,
        Session {
            #[cfg(windows)]
            pid: child.process_id(),
            #[cfg(windows)]
            owner: match &task {
                Some((task, _)) => format!("Task {} #{} · Terminal {id} · {}", task.name, task.run_id, task.project),
                None => format!("Terminal {id} · {}", info.cwd),
            },
            app: app.clone(),
            writer: Arc::new(Mutex::new(writer)),
            master: Arc::new(Mutex::new(pair.master)),
            child: Arc::new(Mutex::new(child)),
            alive: alive.clone(),
        },
    );
    if let Some((owner, generation)) = &task {
        if !crate::tasks::terminal_started(&owner.project, &owner.name, *generation, id) {
            close_session(id);
        }
    }
    let reported = Arc::new(AtomicBool::new(false));
    if run.is_some() {
        spawn_exit_watcher(app.clone(), id, alive.clone(), task.clone(), reported.clone());
    }
    spawn_reader(app, id, alive, reader, task, reported);
    Ok(info)
}

pub fn write_session(id: u64, data: &str) -> Result<(), String> {
    let writer = {
        let sessions = lock();
        let session = sessions.get(&id).ok_or("That terminal is closed.")?;
        Arc::clone(&session.writer)
    };
    let mut sink = session_lock(&writer);
    sink.write_all(data.as_bytes())
        .and_then(|()| sink.flush())
        .map_err(|error| format!("Could not write to the terminal: {error}"))
}

pub fn resize_session(id: u64, rows: u16, cols: u16) -> Result<(), String> {
    let master = {
        let sessions = lock();
        let session = sessions.get(&id).ok_or("That terminal is closed.")?;
        Arc::clone(&session.master)
    };
    let pty = session_lock(&master);
    pty.resize(pty_size(rows, cols))
        .map_err(|error| format!("Could not resize the terminal: {error}"))
}

pub fn close_session(id: u64) {
    let session = lock().remove(&id);
    if let Some(session) = session {
        let app = session.app.clone();
        if shutdown(&session) {
            crate::tasks::terminal_closed(id);
            let _ = app.emit("terminal-exit", TerminalExit { id, code: None });
        } else {
            lock().insert(id, session);
        }
    }
}

pub fn close_all() {
    let drained: Vec<Session> = lock().drain().map(|(_, session)| session).collect();
    for session in drained {
        shutdown(&session);
    }
}

#[cfg(test)]
mod tests {
    use super::{drain_task_lines, local_profiles, parse_wsl_list, pty_size, shell_command};
    use std::path::Path;

    fn argv(command: portable_pty::CommandBuilder) -> Vec<String> {
        command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn pty_size_rejects_zero() {
        let size = pty_size(0, 0);
        assert_eq!(size.rows, 1);
        assert_eq!(size.cols, 1);
    }

    #[test]
    fn powershell_gets_utf8_output() {
        let command = shell_command(Path::new("."), "powershell.exe", &[], None).unwrap();
        assert!(argv(command).iter().any(|arg| arg == "-NoExit"));
        let plain = shell_command(Path::new("."), "bash", &[], None).unwrap();
        assert_eq!(plain.get_argv().len(), 1);
    }

    #[test]
    fn a_task_command_runs_in_the_shell_and_can_exit() {
        let command =
            shell_command(Path::new("."), "powershell.exe", &[], Some("pnpm dev")).unwrap();
        let args = argv(command);
        assert!(!args.iter().any(|arg| arg == "-NoExit"));
        assert!(args.iter().any(|arg| arg.contains("pnpm dev")));
        assert!(shell_command(Path::new("."), "powershell.exe", &[], Some("")).is_err());
    }

    #[test]
    fn a_task_command_is_echoed_before_it_runs() {
        let command = shell_command(
            Path::new("."),
            "powershell.exe",
            &[],
            Some("cd src-tauri\ncargo audit --file 'Cargo.lock'\n"),
        )
        .unwrap();
        let script = command
            .get_argv()
            .last()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let echo_cd = script.find("Write-Host '> cd src-tauri'").unwrap();
        let echo_audit = script
            .find("Write-Host '> cargo audit --file ''Cargo.lock'''")
            .unwrap();
        let run = script.rfind("cd src-tauri\ncargo audit").unwrap();
        assert!(echo_cd < echo_audit && echo_audit < run);

        let posix = shell_command(Path::new("."), "bash", &[], Some("echo 'hi'")).unwrap();
        let script = posix
            .get_argv()
            .last()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(script.starts_with(r"printf '\033[90m> %s\033[0m\n' 'echo '\''hi'\'''"));
        assert!(script.ends_with("\necho 'hi'"));
    }

    #[test]
    fn git_bash_starts_as_a_login_shell() {
        let command = shell_command(
            Path::new("."),
            r"C:\Program Files\Git\bin\bash.exe",
            &[],
            None,
        )
        .unwrap();
        assert_eq!(
            argv(command),
            vec![
                r"C:\Program Files\Git\bin\bash.exe".to_string(),
                "--login".to_string(),
                "-i".to_string(),
            ]
        );
    }

    #[test]
    fn wsl_opens_the_distro_in_the_working_directory() {
        let command = shell_command(
            Path::new(r"C:\repo"),
            "wsl.exe",
            &["-d".into(), "Ubuntu".into()],
            None,
        )
        .unwrap();
        assert_eq!(
            argv(command),
            vec![
                "wsl.exe".to_string(),
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                Path::new(r"C:\repo")
                    .as_os_str()
                    .to_string_lossy()
                    .into_owned(),
            ]
        );
    }

    #[test]
    fn wsl_list_reads_distros() {
        let text = "  NAME            STATE           VERSION\n* Ubuntu          Running         2\n  Ubuntu 22.04    Stopped         2\n  docker-desktop  Running         2\n";
        assert_eq!(
            parse_wsl_list(text),
            vec![("Ubuntu".into(), true), ("Ubuntu 22.04".into(), false)]
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_offers_powershell_and_command_prompt() {
        let shells = local_profiles();
        assert!(shells.iter().any(|shell| shell.id == "powershell"));
        assert!(shells.iter().any(|shell| shell.id == "cmd"));
    }

    #[test]
    fn drain_task_lines_splits_chunks_and_preserves_trailing_partial() {
        let mut pending = b"first line\r\nsecond line\npartial".to_vec();
        let mut seen = Vec::new();
        drain_task_lines(&mut pending, |line| seen.push(line.to_string()));
        assert_eq!(seen, vec!["first line", "second line"]);
        assert_eq!(pending, b"partial");

        pending.extend_from_slice(b" tail\n");
        drain_task_lines(&mut pending, |line| seen.push(line.to_string()));
        assert_eq!(seen, vec!["first line", "second line", "partial tail"]);
        assert!(pending.is_empty());
    }
}
