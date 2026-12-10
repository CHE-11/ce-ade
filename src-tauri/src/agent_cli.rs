use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const CACHE_TTL: Duration = Duration::from_secs(15 * 60);

/// Built-in acpx agents and the CLI a person installs for each one.
const SPECS: &[Spec] = &[
    Spec {
        agent: "codex",
        programs: &["codex"],
        npm: Some("@openai/codex"),
        cursor: false,
    },
    Spec {
        agent: "claude",
        programs: &["claude"],
        npm: Some("@anthropic-ai/claude-code"),
        cursor: false,
    },
    Spec {
        agent: "gemini",
        programs: &["gemini"],
        npm: Some("@google/gemini-cli"),
        cursor: false,
    },
    Spec {
        agent: "copilot",
        programs: &["copilot"],
        npm: Some("@github/copilot"),
        cursor: false,
    },
    Spec {
        agent: "cursor",
        programs: &["cursor-agent", "agent"],
        npm: None,
        cursor: true,
    },
    Spec {
        agent: "opencode",
        programs: &["opencode"],
        npm: Some("opencode-ai"),
        cursor: false,
    },
    Spec {
        agent: "pi",
        programs: &["pi"],
        npm: Some("@mariozechner/pi-coding-agent"),
        cursor: false,
    },
    Spec {
        agent: "openclaw",
        programs: &["openclaw"],
        npm: Some("openclaw"),
        cursor: false,
    },
];

struct Spec {
    agent: &'static str,
    programs: &'static [&'static str],
    npm: Option<&'static str>,
    cursor: bool,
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
        return Some(Found {
            agent: spec.agent.to_string(),
            installed,
            npm: spec.npm,
            cursor: spec.cursor,
        });
    }
    None
}

fn read_version(program: &Path) -> Option<String> {
    let mut command = version_command(program);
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
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < PROBE_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(40))
            }
            _ => {
                stop_tree(&mut child);
                return None;
            }
        }
    }
    let mut text = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut text);
    }
    if version_text(&text).is_none() {
        if let Some(mut stderr) = child.stderr.take() {
            let _ = stderr.read_to_string(&mut text);
        }
    }
    version_text(&text)
}

fn version_command(program: &Path) -> Command {
    let script = program
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if script {
        let mut command = Command::new("cmd.exe");
        command
            .arg("/d")
            .arg("/s")
            .arg("/c")
            .arg(format!("\"{}\" --version", program.display()));
        command
    } else {
        let mut command = Command::new(program);
        command.arg("--version");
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
    use super::{cursor_version_from_install, version_is_newer, version_text};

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
    fn cursor_install_script_carries_the_published_build() {
        let script = "DOWNLOAD_URL=\"https://downloads.cursor.com/lab/2026.12.04-3564be9/linux/x64/agent-cli-package.tar.gz\"";
        assert_eq!(
            cursor_version_from_install(script).as_deref(),
            Some("2026.12.04-3564be9")
        );
    }
}
