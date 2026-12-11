use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const AUTH_TIMEOUT: Duration = Duration::from_secs(10);
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const DETAIL_LIMIT: usize = 200;

/// Built-in acpx agents and the CLI a person installs for each one.
const SPECS: &[Spec] = &[
    Spec {
        agent: "codex",
        programs: &["codex"],
        npm: Some("@openai/codex"),
        cursor: false,
        login: Some("codex login"),
    },
    Spec {
        agent: "claude",
        programs: &["claude"],
        npm: Some("@anthropic-ai/claude-code"),
        cursor: false,
        login: Some("claude auth login"),
    },
    Spec {
        agent: "gemini",
        programs: &["gemini"],
        npm: Some("@google/gemini-cli"),
        cursor: false,
        login: Some("gemini"),
    },
    Spec {
        agent: "copilot",
        programs: &["copilot"],
        npm: Some("@github/copilot"),
        cursor: false,
        login: Some("copilot, then /login"),
    },
    Spec {
        agent: "cursor",
        programs: &["cursor-agent", "agent"],
        npm: None,
        cursor: true,
        login: Some("cursor-agent login"),
    },
    Spec {
        agent: "opencode",
        programs: &["opencode"],
        npm: Some("@opencode/cli"),
        cursor: false,
        login: Some("opencode auth login"),
    },
    Spec {
        agent: "pi",
        programs: &["pi"],
        npm: Some("@mariozechner/pi-coding-agent"),
        cursor: false,
        login: None,
    },
    Spec {
        agent: "openclaw",
        programs: &["openclaw"],
        npm: Some("openclaw"),
        cursor: false,
        login: None,
    },
    Spec {
        agent: "antigravity",
        programs: &["agy"],
        npm: None,
        cursor: false,
        login: Some("agy acp --login"),
    },
];

/// Install folders that are not always on PATH.
fn install_locations(agent: &str) -> Vec<PathBuf> {
    match agent {
        "antigravity" if cfg!(windows) => std::env::var_os("LOCALAPPDATA")
            .map(|base| vec![PathBuf::from(base).join("agy").join("bin").join("agy.exe")])
            .unwrap_or_default(),
        "opencode" => opencode_candidate_paths(
            std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .as_deref(),
            std::env::var_os("APPDATA").map(PathBuf::from).as_deref(),
            home_dir().as_deref(),
        ),
        _ => Vec::new(),
    }
}

/// Global shims for the OpenCode CLI. pnpm and npm put these next to their other globals,
/// and that directory is often missing from a desktop app's PATH.
fn opencode_candidate_paths(
    local_app_data: Option<&Path>,
    app_data: Option<&Path>,
    home: Option<&Path>,
) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(local) = local_app_data {
        let pnpm = local.join("pnpm");
        paths.push(pnpm.join("opencode.cmd"));
        paths.push(pnpm.join("opencode.exe"));
    }
    if let Some(app_data) = app_data {
        let npm = app_data.join("npm");
        paths.push(npm.join("opencode.cmd"));
        paths.push(npm.join("opencode.exe"));
    }
    if let Some(home) = home {
        paths.push(
            home.join(".local")
                .join("share")
                .join("pnpm")
                .join("opencode"),
        );
        paths.push(home.join("Library").join("pnpm").join("opencode"));
        paths.push(home.join(".local").join("bin").join("opencode"));
    }
    paths
}

/// `program` on PATH. Unlike `resolve_program`, this is None on every platform when the file is missing.
fn on_path(program: &str) -> Option<PathBuf> {
    if cfg!(windows) {
        return crate::editor::resolve_program(program)
            .ok()
            .filter(|path| path.is_file());
    }
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .map(|dir| dir.join(program))
        .find(|path| path.is_file())
}

/// The `agy` CLI, from PATH or its default install folder.
pub(crate) fn antigravity_program() -> Option<PathBuf> {
    on_path("agy").or_else(|| {
        install_locations("antigravity")
            .into_iter()
            .find(|path| path.is_file())
    })
}

/// True when Google's separate Antigravity ACP runtime, which acpx launches by default, is on PATH.
pub(crate) fn antigravity_runtime_on_path() -> bool {
    on_path(if cfg!(windows) {
        "agy_acp_server.exe"
    } else {
        "agy_acp_server.par"
    })
    .is_some()
}

/// The installed OpenCode CLI. acpx's built-in command is `npx opencode-ai`, a different
/// package that does not load the providers this CLI is signed in to.
pub(crate) fn opencode_program() -> Option<PathBuf> {
    on_path("opencode").or_else(|| {
        install_locations("opencode")
            .into_iter()
            .find(|path| path.is_file())
    })
}

struct Spec {
    agent: &'static str,
    programs: &'static [&'static str],
    npm: Option<&'static str>,
    cursor: bool,
    /// What a person runs in a terminal to sign in.
    login: Option<&'static str>,
}

struct Found {
    agent: String,
    installed: String,
    npm: Option<&'static str>,
    cursor: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliStatus {
    pub agent: String,
    pub installed: String,
    /// Set when the published release is newer than `installed`.
    pub latest: Option<String>,
}

struct Cache {
    at: Instant,
    statuses: Vec<AgentCliStatus>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

pub async fn agent_cli_versions(refresh: bool) -> Result<Vec<AgentCliStatus>, String> {
    if !refresh {
        if let Some(statuses) = fresh_cache() {
            return Ok(statuses);
        }
    }
    let found = tauri::async_runtime::spawn_blocking(probe_all)
        .await
        .map_err(|error| error.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|error| error.to_string())?;
    let jobs = found.into_iter().map(|item| {
        let client = client.clone();
        async move {
            let published = if item.cursor {
                cursor_latest(&client).await
            } else if let Some(package) = item.npm {
                npm_latest(&client, package).await
            } else {
                None
            };
            let latest = published.filter(|version| version_is_newer(version, &item.installed));
            AgentCliStatus {
                agent: item.agent,
                installed: item.installed,
                latest,
            }
        }
    });
    let statuses = futures::future::join_all(jobs).await;
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some(Cache {
            at: Instant::now(),
            statuses: statuses.clone(),
        });
    }
    Ok(statuses)
}

fn fresh_cache() -> Option<Vec<AgentCliStatus>> {
    let cache = CACHE.lock().ok()?;
    let cache = cache.as_ref()?;
    if cache.at.elapsed() < CACHE_TTL {
        Some(cache.statuses.clone())
    } else {
        None
    }
}

fn probe_all() -> Vec<Found> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = SPECS
            .iter()
            .map(|spec| scope.spawn(|| probe(spec)))
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok().flatten())
            .collect()
    })
}

fn probe(spec: &Spec) -> Option<Found> {
    let (_, installed) = locate(spec)?;
    Some(Found {
        agent: spec.agent.to_string(),
        installed,
        npm: spec.npm,
        cursor: spec.cursor,
    })
}

/// The first program for `spec` on PATH that prints a version, with that version.
fn locate(spec: &Spec) -> Option<(PathBuf, String)> {
    for program in spec.programs {
        let Ok(path) = crate::editor::resolve_program(program) else {
            continue;
        };
        let Some(installed) = read_version(&path) else {
            continue;
        };
        if spec.cursor && *program == "agent" && !installed.starts_with("20") {
            continue;
        }
        return Some((path, installed));
    }
    install_locations(spec.agent)
        .into_iter()
        .filter(|path| path.is_file())
        .find_map(|path| read_version(&path).map(|installed| (path, installed)))
}

fn read_version(program: &Path) -> Option<String> {
    let output = run_cli(program, &["--version"], PROBE_TIMEOUT)?;
    version_text(&output.stdout).or_else(|| version_text(&output.stderr))
}

struct CliOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl CliOutput {
    fn text(&self) -> String {
        format!("{}\n{}", self.stdout, self.stderr)
    }
}

/// Runs `program` with fixed `args` and no stdin. Returns None when it cannot start or overruns `timeout`.
fn run_cli(program: &Path, args: &[&str], timeout: Duration) -> Option<CliOutput> {
    let mut command = cli_command(program, args);
    command
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("CI", "1")
        .env("NO_COLOR", "1");
    hide_window(&mut command);
    let mut child = command.spawn().ok()?;
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(40))
            }
            _ => {
                stop_tree(&mut child);
                return None;
            }
        }
    };
    let mut stdout = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_string(&mut stdout);
    }
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_string(&mut stderr);
    }
    Some(CliOutput {
        code: status.code(),
        stdout,
        stderr,
    })
}

/// `args` must be fixed words: they are joined into a cmd.exe line for `.cmd` shims.
fn cli_command(program: &Path, args: &[&str]) -> Command {
    let script = program
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if script {
        let mut command = Command::new("cmd.exe");
        command.arg("/d").arg("/s").arg("/c").arg(format!(
            "\"{}\" {}",
            program.display(),
            args.join(" ")
        ));
        command
    } else {
        let mut command = Command::new(program);
        command.args(args);
        command
    }
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = command;
}

fn stop_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_window(&mut command);
        let _ = command.status();
    }
    let _ = child.kill();
}

async fn npm_latest(client: &reqwest::Client, package: &str) -> Option<String> {
    let name = package.replace('/', "%2F").replace('@', "%40");
    let url = format!("https://registry.npmjs.org/{name}/latest");
    let value: serde_json::Value = client
        .get(url)
        .header("user-agent", "ce-ade")
        .header("accept", "application/json")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    version_text(value.get("version")?.as_str()?)
}

async fn cursor_latest(client: &reqwest::Client) -> Option<String> {
    let text = client
        .get("https://cursor.com/install")
        .header("user-agent", "ce-ade")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;
    cursor_version_from_install(&text)
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AuthState {
    SignedIn,
    SignedOut,
    /// The CLI is not on PATH.
    Missing,
    /// ce-ade has no reliable way to tell for this agent.
    Unknown,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliAuth {
    pub agent: String,
    pub state: AuthState,
    pub installed: Option<String>,
    pub detail: String,
    pub login_command: Option<String>,
}

/// Asks the agent's own CLI, or the credential files it keeps, whether it is signed in. Never reads a secret's value.
pub async fn agent_cli_auth(agent: String) -> Result<AgentCliAuth, String> {
    tauri::async_runtime::spawn_blocking(move || check_auth(&agent))
        .await
        .map_err(|error| error.to_string())
}

fn check_auth(agent: &str) -> AgentCliAuth {
    let name = agent.trim().to_ascii_lowercase();
    let Some(spec) = SPECS.iter().find(|spec| spec.agent == name) else {
        return AgentCliAuth {
            agent: name,
            state: AuthState::Unknown,
            installed: None,
            detail: "ce-ade can only check sign-in for built-in agents. Send a test prompt from the ACPX test panel to check this one.".into(),
            login_command: None,
        };
    };
    let login_command = spec.login.map(str::to_string);
    let Some((path, installed)) = locate(spec) else {
        let install = match (spec.npm, spec.cursor) {
            (Some(package), _) => format!(" Install it with npm install -g {package}."),
            (None, true) => " Install it from cursor.com/cli.".to_string(),
            _ => String::new(),
        };
        return AgentCliAuth {
            agent: name,
            state: AuthState::Missing,
            installed: None,
            detail: format!("{} is not on PATH.{install}", spec.programs[0]),
            login_command,
        };
    };
    let (state, detail) = match spec.agent {
        "codex" => codex_auth(&path),
        "claude" => claude_auth(&path),
        "cursor" => cursor_auth(&path),
        "gemini" => gemini_auth(),
        "copilot" => copilot_auth(),
        "opencode" => opencode_auth(),
        "antigravity" => antigravity_auth(&path),
        _ => (
            AuthState::Unknown,
            format!(
                "{} has no sign-in check ce-ade can run. Send a test prompt from the ACPX test panel.",
                spec.agent
            ),
        ),
    };
    AgentCliAuth {
        agent: name,
        state,
        installed: Some(installed),
        detail: tidy_detail(&detail),
        login_command,
    }
}

fn codex_auth(path: &Path) -> (AuthState, String) {
    let Some(output) = run_cli(path, &["login", "status"], AUTH_TIMEOUT) else {
        return (
            AuthState::Unknown,
            "codex login status did not finish.".into(),
        );
    };
    let text = output.text();
    let line = first_line(&text);
    if mentions_signed_out(&text) {
        return (
            AuthState::SignedOut,
            line.unwrap_or_else(|| "Not logged in.".into()),
        );
    }
    if output.code == Some(0) {
        return (
            AuthState::SignedIn,
            line.unwrap_or_else(|| "Logged in.".into()),
        );
    }
    (
        AuthState::Unknown,
        line.unwrap_or_else(|| "codex login status failed.".into()),
    )
}

fn claude_auth(path: &Path) -> (AuthState, String) {
    let output = run_cli(path, &["auth", "status"], AUTH_TIMEOUT);
    if let Some(output) = &output {
        if let Some(status) = json_object(&output.stdout) {
            if let Some(logged_in) = status.get("loggedIn").and_then(|value| value.as_bool()) {
                if !logged_in {
                    return (AuthState::SignedOut, "Not logged in.".into());
                }
                let text = |key: &str| {
                    status
                        .get(key)
                        .and_then(|value| value.as_str())
                        .filter(|value| !value.is_empty())
                };
                let mut detail = match text("email") {
                    Some(email) => format!("Logged in as {email}"),
                    None => "Logged in".to_string(),
                };
                if let Some(method) = text("authMethod") {
                    detail.push_str(&format!(" with {method}"));
                }
                if let Some(plan) = text("subscriptionType") {
                    detail.push_str(&format!(" ({plan})"));
                }
                detail.push('.');
                return (AuthState::SignedIn, detail);
            }
        }
        let text = output.text();
        if mentions_signed_out(&text) {
            return (
                AuthState::SignedOut,
                first_line(&text).unwrap_or_else(|| "Not logged in.".into()),
            );
        }
        if output.code == Some(0) {
            return (
                AuthState::SignedIn,
                first_line(&text).unwrap_or_else(|| "Logged in.".into()),
            );
        }
    }
    if env_set("ANTHROPIC_API_KEY") {
        return (
            AuthState::SignedIn,
            "Using ANTHROPIC_API_KEY from the environment.".into(),
        );
    }
    (
        AuthState::Unknown,
        "claude auth status gave no answer. Update Claude Code, or send a test prompt.".into(),
    )
}

fn cursor_auth(path: &Path) -> (AuthState, String) {
    if let Some(output) = run_cli(path, &["status"], AUTH_TIMEOUT) {
        let text = output.text();
        if mentions_signed_out(&text) {
            if env_set("CURSOR_API_KEY") {
                return (
                    AuthState::SignedIn,
                    "Using CURSOR_API_KEY from the environment.".into(),
                );
            }
            return (AuthState::SignedOut, "Not logged in.".into());
        }
        if let Some(line) = text
            .lines()
            .find(|line| line.to_ascii_lowercase().contains("logged in"))
        {
            return (AuthState::SignedIn, first_line(line).unwrap_or_default());
        }
    }
    if env_set("CURSOR_API_KEY") {
        return (
            AuthState::SignedIn,
            "Using CURSOR_API_KEY from the environment.".into(),
        );
    }
    (
        AuthState::Unknown,
        "cursor-agent status gave no answer.".into(),
    )
}

fn gemini_auth() -> (AuthState, String) {
    for key in ["GEMINI_API_KEY", "GOOGLE_API_KEY"] {
        if env_set(key) {
            return (
                AuthState::SignedIn,
                format!("Using {key} from the environment."),
            );
        }
    }
    if std::env::var("GOOGLE_GENAI_USE_VERTEXAI")
        .is_ok_and(|value| value.eq_ignore_ascii_case("true"))
    {
        return (
            AuthState::SignedIn,
            "Using Vertex AI from the environment.".into(),
        );
    }
    let Some(folder) = home_dir().map(|home| home.join(".gemini")) else {
        return (
            AuthState::Unknown,
            "ce-ade could not find your home folder.".into(),
        );
    };
    if folder.join("oauth_creds.json").is_file() {
        let account = read_json(&folder.join("google_accounts.json"))
            .and_then(|accounts| accounts.get("active")?.as_str().map(str::to_string))
            .filter(|email| !email.is_empty());
        return match account {
            Some(email) => (
                AuthState::SignedIn,
                format!("Signed in with Google as {email}."),
            ),
            None => (AuthState::SignedIn, "Signed in with Google.".into()),
        };
    }
    let selected = read_json(&folder.join("settings.json")).and_then(|settings| {
        settings
            .pointer("/security/auth/selectedType")
            .or_else(|| settings.get("selectedAuthType"))
            .and_then(|value| value.as_str())
            .map(str::to_string)
    });
    match selected {
        Some(kind) => (
            AuthState::Unknown,
            format!(
                "Gemini is set to {kind}, but ce-ade found no saved Google token or API key in its environment."
            ),
        ),
        None => (AuthState::SignedOut, "No Gemini sign-in found.".into()),
    }
}

fn copilot_auth() -> (AuthState, String) {
    for key in ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] {
        if env_set(key) {
            return (
                AuthState::SignedIn,
                format!("Using {key} from the environment."),
            );
        }
    }
    let folder = std::env::var_os("COPILOT_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".copilot")));
    let Some(config) = folder.and_then(|folder| read_json(&folder.join("config.json"))) else {
        return (
            AuthState::Unknown,
            "No Copilot config found. Run copilot once to sign in.".into(),
        );
    };
    let login = |user: &serde_json::Value| {
        user.get("login")
            .and_then(|value| value.as_str())
            .map(str::to_string)
    };
    let users = config
        .get("logged_in_users")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    if users.is_empty() {
        return (AuthState::SignedOut, "Not logged in.".into());
    }
    let account = config
        .get("last_logged_in_user")
        .and_then(login)
        .or_else(|| users.iter().find_map(login));
    match account {
        Some(account) => (AuthState::SignedIn, format!("Logged in as {account}.")),
        None => (AuthState::SignedIn, "Logged in.".into()),
    }
}

fn opencode_auth() -> (AuthState, String) {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".local").join("share")));
    let providers: Vec<String> = data
        .and_then(|data| read_json(&data.join("opencode").join("auth.json")))
        .and_then(|auth| auth.as_object().map(|map| map.keys().cloned().collect()))
        .unwrap_or_default();
    if providers.is_empty() {
        return (
            AuthState::Unknown,
            "ce-ade found no auth.json. OpenCode 2 keeps provider sign-ins in its own database, and OpenCode can also use API keys from the environment. Send a test prompt to confirm.".into(),
        );
    }
    (
        AuthState::SignedIn,
        format!("Signed in to {}.", providers.join(", ")),
    )
}

/// `agy usage` needs an account. Signed out, it prints "Please sign in to view account usage."
fn antigravity_auth(path: &Path) -> (AuthState, String) {
    let Some(output) = run_cli(path, &["usage"], AUTH_TIMEOUT) else {
        return (AuthState::Unknown, "agy usage did not finish.".into());
    };
    let text = output.text();
    if mentions_signed_out(&text) {
        return (
            AuthState::SignedOut,
            "Not signed in. Run agy acp --login, or start agy and sign in with Google.".into(),
        );
    }
    if output.code == Some(0) {
        return (AuthState::SignedIn, "Signed in with Google.".into());
    }
    (
        AuthState::Unknown,
        first_line(&text).unwrap_or_else(|| "agy usage failed.".into()),
    )
}

fn mentions_signed_out(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "not logged in",
        "not signed in",
        "not authenticated",
        "logged out",
        "no credentials",
        "please sign in",
    ]
    .iter()
    .any(|phrase| lower.contains(phrase))
}

fn env_set(key: &str) -> bool {
    std::env::var(key).is_ok_and(|value| !value.trim().is_empty())
}

fn home_dir() -> Option<PathBuf> {
    let primary = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(primary)
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// The JSON object in `text`, skipping any banner a CLI prints before it.
fn json_object(text: &str) -> Option<serde_json::Map<String, serde_json::Value>> {
    let start = text.find('{')?;
    match serde_json::from_str(text[start..].trim()).ok()? {
        serde_json::Value::Object(map) => Some(map),
        _ => None,
    }
}

/// The first line with words in it, without leading check marks or bullets.
fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(|line| {
            line.trim_start_matches(|c: char| !c.is_alphanumeric())
                .trim()
        })
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

/// Masks anything shaped like an API key and keeps the text short.
fn tidy_detail(text: &str) -> String {
    static KEY: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let key = KEY.get_or_init(|| {
        Regex::new(r"\b((?:sk|key|ghp|gho|ghu)[-_][A-Za-z0-9]{0,4})[A-Za-z0-9_-]{8,}")
            .expect("key pattern")
    });
    let masked = key.replace_all(text.trim(), "$1…");
    if masked.chars().count() <= DETAIL_LIMIT {
        return masked.into_owned();
    }
    let mut short: String = masked.chars().take(DETAIL_LIMIT - 1).collect();
    short.push('…');
    short
}

fn version_pattern() -> &'static Regex {
    static PATTERN: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(\d+(?:\.\d+){1,3})(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?")
            .expect("version pattern")
    })
}

/// The first version token in `text`, including a prerelease or build suffix.
fn version_text(text: &str) -> Option<String> {
    let caps = version_pattern().captures(text)?;
    let numbers = caps.get(1)?.as_str();
    Some(match caps.get(2) {
        Some(suffix) => format!("{numbers}-{}", suffix.as_str()),
        None => numbers.to_string(),
    })
}

struct Version {
    parts: Vec<u64>,
    release: bool,
}

fn parsed_version(text: &str) -> Option<Version> {
    let caps = version_pattern().captures(text)?;
    let parts = caps
        .get(1)?
        .as_str()
        .split('.')
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect();
    Some(Version {
        parts,
        release: caps.get(2).is_none(),
    })
}

fn version_is_newer(latest: &str, installed: &str) -> bool {
    let (Some(latest), Some(installed)) = (parsed_version(latest), parsed_version(installed))
    else {
        return false;
    };
    let len = latest.parts.len().max(installed.parts.len());
    for index in 0..len {
        let next = latest.parts.get(index).copied().unwrap_or(0);
        let current = installed.parts.get(index).copied().unwrap_or(0);
        if next > current {
            return true;
        }
        if next < current {
            return false;
        }
    }
    latest.release && !installed.release
}

fn cursor_version_from_install(text: &str) -> Option<String> {
    let marker = "downloads.cursor.com/lab/";
    let rest = text.split(marker).nth(1)?;
    version_text(rest)
}

#[cfg(test)]
mod tests {
    use super::{
        cursor_version_from_install, first_line, json_object, mentions_signed_out,
        opencode_candidate_paths, tidy_detail, version_is_newer, version_text,
    };
    use std::path::Path;

    #[test]
    fn sign_in_text_is_read_without_leaking_keys() {
        assert!(mentions_signed_out("Not logged in"));
        assert!(mentions_signed_out("Error: not authenticated. Run login."));
        assert!(mentions_signed_out(
            "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in."
        ));
        assert!(!mentions_signed_out("Logged in using ChatGPT"));
        assert_eq!(
            first_line("\n  ✓ Logged in as a@b.com\nmore").as_deref(),
            Some("Logged in as a@b.com")
        );
        assert_eq!(
            tidy_detail("Logged in using an API key - sk-proj-abcdefghijklmnop"),
            "Logged in using an API key - sk-proj…"
        );
        let status = json_object("banner\n{\"loggedIn\":true,\"email\":\"a@b.com\"}").unwrap();
        assert_eq!(status.get("loggedIn").and_then(|v| v.as_bool()), Some(true));
        assert!(json_object("no json").is_none());
    }

    #[test]
    fn version_text_keeps_the_first_token() {
        assert_eq!(
            version_text("codex-cli 0.175.0").as_deref(),
            Some("0.175.0")
        );
        assert_eq!(
            version_text("2.1.337 (Claude Code)").as_deref(),
            Some("2.1.337")
        );
        assert_eq!(
            version_text("2026.12.04-3564be9").as_deref(),
            Some("2026.12.04-3564be9")
        );
        assert_eq!(version_text("no version here"), None);
    }

    #[test]
    fn newer_compares_numbers_and_ignores_an_older_prerelease() {
        assert!(version_is_newer("0.73.1", "0.73.0"));
        assert!(version_is_newer("1.10.0", "1.9.9"));
        assert!(version_is_newer("2026.12.04-aaaaaaa", "2026.11.10-bbbbbbb"));
        assert!(version_is_newer("1.2.3", "1.2.3-beta"));
        assert!(!version_is_newer("0.73.0", "0.73.0"));
        assert!(!version_is_newer("0.70.0", "0.73.0"));
        assert!(!version_is_newer(
            "2026.12.04-bbbbbbb",
            "2026.12.04-aaaaaaa"
        ));
        assert!(!version_is_newer("not-a-version", "1.0.0"));
    }

    #[test]
    fn opencode_candidates_include_the_pnpm_and_npm_shims() {
        let paths = opencode_candidate_paths(
            Some(Path::new("C:/Users/me/AppData/Local")),
            Some(Path::new("C:/Users/me/AppData/Roaming")),
            Some(Path::new("C:/Users/me")),
        );
        let text: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .collect();
        assert!(text.iter().any(|path| path.ends_with("pnpm/opencode.cmd")));
        assert!(text.iter().any(|path| path.ends_with("npm/opencode.cmd")));
        assert!(
            text.iter()
                .any(|path| path.ends_with(".local/share/pnpm/opencode"))
        );
        assert!(
            text.iter()
                .any(|path| path.ends_with("Library/pnpm/opencode"))
        );
    }

    #[test]
    fn cursor_install_script_carries_the_published_build() {
        let script = "DOWNLOAD_URL=\"https://downloads.cursor.com/lab/2026.12.04-3564be9/linux/x64/agent-cli-package.tar.gz\"";
        assert_eq!(
            cursor_version_from_install(script).as_deref(),
            Some("2026.12.04-3564be9")
        );
    }
}
