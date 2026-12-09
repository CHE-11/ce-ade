use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value as JsonValue;

use crate::app_settings::{self, SecurityCommand};
use crate::files;

/// Scripts folder used when the settings leave it blank: `~/.ce-ade/security`.
pub(crate) fn default_script_dir() -> String {
    crate::app_settings::default_settings_folder()
        .join("security")
        .display()
        .to_string()
}

const OSV_LOCKS: &[&str] = &[
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "Cargo.lock",
    "poetry.lock",
    "uv.lock",
    "pom.xml",
    "gradle.lockfile",
    "packages.lock.json",
];

const PYTHON_FILES: &[&str] = &[
    "requirements.txt",
    "pyproject.toml",
    "Pipfile",
    "poetry.lock",
    "uv.lock",
];

const NAMED_FILES: &[&str] = &[
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "yarn.lock",
    ".yarnrc.yml",
    "Cargo.toml",
    "Cargo.lock",
    "deny.toml",
    "requirements.txt",
    "pyproject.toml",
    "Pipfile",
    "poetry.lock",
    "uv.lock",
    "go.mod",
    "composer.json",
    "composer.lock",
    "Gemfile.lock",
    "pom.xml",
    "gradle.lockfile",
    "packages.lock.json",
];

enum When {
    Any(&'static [&'static str]),
    Always,
    Dotnet,
    Python,
    Yarn,
    Osv,
    Manifest,
    CargoAdvisories,
    DenyFile,
}

struct Scanner {
    id: &'static str,
    group: &'static str,
    label: &'static str,
    honors_severity: bool,
    when: When,
}

const SCANNERS: &[Scanner] = &[
    Scanner {
        id: "npm-audit",
        group: "Node",
        label: "npm audit",
        honors_severity: true,
        when: When::Any(&["package.json", "package-lock.json"]),
    },
    Scanner {
        id: "pnpm-audit",
        group: "Node",
        label: "pnpm audit",
        honors_severity: true,
        when: When::Any(&["pnpm-lock.yaml", "pnpm-workspace.yaml"]),
    },
    Scanner {
        id: "yarn-audit",
        group: "Node",
        label: "yarn audit",
        honors_severity: true,
        when: When::Yarn,
    },
    Scanner {
        id: "cargo-audit",
        group: "Rust",
        label: "cargo audit",
        honors_severity: false,
        when: When::Any(&["Cargo.toml"]),
    },
    Scanner {
        id: "cargo-deny-advisories",
        group: "Rust",
        label: "Deny advisories",
        honors_severity: false,
        when: When::CargoAdvisories,
    },
    Scanner {
        id: "cargo-deny-bans",
        group: "Rust",
        label: "Deny bans",
        honors_severity: false,
        when: When::DenyFile,
    },
    Scanner {
        id: "cargo-deny-licenses",
        group: "Rust",
        label: "Deny licenses",
        honors_severity: false,
        when: When::DenyFile,
    },
    Scanner {
        id: "cargo-deny-sources",
        group: "Rust",
        label: "Deny sources",
        honors_severity: false,
        when: When::DenyFile,
    },
    Scanner {
        id: "pip-audit",
        group: "Python",
        label: "pip-audit",
        honors_severity: false,
        when: When::Python,
    },
    Scanner {
        id: "govulncheck",
        group: "Go",
        label: "govulncheck",
        honors_severity: false,
        when: When::Any(&["go.mod"]),
    },
    Scanner {
        id: "composer-audit",
        group: "PHP",
        label: "composer audit",
        honors_severity: false,
        when: When::Any(&["composer.json", "composer.lock"]),
    },
    Scanner {
        id: "bundler-audit",
        group: "Ruby",
        label: "bundler-audit",
        honors_severity: false,
        when: When::Any(&["Gemfile.lock"]),
    },
    Scanner {
        id: "dotnet-vulnerable",
        group: ".NET",
        label: "Vulnerable packages",
        honors_severity: false,
        when: When::Dotnet,
    },
    Scanner {
        id: "osv-scanner",
        group: "OSV",
        label: "OSV Scanner",
        honors_severity: false,
        when: When::Osv,
    },
    Scanner {
        id: "snyk-test",
        group: "Snyk",
        label: "Dependency test",
        honors_severity: true,
        when: When::Manifest,
    },
    Scanner {
        id: "snyk-code",
        group: "Snyk",
        label: "Code test",
        honors_severity: true,
        when: When::Always,
    },
    Scanner {
        id: "snyk-auth",
        group: "Snyk",
        label: "Sign in",
        honors_severity: false,
        when: When::Always,
    },
];

#[derive(Clone, Debug)]
pub struct SecurityPrefs {
    pub disabled: Vec<String>,
    pub match_only: bool,
    pub severity: String,
    pub script_dir: String,
    pub commands: Vec<SecurityCommand>,
}

impl Default for SecurityPrefs {
    fn default() -> Self {
        Self {
            disabled: Vec::new(),
            match_only: true,
            severity: "low".to_string(),
            script_dir: String::new(),
            commands: Vec::new(),
        }
    }
}

impl SecurityPrefs {
    pub fn from_settings(settings: &app_settings::AppSettings) -> Self {
        Self {
            disabled: settings.security_disabled.clone(),
            match_only: settings.security_match_only,
            severity: settings.security_severity.clone(),
            script_dir: if settings.security_script_dir.trim().is_empty() {
                default_script_dir()
            } else {
                settings.security_script_dir.clone()
            },
            commands: settings.security_commands.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItem {
    pub id: String,
    pub group: String,
    pub label: String,
    pub honors_severity: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityAction {
    pub id: String,
    pub group: String,
    pub label: String,
    pub command: String,
    pub matched: bool,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityPlan {
    pub manifests: Vec<String>,
    pub actions: Vec<SecurityAction>,
    pub match_only: bool,
    pub severity: String,
}

pub(crate) fn known_scanner(id: &str) -> bool {
    SCANNERS.iter().any(|scanner| scanner.id == id)
}

pub fn catalog() -> Vec<CatalogItem> {
    SCANNERS
        .iter()
        .map(|scanner| CatalogItem {
            id: scanner.id.to_string(),
            group: scanner.group.to_string(),
            label: scanner.label.to_string(),
            honors_severity: scanner.honors_severity,
        })
        .collect()
}

pub fn plan(repo: &Path, prefs: &SecurityPrefs) -> Result<SecurityPlan, String> {
    let repo = existing_directory(repo)?;
    let detected = detect(&repo);
    let severity = normalize_severity(&prefs.severity);
    let mut actions = Vec::new();
    for scanner in SCANNERS {
        if prefs.disabled.iter().any(|id| id == scanner.id) {
            continue;
        }
        let matched = scanner_matches(scanner, &detected);
        if prefs.match_only && !matched {
            continue;
        }
        actions.push(SecurityAction {
            id: scanner.id.to_string(),
            group: scanner.group.to_string(),
            label: scanner.label.to_string(),
            command: builtin_command(&repo, scanner.id, &severity, &detected),
            matched,
            kind: "builtin".to_string(),
        });
    }
    for script in files::security_folder_actions(Path::new(prefs.script_dir.trim())) {
        actions.push(SecurityAction {
            id: script.id.to_string(),
            group: "Scripts".to_string(),
            label: script.label.to_string(),
            command: script.command,
            matched: true,
            kind: "script".to_string(),
        });
    }
    for command in &prefs.commands {
        actions.push(SecurityAction {
            id: command.id.clone(),
            group: "Custom".to_string(),
            label: command.label.clone(),
            command: command.command.clone(),
            matched: true,
            kind: "custom".to_string(),
        });
    }
    Ok(SecurityPlan {
        manifests: detected,
        actions,
        match_only: prefs.match_only,
        severity,
    })
}

/// The line typed into the open terminal. The id is looked up again so the webview cannot submit its own command.
pub fn terminal_line(repo: &Path, id: &str, prefs: &SecurityPrefs) -> Result<String, String> {
    let repo = existing_directory(repo)?;
    let id = id.trim();
    if known_scanner(id) {
        if prefs.disabled.iter().any(|disabled| disabled == id) {
            return Err("That security scanner is turned off.".into());
        }
        let detected = detect(&repo);
        return Ok(builtin_command(
            &repo,
            id,
            &normalize_severity(&prefs.severity),
            &detected,
        ));
    }
    if id.starts_with("custom-") {
        return prefs
            .commands
            .iter()
            .find(|command| command.id == id)
            .map(|command| command.command.clone())
            .ok_or_else(|| "Unknown security scanner.".into());
    }
    if files::is_security_script(id) {
        let dir = prefs.script_dir.trim();
        if dir.is_empty() {
            return Err("Security script folder is not set.".into());
        }
        return files::security_terminal_line(&repo, Path::new(dir), id);
    }
    Err("Unknown security scanner.".into())
}

fn existing_directory(repo: &Path) -> Result<PathBuf, String> {
    if repo.is_dir() {
        Ok(files::display_path(repo))
    } else {
        Err(format!("Folder does not exist: {}", repo.display()))
    }
}

fn detect(repo: &Path) -> Vec<String> {
    let mut names = Vec::new();
    for name in NAMED_FILES {
        if repo.join(name).is_file() {
            names.push((*name).to_string());
        }
    }
    if let Ok(entries) = fs::read_dir(repo) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if is_dotnet_name(name) {
                names.push(name.to_string());
            }
        }
    }
    names.sort();
    names.dedup();
    names
}

fn scanner_matches(scanner: &Scanner, detected: &[String]) -> bool {
    match scanner.when {
        When::Always => true,
        When::Any(names) => names.iter().any(|name| has(detected, name)),
        When::Dotnet => detected.iter().any(|name| is_dotnet_name(name)),
        When::Python => PYTHON_FILES.iter().any(|name| has(detected, name)),
        When::Yarn => has(detected, "yarn.lock"),
        When::Osv => OSV_LOCKS.iter().any(|name| has(detected, name)),
        When::Manifest => dependency_manifest(detected),
        When::CargoAdvisories => has(detected, "Cargo.toml") || has(detected, "deny.toml"),
        When::DenyFile => has(detected, "deny.toml"),
    }
}

fn dependency_manifest(detected: &[String]) -> bool {
    const NAMES: &[&str] = &[
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "yarn.lock",
        "Cargo.toml",
        "requirements.txt",
        "pyproject.toml",
        "Pipfile",
        "poetry.lock",
        "uv.lock",
        "go.mod",
        "composer.json",
        "composer.lock",
        "Gemfile.lock",
        "pom.xml",
        "gradle.lockfile",
        "packages.lock.json",
    ];
    NAMES.iter().any(|name| has(detected, name)) || detected.iter().any(|name| is_dotnet_name(name))
}

fn has(detected: &[String], name: &str) -> bool {
    detected.iter().any(|found| found == name)
}

fn is_dotnet_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".sln") || lower.ends_with(".csproj") || lower.ends_with(".fsproj")
}

fn builtin_command(repo: &Path, id: &str, severity: &str, detected: &[String]) -> String {
    let audit = audit_level(severity);
    let snyk = snyk_level(severity);
    match id {
        "npm-audit" => format!("npm audit --audit-level={audit}"),
        "pnpm-audit" => format!("pnpm audit --audit-level={audit}"),
        "yarn-audit" => {
            if yarn_berry(repo, detected) {
                format!("yarn npm audit --severity {audit}")
            } else {
                format!("yarn audit --level {audit}")
            }
        }
        "cargo-audit" => "cargo audit".to_string(),
        "cargo-deny-advisories" => "cargo deny check advisories".to_string(),
        "cargo-deny-bans" => "cargo deny check bans".to_string(),
        "cargo-deny-licenses" => "cargo deny check licenses".to_string(),
        "cargo-deny-sources" => "cargo deny check sources".to_string(),
        "pip-audit" => pip_command(detected),
        "govulncheck" => "govulncheck ./...".to_string(),
        "composer-audit" => "composer audit".to_string(),
        "bundler-audit" => "bundle-audit check".to_string(),
        "dotnet-vulnerable" => "dotnet list package --vulnerable --include-transitive".to_string(),
        "osv-scanner" => osv_command(repo, detected),
        "snyk-test" => format!("snyk test --severity-threshold={snyk}"),
        "snyk-code" => format!("snyk code test --severity-threshold={snyk}"),
        "snyk-auth" => "snyk auth".to_string(),
        _ => String::new(),
    }
}

fn normalize_severity(value: &str) -> String {
    match value.trim() {
        "medium" => "medium".to_string(),
        "high" => "high".to_string(),
        "critical" => "critical".to_string(),
        _ => "low".to_string(),
    }
}

fn audit_level(severity: &str) -> &'static str {
    match severity {
        "medium" => "moderate",
        "high" => "high",
        "critical" => "critical",
        _ => "low",
    }
}

fn snyk_level(severity: &str) -> &'static str {
    match severity {
        "medium" => "medium",
        "high" => "high",
        "critical" => "critical",
        _ => "low",
    }
}

fn yarn_berry(repo: &Path, detected: &[String]) -> bool {
    if has(detected, ".yarnrc.yml") {
        return true;
    }
    let Ok(text) = fs::read_to_string(repo.join("package.json")) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<JsonValue>(&text) else {
        return false;
    };
    let Some(manager) = value.get("packageManager").and_then(|item| item.as_str()) else {
        return false;
    };
    let Some(rest) = manager.trim().strip_prefix("yarn@") else {
        return false;
    };
    rest.split(['.', '+', '-'])
        .next()
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= 2)
}

fn pip_command(detected: &[String]) -> String {
    let requirements = has(detected, "requirements.txt");
    let others = PYTHON_FILES
        .iter()
        .filter(|name| **name != "requirements.txt")
        .any(|name| has(detected, name));
    if requirements && !others {
        format!("pip-audit -r {}", quote_shell("requirements.txt"))
    } else {
        "pip-audit".to_string()
    }
}

fn osv_command(repo: &Path, detected: &[String]) -> String {
    let mut command = String::from("osv-scanner scan source");
    let mut any = false;
    for name in OSV_LOCKS {
        if !has(detected, name) {
            continue;
        }
        any = true;
        let path = files::display_path(&repo.join(name));
        command.push_str(" --lockfile ");
        command.push_str(&quote_shell(&path.to_string_lossy()));
    }
    if !any {
        return "osv-scanner scan source".to_string();
    }
    command
}

fn quote_shell(value: &str) -> String {
    #[cfg(windows)]
    {
        format!("'{}'", value.replace('\'', "''"))
    }
    #[cfg(not(windows))]
    {
        format!("'{}'", value.replace('\'', r"'\''"))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{SCANNERS, SecurityPrefs, catalog, detect, plan, quote_shell, terminal_line};
    use crate::app_settings::SecurityCommand;
    use crate::files;

    fn scratch(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ce-ade-{name}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(dir: &std::path::Path, name: &str) {
        fs::write(dir.join(name), b"{}").unwrap();
    }

    fn action<'a>(plan: &'a super::SecurityPlan, id: &str) -> Option<&'a super::SecurityAction> {
        plan.actions.iter().find(|action| action.id == id)
    }

    #[test]
    fn catalog_marks_which_scanners_honor_severity() {
        let items = catalog();
        assert!(
            items
                .iter()
                .any(|item| item.id == "npm-audit" && item.honors_severity)
        );
        assert!(
            items
                .iter()
                .any(|item| item.id == "snyk-code" && item.honors_severity)
        );
        assert!(
            items
                .iter()
                .any(|item| item.id == "cargo-audit" && !item.honors_severity)
        );
        assert!(
            items
                .iter()
                .any(|item| item.id == "osv-scanner" && !item.honors_severity)
        );
        assert_eq!(items.len(), SCANNERS.len());
    }

    #[test]
    fn node_repo_shows_matching_scanners_and_maps_medium_to_moderate() {
        let repo = scratch("security-node");
        touch(&repo, "package.json");
        touch(&repo, "pnpm-lock.yaml");
        let mut prefs = SecurityPrefs::default();
        prefs.severity = "medium".into();
        let shown = plan(&repo, &prefs).unwrap();
        assert!(shown.manifests.iter().any(|name| name == "package.json"));
        assert!(shown.manifests.iter().any(|name| name == "pnpm-lock.yaml"));
        assert_eq!(
            action(&shown, "npm-audit").unwrap().command,
            "npm audit --audit-level=moderate"
        );
        assert!(action(&shown, "pnpm-audit").unwrap().matched);
        assert!(
            action(&shown, "snyk-test")
                .unwrap()
                .command
                .contains("--severity-threshold=medium")
        );
        assert!(action(&shown, "snyk-code").unwrap().matched);
        assert!(action(&shown, "snyk-auth").is_some());
        assert!(action(&shown, "cargo-audit").is_none());

        prefs.disabled = vec!["npm-audit".into()];
        let hidden = plan(&repo, &prefs).unwrap();
        assert!(action(&hidden, "npm-audit").is_none());
        assert!(action(&hidden, "pnpm-audit").is_some());

        prefs.disabled.clear();
        prefs.match_only = false;
        let all = plan(&repo, &prefs).unwrap();
        let cargo = action(&all, "cargo-audit").unwrap();
        assert!(!cargo.matched);
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn yarn_berry_and_classic_use_different_commands() {
        let berry = scratch("security-yarn-berry");
        fs::write(
            berry.join("package.json"),
            br#"{"packageManager":"yarn@4.1.0"}"#,
        )
        .unwrap();
        touch(&berry, "yarn.lock");
        let berry_plan = plan(&berry, &SecurityPrefs::default()).unwrap();
        assert_eq!(
            action(&berry_plan, "yarn-audit").unwrap().command,
            "yarn npm audit --severity low"
        );

        let classic = scratch("security-yarn-classic");
        touch(&classic, "yarn.lock");
        let mut prefs = SecurityPrefs::default();
        prefs.severity = "medium".into();
        let classic_plan = plan(&classic, &prefs).unwrap();
        assert_eq!(
            action(&classic_plan, "yarn-audit").unwrap().command,
            "yarn audit --level moderate"
        );
        let _ = fs::remove_dir_all(&berry);
        let _ = fs::remove_dir_all(&classic);
    }

    #[test]
    fn python_requirements_file_is_passed_when_it_is_the_only_manifest() {
        let only = scratch("security-pip");
        touch(&only, "requirements.txt");
        let shown = plan(&only, &SecurityPrefs::default()).unwrap();
        assert_eq!(
            action(&shown, "pip-audit").unwrap().command,
            format!("pip-audit -r {}", quote_shell("requirements.txt"))
        );

        touch(&only, "pyproject.toml");
        let both = plan(&only, &SecurityPrefs::default()).unwrap();
        assert_eq!(action(&both, "pip-audit").unwrap().command, "pip-audit");
        let _ = fs::remove_dir_all(&only);
    }

    #[test]
    fn cargo_advisories_show_without_deny_toml_and_dotnet_is_detected() {
        let rust = scratch("security-rust");
        touch(&rust, "Cargo.toml");
        let shown = plan(&rust, &SecurityPrefs::default()).unwrap();
        assert!(action(&shown, "cargo-deny-advisories").unwrap().matched);
        assert!(action(&shown, "cargo-deny-bans").is_none());
        assert_eq!(
            action(&shown, "cargo-audit").unwrap().command,
            "cargo audit"
        );

        let dotnet = scratch("security-dotnet");
        touch(&dotnet, "App.csproj");
        let shown = plan(&dotnet, &SecurityPrefs::default()).unwrap();
        assert!(shown.manifests.iter().any(|name| name == "App.csproj"));
        assert_eq!(
            action(&shown, "dotnet-vulnerable").unwrap().command,
            "dotnet list package --vulnerable --include-transitive"
        );
        let _ = fs::remove_dir_all(&rust);
        let _ = fs::remove_dir_all(&dotnet);
    }

    #[test]
    fn osv_quotes_a_lockfile_path_that_contains_a_space() {
        let root = scratch("security-osv");
        let repo = root.join("My Repo");
        fs::create_dir_all(&repo).unwrap();
        touch(&repo, "package-lock.json");
        let shown = plan(&repo, &SecurityPrefs::default()).unwrap();
        let path = files::display_path(&repo.join("package-lock.json"));
        let quoted = quote_shell(&path.to_string_lossy());
        let command = &action(&shown, "osv-scanner").unwrap().command;
        assert!(
            command.contains(&format!("--lockfile {quoted}")),
            "{command}"
        );
        assert!(quoted.contains(' '));
        assert_eq!(detect(&repo), vec!["package-lock.json".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn terminal_line_rejects_unknown_and_unsaved_commands() {
        let repo = scratch("security-run");
        let prefs = SecurityPrefs::default();
        assert!(terminal_line(&repo, "calc.exe", &prefs).is_err());
        assert!(terminal_line(&repo, "npm audit; calc", &prefs).is_err());
        assert!(
            terminal_line(&repo, "custom-11111111-1111-1111-1111-111111111111", &prefs).is_err()
        );

        touch(&repo, "package.json");
        let mut disabled = SecurityPrefs::default();
        disabled.disabled = vec!["npm-audit".into()];
        assert!(terminal_line(&repo, "npm-audit", &disabled).is_err());

        let mut saved = SecurityPrefs::default();
        saved.commands = vec![SecurityCommand {
            id: "custom-11111111-1111-1111-1111-111111111111".into(),
            label: "Echo".into(),
            command: "Write-Output hi".into(),
        }];
        assert_eq!(
            terminal_line(&repo, "custom-11111111-1111-1111-1111-111111111111", &saved).unwrap(),
            "Write-Output hi"
        );
        assert_eq!(
            terminal_line(&repo, "npm-audit", &saved).unwrap(),
            "npm audit --audit-level=low"
        );
        assert!(terminal_line(&repo, "snyk-monitor", &saved).is_err());
        let _ = fs::remove_dir_all(&repo);
    }
}
