use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};

use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;

/// A cold Cursor CLI starts Node and can take longer than a few seconds to print its version.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const AUTH_TIMEOUT: Duration = Duration::from_secs(20);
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
        programs: &["agent", "cursor-agent"],
        npm: None,
        cursor: true,
        login: Some("agent login"),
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
    Spec {
        agent: "grok-build",
        programs: &["grok"],
        npm: None,
        cursor: false,
        login: Some("grok login"),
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
        "cursor" => {
            let mut paths = cursor_candidate_paths(
                std::env::var_os("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .as_deref(),
                home_dir().as_deref(),
            );
            paths.extend(cursor_worker_candidate_paths(
                std::env::var_os("APPDATA")
                    .map(PathBuf::from)
                    .as_deref(),
                home_dir().as_deref(),
            ));
            paths
        }
        "grok-build" => grok_candidate_paths(home_dir().as_deref()),
        _ => Vec::new(),
    }
}

/// Grok Build installs `grok` under `~/.grok/bin`. That folder is often missing
/// from a desktop app's PATH. The same folder also contains `agent.exe`, which
/// is Grok Build under a name Cursor's CLI also uses, so lookup stays on `grok`
/// and only falls back to that `agent.exe` after the version text says it is Grok.
fn grok_candidate_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let Some(home) = home else {
        return Vec::new();
    };
    let mut paths = Vec::new();
    let bin = home.join(".grok").join("bin");
    for name in ["grok.exe", "grok.cmd", "grok.bat", "grok"] {
        paths.push(bin.join(name));
    }
    let local = home.join(".local").join("bin");
    for name in ["grok.exe", "grok.cmd", "grok"] {
        paths.push(local.join(name));
    }
    for name in ["agent.exe", "agent.cmd", "agent"] {
        paths.push(bin.join(name));
    }
    paths
}

/// Cursor CLI launchers. The Windows installer writes `agent.cmd` under
/// `%LOCALAPPDATA%\cursor-agent`, and that folder is often missing from a
/// desktop app's PATH. The command people run is `agent`. `cursor-agent` is
/// the same CLI under its package name, used when that is the file on disk.
fn cursor_candidate_paths(local_app_data: Option<&Path>, home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(local) = local_app_data {
        for dir_name in ["cursor-agent", "agent"] {
            let dir = local.join(dir_name);
            for name in [
                "agent.cmd",
                "agent.exe",
                "agent.bat",
                "cursor-agent.cmd",
                "cursor-agent.exe",
                "cursor-agent.bat",
            ] {
                paths.push(dir.join(name));
            }
        }
    }
    if let Some(home) = home {
        let bin = home.join(".local").join("bin");
        paths.push(bin.join("agent"));
        paths.push(bin.join("agent.exe"));
        paths.push(bin.join("agent.cmd"));
        paths.push(bin.join("cursor-agent"));
        paths.push(bin.join("cursor-agent.exe"));
        paths.push(bin.join("cursor-agent.cmd"));
    }
    paths
}

/// The Cursor IDE keeps its own copy of the agent CLI under the worker folder.
/// That copy is a real Cursor CLI even when the standalone installer has not
/// added `agent` to PATH, and a cold start of it can take several seconds.
fn cursor_worker_candidate_paths(app_data: Option<&Path>, home: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(app_data) = app_data {
        roots.push(app_data.join("Cursor"));
    }
    if let Some(home) = home {
        roots.push(
            home.join("Library")
                .join("Application Support")
                .join("Cursor"),
        );
        roots.push(home.join(".config").join("Cursor"));
    }
    let mut paths = Vec::new();
    for root in roots {
        let cli = root
            .join("User")
            .join("globalStorage")
            .join("anysphere.cursor-agent-worker")
            .join("agent-cli")
            .join(".local");
        let bin = cli.join("bin");
        for name in [
            "agent",
            "agent.exe",
            "agent.cmd",
            "cursor-agent",
            "cursor-agent.exe",
            "cursor-agent.cmd",
        ] {
            paths.push(bin.join(name));
        }
        let versions = cli.join("share").join("cursor-agent").join("versions");
        let Ok(entries) = std::fs::read_dir(&versions) else {
            continue;
        };
        let mut dirs: Vec<PathBuf> = entries
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        dirs.sort();
        dirs.reverse();
        for dir in dirs {
            for name in [
                "cursor-agent.cmd",
                "cursor-agent.exe",
                "cursor-agent",
                "agent.cmd",
                "agent.exe",
                "agent",
            ] {
                paths.push(dir.join(name));
            }
        }
    }
    paths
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

/// The installed Cursor CLI. acpx's built-in `cursor` profile still launches
/// `cursor-agent acp`, while the current CLI is `agent acp`. The located file
/// is the Cursor build, not another program named `agent`.
pub(crate) fn cursor_program() -> Option<PathBuf> {
    let spec = SPECS.iter().find(|spec| spec.agent == "cursor")?;
    locate(spec).map(|(path, _)| path)
}

const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(45);
static CODEX_PROGRAM: OnceLock<Option<PathBuf>> = OnceLock::new();

pub(crate) fn codex_program() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("CODEX_PATH") {
        return Some(PathBuf::from(path));
    }
    CODEX_PROGRAM
        .get_or_init(|| SPECS.iter().find(|spec| spec.agent == "codex").and_then(locate).map(|(path, _)| path))
        .clone()
}

pub(crate) fn codex_models() -> Result<Vec<(String, String, bool)>, String> {
    let program = codex_program().ok_or_else(|| "The Codex CLI is not installed.".to_string())?;
    type Catalog = Vec<(String,String,bool)>;
    type Startups = crate::agent_runtime::provider::Startups<PathBuf,Catalog>;
    static STARTING: std::sync::OnceLock<Startups> = std::sync::OnceLock::new();
    STARTING.get_or_init(Startups::new).run(program.clone(), || load_codex_models(&program))
}

type CatalogPool = crate::agent_runtime::lifecycle::Pool<PathBuf, CatalogProcess>;
static CATALOG: OnceLock<Result<std::sync::Arc<CatalogPool>,String>> = OnceLock::new();
static CATALOG_TTL: Mutex<u32> = Mutex::new(0);
static CATALOG_CHILD: Mutex<Option<std::sync::Weak<Mutex<Child>>>> = Mutex::new(None);
static CATALOG_CLOSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn configure_catalog(seconds: u32) {
    let mut ttl = CATALOG_TTL.lock().unwrap_or_else(|e|e.into_inner());
    *ttl = seconds;
    if let Some(Ok(pool)) = CATALOG.get() {
        pool.configure(Duration::from_secs(seconds.into()));
    }
}

pub(crate) struct OwnedCatalogChild(pub(crate) std::sync::Arc<Mutex<Child>>);

pub(crate) fn stop_catalog_child(child: &Mutex<Child>) {
    let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(child.try_wait(), Ok(None)) {
        stop_tree(&mut child);
        let _ = child.wait();
    }
}

impl Drop for OwnedCatalogChild {
    fn drop(&mut self) {
        // Closing the client's stdin lets app-server exit normally first.
        for _ in 0..10 {
            if !matches!(self.0.lock().unwrap_or_else(|e|e.into_inner()).try_wait(),Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        stop_catalog_child(&self.0);
    }
}

pub(crate) fn shutdown_catalog() {
    CATALOG_CLOSED.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(Ok(pool)) = CATALOG.get() {
        pool.shutdown();
    }
    let child = CATALOG_CHILD.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(active) = child.and_then(|c| c.upgrade()) {
        stop_catalog_child(&active);
    }
}

struct CatalogProcess {
    client: crate::agent_runtime::Client<std::process::ChildStdin>,
    child: OwnedCatalogChild,
}

fn start_catalog(program: &Path, deadline: Instant) -> Result<CatalogProcess,String> {
    let mut command = cli_command(program, &["app-server"]);
    command
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut command);
    let mut registered = CATALOG_CHILD.lock().unwrap_or_else(|e| e.into_inner());
    if CATALOG_CLOSED.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Codex is shutting down.".into());
    }
    let process = command.spawn().map_err(|error| format!("Could not start Codex app-server: {error}"))?;
    let child = OwnedCatalogChild(std::sync::Arc::new(Mutex::new(process)));
    *registered = Some(std::sync::Arc::downgrade(&child.0));
    drop(registered);
    let (stdin,stdout) = {
        let mut process = child.0.lock().unwrap_or_else(|e| e.into_inner());
        (process.stdin.take().ok_or("Codex app-server has no stdin.")?,
         process.stdout.take().ok_or("Codex app-server has no stdout.")?)
    };
    let client = crate::agent_runtime::Client::connect(stdin,stdout,deadline)?;
    Ok(CatalogProcess { client, child })
}

fn load_codex_models(program: &Path) -> Result<Vec<(String,String,bool)>,String> {
    let pool = CATALOG.get_or_init(|| CatalogPool::start(1)).as_ref().map_err(Clone::clone)?;
    pool.configure(Duration::from_secs((*CATALOG_TTL.lock().unwrap_or_else(|e|e.into_inner())).into()));
    let mut lease = pool.acquire(program.to_owned())?;
    let deadline = Instant::now() + MODEL_LIST_TIMEOUT;
    if let Some(process) = &lease.runtime
        && !matches!(process.child.0.lock().unwrap_or_else(|e| e.into_inner()).try_wait(),Ok(None))
    {
        lease.runtime = None;
    }
    // A model list is read-only. Only a reused catalog may reconnect once.
    // This recovery path is deliberately unavailable for chat submissions.
    let reused = lease.runtime.is_some();
    if !reused { lease.runtime = Some(start_catalog(program,deadline)?); }
    let mut result = list_models(&mut lease.runtime.as_mut().unwrap().client,deadline);
    if reused && result.is_err() && Instant::now() < deadline {
        lease.runtime = None;
        lease.runtime = Some(start_catalog(program,deadline)?);
        result = list_models(&mut lease.runtime.as_mut().unwrap().client,deadline);
    }
    if result.is_ok() { lease.release(); }
    result
}

fn list_models(client: &mut crate::agent_runtime::Client<impl std::io::Write>, deadline: Instant)
    -> Result<Vec<(String,String,bool)>,String> {
        let mut models = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..10 {
            let result = client.request("model/list", serde_json::json!({
                "cursor":cursor,"limit":100,"includeHidden":false
            }), deadline)?;
            models.extend(parse_codex_models(&result));
            cursor = result.get("nextCursor").and_then(serde_json::Value::as_str).map(str::to_string);
            if cursor.is_none() { break; }
        }
        if models.is_empty() { return Err("Codex did not report any visible models.".into()); }
        Ok(models)
}

fn parse_codex_models(result: &serde_json::Value) -> Vec<(String, String, bool)> {
    result.get("data").and_then(serde_json::Value::as_array).into_iter().flatten().filter_map(|model| {
        if model.get("hidden").and_then(serde_json::Value::as_bool) == Some(true) {
            return None;
        }
        let id = model.get("model").and_then(serde_json::Value::as_str)?.trim();
        if id.is_empty() {
            return None;
        }
        let name = model.get("displayName").and_then(serde_json::Value::as_str).unwrap_or(id).trim();
        let fast = model.get("serviceTiers").or_else(|| model.get("additionalSpeedTiers"))
            .and_then(|v| v.as_array()).is_some_and(|tiers| tiers.iter().any(|tier|
                matches!(tier.get("id").unwrap_or(tier).as_str(), Some("fast" | "priority"))));
        Some((id.to_string(), if name.is_empty() { id } else { name }.to_string(), fast))
    }).collect()
}

/// Models the Cursor CLI reports for this account, from `agent --list-models`.
pub(crate) fn cursor_models() -> Result<Vec<(String, String)>, String> {
    let program = cursor_program().ok_or_else(|| "The Cursor CLI is not installed.".to_string())?;
    let output = run_cursor_models(&program)?;
    if let Some(models) = cursor_models_from_output(&output) {
        return Ok(models);
    }
    Err(cursor_models_error(&output))
}

fn run_cursor_models(program: &Path) -> Result<CliOutput, String> {
    run_cli_output(program, &["--list-models"], MODEL_LIST_TIMEOUT).map_err(|error| match error {
        CliRunError::Spawn(error) => format!("Could not run the Cursor CLI: {error}"),
        CliRunError::Timeout | CliRunError::Wait => {
            "The Cursor CLI did not list models in time.".into()
        }
    })
}

fn cursor_models_from_output(output: &CliOutput) -> Option<Vec<(String, String)>> {
    let models = parse_cursor_models(&output.text());
    (!models.is_empty()).then_some(models)
}

fn cursor_models_error(output: &CliOutput) -> String {
    let text = strip_ansi(&output.text());
    let line = text
        .lines()
        .map(clean_line)
        .find(|line| !line.is_empty())
        .unwrap_or("The Cursor CLI did not report a model list.");
    line.chars().take(DETAIL_LIMIT).collect()
}

fn clean_line(line: &str) -> &str {
    let trimmed = line.trim_end_matches('\r');
    trimmed.rsplit('\r').next().unwrap_or(trimmed).trim()
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if next.is_ascii_alphabetic() {
                            break;
                        }
                    }
                    continue;
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' {
                            break;
                        }
                        if next == '\u{1b}' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                    continue;
                }
                _ => {}
            }
        }
        if matches!(ch, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{feff}') {
            continue;
        }
        out.push(ch);
    }
    out
}

/// Reads the `agent --list-models` text. Each model is `id - name`, with optional
/// `(current)` and `(default)` marks, or `- id` / `* id` bullets.
pub(crate) fn parse_cursor_models(text: &str) -> Vec<(String, String)> {
    let plain = strip_ansi(text);
    let mut models = Vec::new();
    let mut in_list = false;
    for line in plain.lines() {
        let line = clean_line(line);
        if line
            .trim_end_matches(':')
            .eq_ignore_ascii_case("Available models")
        {
            in_list = true;
            continue;
        }
        if !in_list {
            continue;
        }
        if line.is_empty() {
            if models.is_empty() {
                continue;
            }
            break;
        }
        if line.starts_with("Tip:") || line.starts_with("No models available") {
            break;
        }
        let line = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
            .or_else(|| line.strip_prefix("• "))
            .unwrap_or(line)
            .trim();
        let line = strip_model_marks(line);
        let (id, name) = match line.split_once(" - ") {
            Some((id, name)) => (id.trim(), name.trim()),
            None => (line, line),
        };
        if id.is_empty() || models.iter().any(|(existing, _)| existing == id) {
            continue;
        }
        let name = if name.is_empty() { id } else { name };
        models.push((id.to_string(), name.to_string()));
    }
    models
}

fn strip_model_marks(line: &str) -> &str {
    let trimmed = line.trim();
    let Some(open) = trimmed.rfind(" (") else {
        return trimmed;
    };
    let marks = &trimmed[open + 2..];
    let marks = marks.strip_suffix(')').unwrap_or(marks);
    let known = marks.split(',').all(|mark| {
        matches!(mark.trim(), "current" | "default")
    });
    if known {
        trimmed[..open].trim_end()
    } else {
        trimmed
    }
}

/// The installed Grok Build CLI. acpx's `grok-build` profile launches
/// `grok agent stdio`. The located file is Grok Build, not Cursor's `agent`
/// and not the `grok-build` command the Cursor IDE puts on PATH.
pub(crate) fn grok_program() -> Option<PathBuf> {
    let spec = SPECS.iter().find(|spec| spec.agent == "grok-build")?;
    locate(spec).map(|(path, _)| path)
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

pub async fn agent_cli_versions(
    refresh: bool,
    offline: Option<bool>,
) -> Result<Vec<AgentCliStatus>, String> {
    let offline = offline.unwrap_or(false);
    if !refresh {
        if let Some(statuses) = fresh_cache() {
            return Ok(statuses);
        }
    }
    let found = tauri::async_runtime::spawn_blocking(probe_all)
        .await
        .map_err(|error| error.to_string())?;
    if offline {
        return Ok(found
            .into_iter()
            .map(|item| AgentCliStatus {
                agent: item.agent,
                installed: item.installed,
                latest: None,
            })
            .collect());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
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

/// The first program for `spec` that prints a version, with that version.
/// Every match is tried, because another program named `agent` can sit ahead of
/// the Cursor CLI on PATH.
fn locate(spec: &Spec) -> Option<(PathBuf, String)> {
    let mut seen = Vec::new();
    for program in spec.programs {
        for path in find_programs(program) {
            if seen.iter().any(|existing| existing == &path) {
                continue;
            }
            seen.push(path.clone());
            let Some((installed, text)) = read_version_detail(&path) else {
                continue;
            };
            if !version_fits(spec, &path, &installed, &text) {
                continue;
            }
            return Some((path, installed));
        }
    }
    install_locations(spec.agent)
        .into_iter()
        .filter(|path| path.is_file())
        .find_map(|path| {
            if seen.iter().any(|existing| existing == &path) {
                return None;
            }
            let (installed, text) = read_version_detail(&path)?;
            if !version_fits(spec, &path, &installed, &text) {
                return None;
            }
            Some((path, installed))
        })
}

/// Runnable files named `program` on PATH, on the stored user and machine PATH,
/// and in the folders package managers use for global commands.
fn find_programs(program: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut push = |path: PathBuf| {
        if path.is_file() && runnable_program(&path) && !found.iter().any(|existing| existing == &path)
        {
            found.push(path);
        }
    };
    if let Ok(path) = crate::editor::resolve_program(program) {
        push(path);
    }
    for dir in search_dirs() {
        for candidate in candidate_names(&dir, program) {
            push(candidate);
        }
    }
    found
}

fn runnable_program(path: &Path) -> bool {
    if !cfg!(windows) {
        return true;
    }
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "exe" | "com" | "cmd" | "bat"
            )
        })
}

fn candidate_names(dir: &Path, program: &str) -> Vec<PathBuf> {
    if cfg!(windows) {
        ["exe", "cmd", "bat", "com"]
            .iter()
            .map(|extension| dir.join(format!("{program}.{extension}")))
            .collect()
    } else {
        vec![dir.join(program)]
    }
}

fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    #[cfg(windows)]
    dirs.extend(registry_path_dirs());
    dirs.extend(extra_cli_dirs());
    dirs
}

fn extra_cli_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home_dir() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join(".volta").join("bin"));
        dirs.push(home.join(".grok").join("bin"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        dirs.push(local.join("cursor-agent"));
        dirs.push(local.join("agent"));
        dirs.push(local.join("pnpm").join("bin"));
        dirs.push(local.join("pnpm"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(pnpm_home) = std::env::var_os("PNPM_HOME") {
        let pnpm_home = PathBuf::from(pnpm_home);
        dirs.push(pnpm_home.join("bin"));
        dirs.push(pnpm_home);
    }
    if let Some(nvm) = std::env::var_os("NVM_SYMLINK") {
        dirs.push(PathBuf::from(nvm));
    }
    dirs
}

#[cfg(windows)]
fn registry_path_dirs() -> Vec<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let sources = [
        (HKEY_CURRENT_USER, "Environment"),
        (
            HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        ),
    ];
    let mut dirs = Vec::new();
    for (hive, subkey) in sources {
        let Ok(key) = RegKey::predef(hive).open_subkey(subkey) else {
            continue;
        };
        let Ok(value) = key.get_value::<String, _>("Path") else {
            continue;
        };
        dirs.extend(std::env::split_paths(&expand_percent_env(&value)));
    }
    dirs
}

#[cfg(windows)]
fn expand_percent_env(value: &str) -> String {
    let mut expanded = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        expanded.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some(end) = after.find('%') {
            let name = &after[..end];
            if name.is_empty() {
                expanded.push('%');
            } else if let Some(replacement) = std::env::var_os(name) {
                expanded.push_str(&replacement.to_string_lossy());
            } else {
                expanded.push('%');
                expanded.push_str(name);
                expanded.push('%');
            }
            rest = &after[end + 1..];
        } else {
            expanded.push('%');
            expanded.push_str(after);
            break;
        }
    }
    expanded.push_str(rest);
    expanded
}

#[cfg(test)]
fn read_version(program: &Path) -> Option<String> {
    read_version_detail(program).map(|(installed, _)| installed)
}

fn read_version_detail(program: &Path) -> Option<(String, String)> {
    let output = run_cli(program, &["--version"], PROBE_TIMEOUT)?;
    if let Some(installed) = version_text(&output.stdout) {
        return Some((installed, output.stdout));
    }
    let installed = version_text(&output.stderr)?;
    Some((installed, output.stderr))
}

/// Cursor versions look like `2026.12.04-3564be9`. Grok Build prints a line that
/// starts with `grok`, including when the file is named `agent.exe`.
fn version_fits(spec: &Spec, path: &Path, installed: &str, text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if spec.cursor {
        return installed.starts_with("20") && !lower.contains("grok") && !path_is_grok(path);
    }
    if spec.agent == "grok-build" {
        return lower.contains("grok");
    }
    true
}

fn path_is_grok(path: &Path) -> bool {
    path.components().any(|part| {
        part.as_os_str()
            .to_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(".grok"))
    })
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

enum CliRunError {
    Spawn(std::io::Error),
    Timeout,
    Wait,
}

fn spawn_pipe_reader(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let Some(mut pipe) = pipe else {
            return String::new();
        };
        let mut buf = Vec::new();
        let _ = pipe.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    })
}

/// Runs `program` with fixed `args` and no stdin, draining stdout and stderr concurrently
/// so outputs larger than the OS pipe buffer do not deadlock.
fn run_cli_output(
    program: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<CliOutput, CliRunError> {
    let mut command = cli_command(program, args);
    command
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("CI", "1")
        .env("NO_COLOR", "1");
    if let Some(dir) = program.parent() {
        let mut paths = vec![dir.to_path_buf()];
        if let Some(existing) = std::env::var_os("PATH") {
            paths.extend(std::env::split_paths(&existing));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            command.env("PATH", joined);
        }
    }
    hide_window(&mut command);
    let mut child = command.spawn().map_err(CliRunError::Spawn)?;
    let stdout_reader = spawn_pipe_reader(child.stdout.take());
    let stderr_reader = spawn_pipe_reader(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(40))
            }
            Ok(None) => {
                stop_tree(&mut child);
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(CliRunError::Timeout);
            }
            Err(_) => {
                stop_tree(&mut child);
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(CliRunError::Wait);
            }
        }
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok(CliOutput {
        code: status.code(),
        stdout,
        stderr,
    })
}

/// Runs `program` with fixed `args` and no stdin. Returns None when it cannot start or overruns `timeout`.
fn run_cli(program: &Path, args: &[&str], timeout: Duration) -> Option<CliOutput> {
    run_cli_output(program, args, timeout).ok()
}

/// `args` must be fixed words. `.cmd` and `.bat` shims run through cmd.exe.
pub(crate) fn cli_command(program: &Path, args: &[&str]) -> Command {
    let script = program
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if script {
        let mut command = Command::new("cmd.exe");
        // Pass the shim and its arguments separately. Joining them into one
        // quoted command line makes Rust escape the quotes, and cmd.exe then
        // looks for a program whose name includes those backslashes.
        command.arg("/d").arg("/c").arg(program).args(args);
        command
    } else {
        let mut command = Command::new(program);
        command.args(args);
        command
    }
}

pub(crate) fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = command;
}

pub(crate) fn stop_tree(child: &mut Child) {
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

/// Opens a native terminal with the update command awaiting the user's confirmation.
pub fn update_agent_cli(agent: String) -> Result<(), String> {
    let name = agent.trim().to_ascii_lowercase();
    let spec = SPECS
        .iter()
        .find(|spec| spec.agent == name)
        .ok_or_else(|| format!("{name} has no CLI update."))?;
    let (path, _) = locate(spec).ok_or_else(|| {
        format!(
            "{} is not installed.",
            missing_command(spec)
        )
    })?;
    if let Some(args) = self_update_args(spec.agent) {
        return crate::files::open_update_terminal(&path, args);
    }
    if let Some(package) = spec.npm {
        let manager = package_manager(&path);
        let tool = find_tool(manager).ok_or_else(|| format!("{manager} was not found, so {package} could not be updated."))?;
        let latest = format!("{package}@latest");
        let args = if manager == "npm" {
            vec!["install", "-g", latest.as_str()]
        } else {
            vec!["add", "-g", latest.as_str()]
        };
        return crate::files::open_update_terminal(&tool, &args);
    }
    Err(format!(
        "{} does not have an update command.",
        missing_command(spec)
    ))
}

fn self_update_args(agent: &str) -> Option<&'static [&'static str]> {
    match agent {
        "codex" | "claude" | "cursor" | "antigravity" | "grok-build" => Some(&["update"]),
        "opencode" => Some(&["upgrade"]),
        _ => None,
    }
}

fn package_manager(installed: &Path) -> &'static str {
    let text = installed.to_string_lossy().to_ascii_lowercase();
    if text.contains("pnpm") {
        "pnpm"
    } else if text.contains("bun") {
        "bun"
    } else {
        "npm"
    }
}

fn find_tool(name: &str) -> Option<PathBuf> {
    if let Ok(path) = crate::editor::resolve_program(name) {
        if path.is_file() || !cfg!(windows) {
            return Some(path);
        }
    }
    for dir in search_dirs() {
        for candidate in candidate_names(&dir, name) {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Asks the agent's own CLI, or the credential files it keeps, whether it is signed in. Never reads a secret's value.
pub async fn agent_cli_auth(agent: String) -> Result<AgentCliAuth, String> {
    tauri::async_runtime::spawn_blocking(move || check_auth(&agent))
        .await
        .map_err(|error| error.to_string())
}

/// The command a person types for this agent. Cursor's CLI is `agent`.
fn missing_command(spec: &Spec) -> &'static str {
    if spec.cursor {
        "agent"
    } else {
        spec.programs.first().copied().unwrap_or(spec.agent)
    }
}

pub(crate) fn usage_program(name: &str) -> Option<PathBuf> {
    // Background polling must never resolve commands from the working directory
    // or a project-local package manager shim.
    let programs: &[&str] = match name {
        "tokscale" => &["tokscale"],
        _ => SPECS.iter().find(|spec| spec.agent == name)?.programs,
    };
    let mut dirs = extra_cli_dirs();
    dirs.extend(search_dirs());
    for dir in dirs {
        if !dir.is_absolute() || dir.components().any(|part| {
            part.as_os_str().eq_ignore_ascii_case("node_modules")
                || part.as_os_str().eq_ignore_ascii_case(".venv")
        }) {
            continue;
        }
        for name in programs {
            for candidate in candidate_names(&dir, name) {
                if candidate.is_file() && runnable_program(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

pub(crate) fn usage_json(program: &Path, args: &[&str]) -> Option<serde_json::Value> {
    let output = run_cli(program, args, AUTH_TIMEOUT)?;
    json_object(&output.stdout).map(serde_json::Value::Object)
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
        let install = match (spec.npm, spec.cursor, spec.agent) {
            (Some(package), _, _) => format!(" Install it with npm install -g {package}."),
            (None, true, _) => " Install it from cursor.com/cli.".to_string(),
            (None, false, "grok-build") => {
                " Install Grok Build from https://docs.x.ai/build/overview.".to_string()
            }
            _ => String::new(),
        };
        return AgentCliAuth {
            agent: name,
            state: AuthState::Missing,
            installed: None,
            detail: format!("{} is not on PATH.{install}", missing_command(spec)),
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
        "grok-build" => grok_auth(&path),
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
    if let Some(output) = run_cli(path, &["status", "--format", "json"], AUTH_TIMEOUT) {
        if let Some(status) = cursor_status(&output.text()) {
            return status;
        }
    }
    if let Some(output) = run_cli(path, &["status"], AUTH_TIMEOUT) {
        let text = output.text();
        if mentions_signed_out(&text) {
            if let Some(account) = cursor_api_key_or_desktop() {
                return account;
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
    if let Some(account) = cursor_api_key_or_desktop() {
        return account;
    }
    (AuthState::Unknown, "agent status gave no answer.".into())
}

/// `agent status --format json`. A signed-in CLI wins. When that command only
/// knows its own login file, the Cursor app's saved account still counts.
fn cursor_status(text: &str) -> Option<(AuthState, String)> {
    let status = json_object(text)?;
    let authenticated = status.get("isAuthenticated").and_then(|value| value.as_bool());
    if authenticated == Some(true) {
        let email = ["email", "userEmail", "user"]
            .iter()
            .find_map(|key| status.get(*key).and_then(|value| value.as_str()))
            .map(str::trim)
            .filter(|email| email.contains('@'));
        return Some(match email {
            Some(email) => (AuthState::SignedIn, format!("Logged in as {email}.")),
            None => (AuthState::SignedIn, "Logged in.".into()),
        });
    }
    if authenticated == Some(false) {
        return Some(
            cursor_api_key_or_desktop().unwrap_or((AuthState::SignedOut, "Not logged in.".into())),
        );
    }
    None
}

fn cursor_api_key_or_desktop() -> Option<(AuthState, String)> {
    if env_set("CURSOR_API_KEY") || env_set("CURSOR_AUTH_TOKEN") {
        let name = if env_set("CURSOR_API_KEY") {
            "CURSOR_API_KEY"
        } else {
            "CURSOR_AUTH_TOKEN"
        };
        return Some((
            AuthState::SignedIn,
            format!("Using {name} from the environment."),
        ));
    }
    cursor_desktop_account().map(|detail| (AuthState::SignedIn, detail))
}

/// The account saved by the Cursor app. The CLI's own `status` stays logged out
/// until `agent login`, even when this app is already signed in. Only the
/// account email is read.
fn cursor_desktop_account() -> Option<String> {
    let email = cursor_saved_item(&cursor_state_db()?, "cursorAuth/cachedEmail")?;
    let email = email.trim().trim_matches('"').trim();
    let email = email.split_whitespace().next().unwrap_or(email);
    email
        .contains('@')
        .then(|| format!("Signed in to Cursor as {email}."))
}

fn cursor_state_db() -> Option<PathBuf> {
    Some(
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .or_else(|| home_dir().map(|home| home.join(".config")))?
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("state.vscdb"),
    )
}

fn cursor_saved_email(path: &Path) -> Option<String> {
    let email = cursor_saved_item(path, "cursorAuth/cachedEmail")?;
    let email = email.trim().trim_matches('"').trim();
    email
        .contains('@')
        .then(|| email.split_whitespace().next().unwrap_or(email).to_string())
        .filter(|email| !email.is_empty())
}

fn cursor_saved_item(path: &Path, key: &str) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_secs(2));
    let value: String = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = ?1 LIMIT 1",
            [key],
            |row| row.get(0),
        )
        .ok()?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_string())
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

/// `grok status` reports the cached Grok Build login. `XAI_API_KEY` also signs the CLI in.
fn grok_auth(path: &Path) -> (AuthState, String) {
    if let Some(output) = run_cli(path, &["status"], AUTH_TIMEOUT) {
        let text = output.text();
        let lower = text.to_ascii_lowercase();
        if mentions_signed_out(&text) || lower.contains("not logged") || lower.contains("please log in")
        {
            if env_set("XAI_API_KEY") {
                return (
                    AuthState::SignedIn,
                    "Using XAI_API_KEY from the environment.".into(),
                );
            }
            return (
                AuthState::SignedOut,
                first_line(&text).unwrap_or_else(|| "Not logged in.".into()),
            );
        }
        if let Some(line) = text.lines().find(|line| {
            let lower = line.to_ascii_lowercase();
            lower.contains("logged in") || lower.contains("signed in")
        }) {
            return (
                AuthState::SignedIn,
                first_line(line).unwrap_or_else(|| "Logged in.".into()),
            );
        }
        if output.code == Some(0) && lower.contains("logged") {
            return (
                AuthState::SignedIn,
                first_line(&text).unwrap_or_else(|| "Logged in.".into()),
            );
        }
    }
    if env_set("XAI_API_KEY") {
        return (
            AuthState::SignedIn,
            "Using XAI_API_KEY from the environment.".into(),
        );
    }
    (
        AuthState::Unknown,
        "grok status gave no answer. Run grok login, or set XAI_API_KEY.".into(),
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
        candidate_names, cursor_candidate_paths, cursor_saved_email, cursor_version_from_install,
        cursor_worker_candidate_paths, first_line, grok_candidate_paths, json_object,
        mentions_signed_out, opencode_candidate_paths, path_is_grok, tidy_detail, version_is_newer,
        version_text,
    };
    use std::path::Path;

    #[test]
    fn codex_app_server_models_refresh_on_one_initialized_connection() {
        let frames = concat!(
            "{\"id\":1,\"result\":{}}\n",
            "{\"id\":2,\"result\":{\"data\":[{\"model\":\"a\"}],\"nextCursor\":\"more\"}}\n",
            "{\"id\":3,\"result\":{\"data\":[{\"model\":\"b\"}]}}\n",
            "{\"id\":4,\"result\":{\"data\":[{\"model\":\"new\"}]}}\n"
        );
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut client = crate::agent_runtime::Client::connect(
            Vec::new(), std::io::Cursor::new(frames.as_bytes()), deadline
        ).unwrap();
        assert_eq!(super::list_models(&mut client,deadline).unwrap().len(), 2);
        assert_eq!(super::list_models(&mut client,deadline).unwrap()[0].0, "new");
    }

    #[test]
    fn codex_app_server_models_keep_picker_order_and_visibility() {
        let result = serde_json::json!({
            "data": [
                {"model": "gpt-6.3-astra", "displayName": "GPT-6.3-Astra", "hidden": false, "serviceTiers": [{"id":"priority"}]},
                {"model": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "hidden": false},
                {"model": "gpt-6.1-terra", "displayName": "GPT-6.1-Terra", "hidden": true}
            ]
        });
        assert_eq!(
            super::parse_codex_models(&result),
            vec![
                ("gpt-6.3-astra".into(), "GPT-6.3-Astra".into(), true),
                ("gpt-6.2-sol".into(), "GPT-6.2-Sol".into(), false),
            ]
        );
    }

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
    fn cursor_saved_email_reads_only_the_account_address() {
        let path = std::env::temp_dir().join(format!(
            "ce-ade-cursor-auth-{}.db",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO ItemTable (key, value) VALUES ('cursorAuth/accessToken', 'secret-token');
             INSERT INTO ItemTable (key, value) VALUES ('cursorAuth/cachedEmail', 'person@example.com');",
        )
        .unwrap();
        drop(conn);
        let email = cursor_saved_email(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(email.as_deref(), Some("person@example.com"));
    }

    #[test]
    fn cursor_list_models_text_becomes_ids_and_names() {
        let text = "\u{1b}[2mAvailable models\u{1b}[0m\n\n\u{1b}[36mgpt-5\u{1b}[0m \u{1b}[2m- GPT-5\u{1b}[0m \u{1b}[2m(default)\u{1b}[0m\nsonnet-4-thinking - Sonnet 4 Thinking (current, default)\nauto\n\nTip: use --model <id>\n";
        assert_eq!(
            super::parse_cursor_models(text),
            vec![
                ("gpt-5".into(), "GPT-5".into()),
                ("sonnet-4-thinking".into(), "Sonnet 4 Thinking".into()),
                ("auto".into(), "auto".into()),
            ]
        );
        assert!(super::parse_cursor_models("No models available for this account.").is_empty());
    }

    #[test]
    fn cursor_list_models_handles_spinners_zero_width_spaces_and_bullets() {
        let text = "Loading models...\rAvailable models\n\n\
            grok-4.7-low-fast - Grok 4.7 Low Fast\u{200b}\u{200b}\n\
            claude-fable-5-thinking-high - Claude Fable 5 1M Thinking (NO ZDR)\n\
            \nTip: use --model <id>\n";
        assert_eq!(
            super::parse_cursor_models(text),
            vec![
                ("grok-4.7-low-fast".into(), "Grok 4.7 Low Fast".into()),
                (
                    "claude-fable-5-thinking-high".into(),
                    "Claude Fable 5 1M Thinking (NO ZDR)".into()
                ),
            ]
        );

        let bulleted = "\u{1b}]0;cursor\u{7}You are logged in with cursor.com.\n\nAvailable models:\n  - default\n  * grok-4.7 (default)\n  - grok-4.6\n";
        assert_eq!(
            super::parse_cursor_models(bulleted),
            vec![
                ("default".into(), "default".into()),
                ("grok-4.7".into(), "grok-4.7".into()),
                ("grok-4.6".into(), "grok-4.6".into()),
            ]
        );
    }

    #[test]
    fn large_cli_output_does_not_deadlock() {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-large-models-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let data = dir.join("models.txt");
        let mut body = String::from("Available models\n\n");
        let count = 1200;
        for index in 0..count {
            body.push_str(&format!(
                "model-{index:04} - Test Model {index:04} With A Long Description To Exceed Pipe Buffer\n"
            ));
        }
        assert!(body.len() > 64 * 1024);
        std::fs::write(&data, &body).unwrap();

        let script = if cfg!(windows) {
            let path = dir.join("agent.cmd");
            std::fs::write(
                &path,
                format!("@echo off\r\ntype \"{}\"\r\n", data.display()),
            )
            .unwrap();
            path
        } else {
            let path = dir.join("agent");
            std::fs::write(&path, format!("#!/bin/sh\ncat \"{}\"\n", data.display())).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = std::fs::metadata(&path).unwrap().permissions();
                perms.set_mode(0o755);
                std::fs::set_permissions(&path, perms).unwrap();
            }
            path
        };

        let output = super::run_cursor_models(&script).unwrap();
        let models = super::parse_cursor_models(&output.text());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(models.len(), count);
        assert_eq!(
            models.first().unwrap(),
            &(
                "model-0000".to_string(),
                "Test Model 0000 With A Long Description To Exceed Pipe Buffer".to_string()
            )
        );
        assert_eq!(
            models.last().unwrap(),
            &(
                "model-1199".to_string(),
                "Test Model 1199 With A Long Description To Exceed Pipe Buffer".to_string()
            )
        );
    }


    #[test]
    fn grok_build_looks_up_the_grok_cli() {
        let spec = super::SPECS
            .iter()
            .find(|spec| spec.agent == "grok-build")
            .unwrap();
        assert_eq!(spec.programs, &["grok"]);
        assert!(!spec.programs.contains(&"agent"));
        assert!(!spec.programs.contains(&"grok-build"));
        assert_eq!(super::missing_command(spec), "grok");
        assert_eq!(spec.login, Some("grok login"));
    }

    #[test]
    fn grok_candidates_include_the_home_install_and_local_bin() {
        let paths = grok_candidate_paths(Some(Path::new("C:/Users/me")));
        let text: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .collect();
        assert!(text.iter().any(|path| path.ends_with(".grok/bin/grok.exe")));
        assert!(text.iter().any(|path| path.ends_with(".grok/bin/grok")));
        assert!(text.iter().any(|path| path.ends_with(".local/bin/grok")));
        assert!(text.iter().any(|path| path.ends_with(".grok/bin/agent.exe")));
        assert!(path_is_grok(Path::new("C:/Users/me/.grok/bin/agent.exe")));
        assert!(!path_is_grok(Path::new(
            "C:/Users/me/AppData/Local/cursor-agent/agent.cmd"
        )));
    }

    #[test]
    fn cursor_cli_missing_message_names_agent() {
        let spec = super::SPECS
            .iter()
            .find(|spec| spec.agent == "cursor")
            .unwrap();
        assert_eq!(spec.programs[0], "agent");
        assert!(spec.programs.contains(&"agent"));
        assert!(spec.programs.contains(&"cursor-agent"));
        assert_eq!(super::missing_command(spec), "agent");
    }

    #[test]
    fn cursor_candidates_include_the_windows_install_and_local_bin() {
        let paths = cursor_candidate_paths(
            Some(Path::new("C:/Users/me/AppData/Local")),
            Some(Path::new("C:/Users/me")),
        );
        let text: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .collect();
        assert!(
            text.iter()
                .any(|path| path.ends_with("cursor-agent/agent.cmd"))
        );
        assert!(
            text.iter()
                .any(|path| path.ends_with("cursor-agent/cursor-agent.cmd"))
        );
        assert!(text.iter().any(|path| path.ends_with(".local/bin/agent")));
        assert!(
            text.iter()
                .any(|path| path.ends_with(".local/bin/cursor-agent"))
        );
    }

    #[test]
    fn cursor_worker_candidates_include_the_bundled_cli() {
        let root = std::env::temp_dir().join(format!(
            "ce-ade-cursor-worker-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let version = root
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("anysphere.cursor-agent-worker")
            .join("agent-cli")
            .join(".local")
            .join("share")
            .join("cursor-agent")
            .join("versions")
            .join("2026.12.04-3564be9");
        std::fs::create_dir_all(&version).unwrap();
        std::fs::write(version.join("cursor-agent.cmd"), "@echo off\r\n").unwrap();
        let paths = cursor_worker_candidate_paths(Some(&root), None);
        let _ = std::fs::remove_dir_all(&root);
        let text: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .collect();
        assert!(
            text.iter()
                .any(|path| path.ends_with("versions/2026.12.04-3564be9/cursor-agent.cmd")),
            "{text:?}"
        );
    }

    #[test]
    fn later_agent_shims_are_listed_beside_an_earlier_agent_exe() {
        let root = std::env::temp_dir().join(format!(
            "ce-ade-agent-lookup-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let first = root.join("other");
        let second = root.join("agent");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        if cfg!(windows) {
            std::fs::write(first.join("agent.exe"), "").unwrap();
            std::fs::write(second.join("agent.cmd"), "@echo off\r\n").unwrap();
        } else {
            std::fs::write(first.join("agent"), "").unwrap();
            std::fs::write(second.join("agent"), "").unwrap();
        }
        let mut found = Vec::new();
        for dir in [&first, &second] {
            for candidate in candidate_names(dir, "agent") {
                if candidate.is_file() {
                    found.push(candidate);
                }
            }
        }
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(found.len(), 2);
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

    #[cfg(windows)]
    #[test]
    fn slow_cmd_shim_version_is_still_read() {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-slow-cli-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join("agent.cmd");
        std::fs::write(
            &shim,
            "@echo off\r\nping -n 7 127.0.0.1 >nul\r\necho 2026.12.10-bbb5732\r\n",
        )
        .unwrap();
        let version = super::read_version(&shim);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(version.as_deref(), Some("2026.12.10-bbb5732"));
    }

    #[cfg(windows)]
    #[test]
    fn cursor_desktop_account_is_found_when_the_app_saved_one() {
        let Some(app_data) = std::env::var_os("APPDATA") else {
            return;
        };
        let db = std::path::PathBuf::from(app_data)
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("state.vscdb");
        if !db.is_file() {
            return;
        }
        let has_email = super::cursor_saved_email(&db).is_some();
        if !has_email {
            return;
        }
        assert!(
            super::cursor_desktop_account().is_some(),
            "Cursor saved an account email, but agent settings did not read it"
        );
    }

    #[cfg(windows)]
    #[test]
    fn grok_build_cli_is_detected_when_installed() {
        let Some(home) = super::home_dir() else {
            return;
        };
        let grok = home.join(".grok").join("bin").join("grok.exe");
        if !grok.is_file() {
            return;
        }
        let spec = super::SPECS
            .iter()
            .find(|spec| spec.agent == "grok-build")
            .unwrap();
        let Some((path, version)) = super::locate(spec) else {
            panic!("Grok Build is installed at {} but agent settings did not find it", grok.display());
        };
        assert!(
            !version.starts_with("20") || path.to_string_lossy().to_ascii_lowercase().contains("grok"),
            "found {} at {}, which does not look like Grok Build",
            version,
            path.display()
        );
        let auth = super::check_auth("grok-build");
        assert_ne!(
            auth.state,
            super::AuthState::Missing,
            "Grok Build is installed but agent settings reported it missing: {}",
            auth.detail
        );
        if let Some(cursor) = super::SPECS.iter().find(|spec| spec.agent == "cursor") {
            if let Some((cursor_path, _)) = super::locate(cursor) {
                assert!(
                    !super::path_is_grok(&cursor_path),
                    "Cursor detection picked Grok Build at {}",
                    cursor_path.display()
                );
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn cursor_cli_is_detected_when_installed() {
        let spec = super::SPECS
            .iter()
            .find(|spec| spec.agent == "cursor")
            .unwrap();
        let found = super::locate(spec);
        let standalone = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .is_some_and(|local| {
                ["cursor-agent", "agent"].into_iter().any(|folder| {
                    let dir = local.join(folder);
                    dir.join("agent.cmd").is_file() || dir.join("cursor-agent.cmd").is_file()
                })
            });
        let bundled = std::env::var_os("APPDATA")
            .map(std::path::PathBuf::from)
            .is_some_and(|app_data| {
                super::cursor_worker_candidate_paths(Some(&app_data), None)
                    .into_iter()
                    .any(|path| path.is_file())
            });
        let installed = standalone || bundled;
        if installed {
            let Some((path, version)) = found else {
                panic!("Cursor CLI is installed but agent settings did not find it");
            };
            assert!(
                version.starts_with("20"),
                "found {} at {}, which is not the Cursor CLI",
                version,
                path.display()
            );
            let auth = super::check_auth("cursor");
            assert_ne!(
                auth.state,
                super::AuthState::Missing,
                "Cursor CLI is installed but agent settings reported it missing: {}",
                auth.detail
            );
        } else if let Some((path, version)) = found {
            assert!(
                version.starts_with("20"),
                "found {} at {}, which is not the Cursor CLI",
                version,
                path.display()
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn installed_codex_shim_is_detected_when_present() {
        let Some(local) = std::env::var_os("LOCALAPPDATA") else {
            return;
        };
        let shim = std::path::PathBuf::from(local)
            .join("pnpm")
            .join("bin")
            .join("codex.CMD");
        if !shim.is_file() {
            return;
        }
        let spec = super::SPECS
            .iter()
            .find(|spec| spec.agent == "codex")
            .unwrap();
        let found = super::locate(spec);
        assert!(
            found.is_some(),
            "codex is installed at {} but agent settings did not find it",
            shim.display()
        );
    }

    #[cfg(windows)]
    #[test]
    fn cmd_shim_version_is_read_from_a_path_with_spaces() {
        let dir = std::env::temp_dir().join(format!(
            "ce ade cli {}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join("codex.CMD");
        std::fs::write(&shim, "@echo off\r\necho codex-cli 0.177.3\r\n").unwrap();
        let version = super::read_version(&shim);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(version.as_deref(), Some("0.177.3"));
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
