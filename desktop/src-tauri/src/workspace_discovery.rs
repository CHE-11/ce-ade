//! AI-free workspace configuration discovery, task normalization, and `ade.json` schema support.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_CONFIG_BYTES: u64 = 512 * 1024;
const MAX_TASKS: usize = 80;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePackage {
    pub name: String,
    pub path: String,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdeHooksConfig {
    pub before_turn_complete: Vec<String>,
    pub configured: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdeValidationConfig {
    pub max_retries: u32,
    pub timeout_secs: u64,
    pub auto_fix: bool,
}

impl Default for AdeValidationConfig {
    fn default() -> Self {
        Self {
            max_retries: 2,
            timeout_secs: 120,
            auto_fix: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredTask {
    pub id: String,
    pub name: String,
    pub command: String,
    pub cwd: String,
    pub source: String,
    pub category: String,
    pub persistent: bool,
    pub singleton: bool,
    pub file_patterns: Vec<String>,
    pub in_before_turn_complete: bool,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProfile {
    pub root: String,
    pub package_manager: Option<String>,
    pub frameworks: Vec<String>,
    pub packages: Vec<WorkspacePackage>,
    pub tasks: Vec<DiscoveredTask>,
    pub hooks: AdeHooksConfig,
    pub validation: AdeValidationConfig,
    pub rule_files: Vec<String>,
    pub config_file: Option<String>,
    /// Project task definitions selected for this scan, relative to the root.
    #[serde(default)]
    pub task_config_file: Option<String>,
    pub warnings: Vec<String>,
}

pub fn discover(project: &str) -> Result<WorkspaceProfile, String> {
    let root_path = PathBuf::from(project);
    if !root_path.is_dir() {
        return Err(format!("Folder does not exist: {}", root_path.display()));
    }
    let root = crate::files::display_path(&root_path);
    let mut warnings = Vec::new();

    let package_manager = detect_package_manager(&root);
    let packages = discover_packages(&root);
    let frameworks = detect_frameworks(&root, &packages);
    let rule_files = discover_rule_files(&root);

    let mut tasks: Vec<DiscoveredTask> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();

    let files = crate::project_ade::load(project)?;
    let yaml_file = files.task_config_file;
    if let Some(file) = &yaml_file {
        if let Some(error) = files.tasks_error {
            warnings.push(error.replace(".ce-ade/tasks.yml", file));
        }
        warnings.extend(files.tasks_warnings);
        for task in files.tasks {
            if task.command.trim().is_empty() {
                continue;
            }
            let key = task.name.to_ascii_lowercase();
            if !seen_names.insert(key) {
                continue;
            }
            let evidence = format!("{} {}", task.command, task.detail).trim().to_owned();
            let persistent = task.is_background;
            let category = categorize_task(&task.name, &evidence, &task.group, persistent);
            let mut file_patterns = infer_file_patterns(&task.name, &evidence);
            if file_patterns.is_empty() {
                let cwd = Path::new(&task.cwd);
                if cwd.join("Cargo.toml").is_file() {
                    file_patterns = infer_file_patterns("", "cargo");
                } else if cwd.join("tsconfig.json").is_file() {
                    file_patterns = infer_file_patterns("", "tsc");
                } else if cwd.join("pyproject.toml").is_file() {
                    file_patterns.push("*.py".into());
                }
            }
            tasks.push(DiscoveredTask {
                id: slug_id("ce-ade", &task.name),
                name: task.name,
                command: task.command,
                cwd: task.cwd,
                source: "ce-ade".into(),
                category,
                persistent,
                singleton: persistent,
                file_patterns,
                in_before_turn_complete: false,
                detail: task.detail,
            });
        }
    }

    // 2. `.ce-ade/ade.json` or `ade.json`
    let (config_file, ade_doc) = load_ade_config(&root, &mut warnings);
    let mut validation = AdeValidationConfig::default();
    let mut configured_hooks: Option<Vec<String>> = None;

    if let Some(doc) = ade_doc {
        if let Some(val) = doc.get("validation").and_then(Value::as_object) {
            if let Some(retries) = val.get("maxRetries").and_then(Value::as_u64) {
                validation.max_retries = retries.min(10) as u32;
            }
            if let Some(timeout) = val.get("timeoutSecs").and_then(Value::as_u64) {
                validation.timeout_secs = timeout.clamp(5, 900);
            }
            if let Some(auto_fix) = val.get("autoFix").and_then(Value::as_bool) {
                validation.auto_fix = auto_fix;
            }
        }
        if let Some(hooks) = doc.get("hooks").and_then(Value::as_object) {
            if let Some(arr) = hooks.get("beforeTurnComplete").and_then(Value::as_array) {
                let list: Vec<String> = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                configured_hooks = Some(list);
            }
        }
        if let Some(task_map) = doc.get("tasks").and_then(Value::as_object).filter(|_| yaml_file.is_none()) {
            for (name, spec) in task_map {
                if tasks.len() >= MAX_TASKS {
                    break;
                }
                let trimmed = name.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let parsed = parse_ade_task(&root, trimmed, spec);
                let Some(item) = parsed else {
                    warnings.push(format!("ade.json task \"{trimmed}\" is missing a command."));
                    continue;
                };
                if item.timeout_secs_override.is_some() {
                    // preserved in command/detail context if needed; validation config holds default
                }
                let key = trimmed.to_ascii_lowercase();
                if !seen_names.insert(key) {
                    continue;
                }
                tasks.push(item.task);
            }
        }
    }

    // 3. `.vscode/tasks.json`
    load_vscode_tasks(&root, &mut tasks, &mut seen_names, &mut warnings);

    // 4. `package.json` scripts (root + node workspace packages)
    let pm = package_manager.as_deref().unwrap_or("npm");
    load_package_scripts(&root, "", pm, &mut tasks, &mut seen_names);
    for pkg in &packages {
        if pkg.kind == "node" && !pkg.path.is_empty() && pkg.path != "." {
            load_package_scripts(&root, &pkg.path, pm, &mut tasks, &mut seen_names);
        }
    }

    // 5. Cargo manifests at the root and in Tauri packages
    load_cargo_tasks(&root, &packages, &mut tasks, &mut seen_names);

    // Resolve `hooks.beforeTurnComplete`
    let hooks = if yaml_file.is_some() {
        AdeHooksConfig { before_turn_complete: vec![], configured: false }
    } else {
        resolve_hooks(&mut tasks, configured_hooks, &mut warnings)
    };

    Ok(WorkspaceProfile {
        root: root.display().to_string(),
        package_manager,
        frameworks,
        packages,
        tasks,
        hooks,
        validation,
        rule_files,
        task_config_file: yaml_file,
        config_file,
        warnings,
    })
}

struct ParsedAdeTask {
    task: DiscoveredTask,
    timeout_secs_override: Option<u64>,
}

fn parse_ade_task(root: &Path, name: &str, spec: &Value) -> Option<ParsedAdeTask> {
    match spec {
        Value::String(cmd) => {
            let command = cmd.trim().to_string();
            if command.is_empty() {
                return None;
            }
            let persistent = looks_persistent(name, &command);
            let category = categorize_task(name, &command, "", persistent);
            let file_patterns = infer_file_patterns(name, &command);
            Some(ParsedAdeTask {
                task: DiscoveredTask {
                    id: slug_id("ade", name),
                    name: name.to_string(),
                    command,
                    cwd: root.display().to_string(),
                    source: "ade.json".into(),
                    category,
                    persistent,
                    singleton: persistent,
                    file_patterns,
                    in_before_turn_complete: false,
                    detail: String::new(),
                },
                timeout_secs_override: None,
            })
        }
        Value::Object(obj) => {
            let command = obj
                .get("command")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            if command.is_empty() {
                return None;
            }
            let cwd = resolve_cwd(root, obj.get("cwd").and_then(Value::as_str));
            let persistent = obj
                .get("persistent")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| looks_persistent(name, &command));
            let singleton = obj
                .get("singleton")
                .and_then(Value::as_bool)
                .unwrap_or(persistent);
            let category = obj
                .get("category")
                .and_then(Value::as_str)
                .map(|c| c.trim().to_ascii_lowercase())
                .filter(|c| matches!(c.as_str(), "dev" | "validate" | "test" | "build" | "other"))
                .unwrap_or_else(|| categorize_task(name, &command, "", persistent));
            let file_patterns = obj
                .get("filePatterns")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_else(|| infer_file_patterns(name, &command));
            let detail = obj
                .get("detail")
                .and_then(Value::as_str)
                .map(|s| s.trim().chars().take(200).collect())
                .unwrap_or_default();
            let timeout_secs_override = obj.get("timeoutSecs").and_then(Value::as_u64);
            Some(ParsedAdeTask {
                task: DiscoveredTask {
                    id: slug_id("ade", name),
                    name: name.to_string(),
                    command,
                    cwd,
                    source: "ade.json".into(),
                    category,
                    persistent,
                    singleton,
                    file_patterns,
                    in_before_turn_complete: false,
                    detail,
                },
                timeout_secs_override,
            })
        }
        _ => None,
    }
}

// Even an empty YAML file takes precedence over legacy tasks and hooks.
pub(crate) fn has_legacy_tasks(root: &Path) -> bool {
    let path = root.join("ade.json");
    path.is_file() && read_limited(&path)
        .and_then(|text| crate::project_identity::parse(&text))
        .map_or(true, |doc| doc.get("tasks").is_some() || doc.get("hooks").is_some())
}

fn load_ade_config(root: &Path, warnings: &mut Vec<String>) -> (Option<String>, Option<Value>) {
    let candidates = [
        (".ce-ade/ade.json", root.join(".ce-ade").join("ade.json")),
        ("ade.json", root.join("ade.json")),
    ];
    for (rel, path) in candidates {
        if !path.is_file() {
            continue;
        }
        match read_limited(&path) {
            Ok(text) => match crate::project_identity::parse(&text) {
                Ok(val) if val.is_object() => {
                    if val.get("project_id").is_some() && val.as_object().unwrap().len() == 1
                        && rel.starts_with(".ce-ade/") && root.join("ade.json").is_file() {
                        continue;
                    }
                    return (Some(rel.to_string()), Some(val));
                }
                Ok(_) => warnings.push(format!("{rel} must be a JSON object.")),
                Err(error) => warnings.push(format!("{rel}: {error}")),
            },
            Err(error) => warnings.push(format!("{rel}: {error}")),
        }
        return (Some(rel.to_string()), None);
    }
    (None, None)
}

fn load_vscode_tasks(
    root: &Path,
    tasks: &mut Vec<DiscoveredTask>,
    seen_names: &mut HashSet<String>,
    warnings: &mut Vec<String>,
) {
    let path = root.join(".vscode").join("tasks.json");
    if !path.is_file() {
        return;
    }
    let Ok(raw) = read_limited(&path) else {
        return;
    };
    let stripped = strip_json_comments(&raw);
    let Ok(val) = serde_json::from_str::<Value>(&stripped) else {
        warnings.push("Could not parse .vscode/tasks.json.".into());
        return;
    };
    let Some(items) = val.get("tasks").and_then(Value::as_array) else {
        return;
    };
    for item in items {
        if tasks.len() >= MAX_TASKS {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let label = obj
            .get("label")
            .and_then(Value::as_str)
            .or_else(|| obj.get("taskName").and_then(Value::as_str))
            .unwrap_or("")
            .trim();
        let cmd = obj.get("command").and_then(Value::as_str).unwrap_or("").trim();
        if label.is_empty() || cmd.is_empty() {
            continue;
        }
        let args = obj
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(quote_if_needed)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let full_cmd = if args.is_empty() {
            cmd.to_string()
        } else {
            format!("{cmd} {}", args.join(" "))
        };
        let full_cmd = substitute_vars(root, &full_cmd);
        let cwd_raw = obj
            .get("options")
            .and_then(Value::as_object)
            .and_then(|o| o.get("cwd"))
            .and_then(Value::as_str)
            .map(|s| substitute_vars(root, s));
        let cwd = resolve_cwd(root, cwd_raw.as_deref());
        if !seen_names.insert(label.to_ascii_lowercase()) {
            continue;
        }
        let persistent = obj.get("isBackground").and_then(Value::as_bool)
            .unwrap_or_else(|| looks_persistent(label, &full_cmd));
        let group = match obj.get("group") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Object(m)) => m.get("kind").and_then(Value::as_str).unwrap_or("").to_string(),
            _ => String::new(),
        };
        let category = categorize_task(label, &full_cmd, &group, persistent);
        let file_patterns = infer_file_patterns(label, &full_cmd);
        let detail = obj
            .get("detail")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        tasks.push(DiscoveredTask {
            id: slug_id("vscode", label),
            name: label.to_string(),
            command: full_cmd,
            cwd,
            source: "vscode".into(),
            category,
            persistent,
            singleton: persistent,
            file_patterns,
            in_before_turn_complete: false,
            detail,
        });
    }
}

fn load_package_scripts(
    root: &Path,
    rel_pkg: &str,
    pm: &str,
    tasks: &mut Vec<DiscoveredTask>,
    seen_names: &mut HashSet<String>,
) {
    let pkg_dir = if rel_pkg.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel_pkg)
    };
    let pkg_json = pkg_dir.join("package.json");
    if !pkg_json.is_file() {
        return;
    }
    let Ok(raw) = read_limited(&pkg_json) else {
        return;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let Some(scripts) = val.get("scripts").and_then(Value::as_object) else {
        return;
    };
    let prefix = if rel_pkg.is_empty() {
        String::new()
    } else {
        format!("{rel_pkg}:")
    };
    for (script_name, script_val) in scripts {
        if tasks.len() >= MAX_TASKS {
            break;
        }
        let Some(script_body) = script_val.as_str() else {
            continue;
        };
        let script_body = script_body.trim();
        if script_body.is_empty() {
            continue;
        }
        if (script_name.starts_with("pre") || script_name.starts_with("post"))
            && scripts.contains_key(&script_name[if script_name.starts_with("pre") { 3 } else { 4 }..])
        {
            continue;
        }
        let display_name = format!("{prefix}{script_name}");
        let command = match pm {
            "pnpm" => format!("pnpm {script_name}"),
            "yarn" => format!("yarn {script_name}"),
            "bun" => format!("bun run {script_name}"),
            _ => format!("npm run {script_name}"),
        };
        if !seen_names.insert(display_name.to_ascii_lowercase()) {
            continue;
        }
        let persistent = looks_persistent(script_name, script_body);
        let category = categorize_task(script_name, script_body, "", persistent);
        let file_patterns = infer_file_patterns(script_name, script_body);
        tasks.push(DiscoveredTask {
            id: slug_id("pkg", &display_name),
            name: display_name,
            command,
            cwd: crate::files::display_path(&pkg_dir).display().to_string(),
            source: "package.json".into(),
            category,
            persistent,
            singleton: persistent,
            file_patterns,
            in_before_turn_complete: false,
            detail: script_body.chars().take(160).collect(),
        });
    }
}

fn has_command(tasks: &[DiscoveredTask], command: &str, cwd: &Path) -> bool {
    let cwd = crate::project_ade::project_key(&cwd.to_string_lossy());
    tasks.iter().any(|task| task.command == command && crate::project_ade::project_key(&task.cwd) == cwd)
}

fn load_cargo_tasks(
    root: &Path,
    packages: &[WorkspacePackage],
    tasks: &mut Vec<DiscoveredTask>,
    seen_names: &mut HashSet<String>,
) {
    let mut cargo_dirs: Vec<(String, PathBuf)> = Vec::new();
    if root.join("Cargo.toml").is_file() {
        cargo_dirs.push((String::new(), root.to_path_buf()));
    }
    for pkg in packages {
        if pkg.kind == "rust" && !pkg.path.is_empty() && pkg.path != "." {
            let dir = root.join(&pkg.path);
            if dir.join("Cargo.toml").is_file() {
                cargo_dirs.push((pkg.path.clone(), dir));
            }
        }
    }
    for (rel, dir) in cargo_dirs {
        let prefix = if rel.is_empty() {
            "rust".to_string()
        } else {
            rel.replace('/', "-")
        };
        let prefix = if rel == "src-tauri" && !root.join("Cargo.toml").is_file() { "rust".to_owned() } else { prefix };
        let check_name = format!("{prefix}-check");
        if tasks.len() < MAX_TASKS
            && !has_command(tasks, "cargo check", &dir)
            && seen_names.insert(check_name.to_ascii_lowercase())
        {
            tasks.push(DiscoveredTask {
                id: slug_id("cargo", &check_name),
                name: check_name,
                command: "cargo check".into(),
                cwd: crate::files::display_path(&dir).display().to_string(),
                source: "cargo".into(),
                category: "validate".into(),
                persistent: false,
                singleton: false,
                file_patterns: vec!["*.rs".into(), "Cargo.toml".into(), "Cargo.lock".into()],
                in_before_turn_complete: false,
                detail: "Type-check Rust crate".into(),
            });
        }
        let test_name = format!("{prefix}-test");
        if tasks.len() < MAX_TASKS
            && !has_command(tasks, "cargo test --no-run", &dir)
            && seen_names.insert(test_name.to_ascii_lowercase())
        {
            tasks.push(DiscoveredTask {
                id: slug_id("cargo", &test_name),
                name: test_name,
                command: "cargo test --no-run".into(),
                cwd: crate::files::display_path(&dir).display().to_string(),
                source: "cargo".into(),
                category: "test".into(),
                persistent: false,
                singleton: false,
                file_patterns: vec!["*.rs".into(), "Cargo.toml".into()],
                in_before_turn_complete: false,
                detail: "Compile Rust tests".into(),
            });
        }
    }
}

fn resolve_hooks(
    tasks: &mut [DiscoveredTask],
    configured: Option<Vec<String>>,
    warnings: &mut Vec<String>,
) -> AdeHooksConfig {
    if let Some(wanted) = configured {
        let mut resolved = Vec::new();
        for item in wanted {
            let needle = item.to_ascii_lowercase();
            if let Some(task) = tasks.iter_mut().find(|t| {
                t.id.eq_ignore_ascii_case(&needle) || t.name.eq_ignore_ascii_case(&needle)
            }) {
                task.in_before_turn_complete = true;
                if !resolved.contains(&task.id) {
                    resolved.push(task.id.clone());
                }
            } else {
                warnings.push(format!(
                    "ade.json beforeTurnComplete references unknown task \"{item}\"."
                ));
            }
        }
        return AdeHooksConfig {
            before_turn_complete: resolved,
            configured: true,
        };
    }

    // Infer lightweight validation tasks: at most one TS/JS typecheck/lint task + one Rust cargo check.
    let mut inferred = Vec::new();
    let priority = |task: &DiscoveredTask| -> i32 {
        let source_score = match task.source.as_str() {
            "ade.json" => 40,
            "ce-ade" => 30,
            "vscode" => 20,
            "package.json" => 10,
            _ => 5,
        };
        let name_l = task.name.to_ascii_lowercase();
        let cmd_l = task.command.to_ascii_lowercase();
        let kind_score = if name_l.contains("typecheck")
            || name_l == "ts:check"
            || name_l == "check"
            || cmd_l.contains("tsc --noemit")
            || cmd_l.contains("ts:check")
        {
            20
        } else if name_l.contains("lint") {
            10
        } else {
            0
        };
        source_score + kind_score
    };

    let best_ts = tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            !t.persistent
                && t.category == "validate"
                && !t.command.to_ascii_lowercase().contains("cargo")
                && !t.command.to_ascii_lowercase().contains("audit")
        })
        .max_by_key(|(_, t)| priority(t))
        .map(|(idx, _)| idx);

    if let Some(idx) = best_ts {
        tasks[idx].in_before_turn_complete = true;
        inferred.push(tasks[idx].id.clone());
    }

    let best_rust = tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            !t.persistent && t.command.to_ascii_lowercase().contains("cargo check")
        })
        .max_by_key(|(_, t)| priority(t))
        .map(|(idx, _)| idx);

    if let Some(idx) = best_rust {
        tasks[idx].in_before_turn_complete = true;
        inferred.push(tasks[idx].id.clone());
    }

    AdeHooksConfig {
        before_turn_complete: inferred,
        configured: false,
    }
}

fn detect_package_manager(root: &Path) -> Option<String> {
    let probe_dirs = [root.to_path_buf(), root.join("frontend")];
    for dir in &probe_dirs {
        if dir.join("pnpm-lock.yaml").is_file() {
            return Some("pnpm".into());
        }
        if dir.join("bun.lock").is_file() || dir.join("bun.lockb").is_file() {
            return Some("bun".into());
        }
        if dir.join("yarn.lock").is_file() {
            return Some("yarn".into());
        }
        if dir.join("package-lock.json").is_file() {
            return Some("npm".into());
        }
    }
    if root.join("package.json").is_file() || root.join("frontend").join("package.json").is_file() {
        return Some("npm".into());
    }
    if root.join("Cargo.toml").is_file() || root.join("src-tauri").join("Cargo.toml").is_file() {
        return Some("cargo".into());
    }
    if root.join("pyproject.toml").is_file() || root.join("requirements.txt").is_file() {
        return Some("python".into());
    }
    None
}

fn discover_packages(root: &Path) -> Vec<WorkspacePackage> {
    let mut packages = Vec::new();
    let mut seen_paths = HashSet::new();

    add_rust_pkg(root, ".", &mut seen_paths, &mut packages);
    add_rust_pkg(root, "src-tauri", &mut seen_paths, &mut packages);

    let mut add_node_pkg = |rel: &str| {
        let dir = if rel == "." {
            root.to_path_buf()
        } else {
            root.join(rel)
        };
        let pkg_file = dir.join("package.json");
        if !pkg_file.is_file() || !seen_paths.insert(format!("node:{rel}")) {
            return;
        }
        let name = read_limited(&pkg_file)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.get("name").and_then(Value::as_str).map(str::to_string))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| if rel == "." { "root".into() } else { rel.to_string() });
        packages.push(WorkspacePackage {
            name,
            path: rel.to_string(),
            kind: "node".into(),
        });
        if rel != "." && dir.join("src-tauri/tauri.conf.json").is_file() {
            add_rust_pkg(root, &format!("{rel}/src-tauri"), &mut seen_paths, &mut packages);
        }
    };

    add_node_pkg(".");
    add_node_pkg("frontend");

    // Check pnpm-workspace.yaml
    if let Ok(ws_yaml) = read_limited(&root.join("pnpm-workspace.yaml")) {
        if let Ok(val) = serde_yaml::from_str::<serde_yaml::Value>(&ws_yaml) {
            if let Some(items) = val.get("packages").and_then(serde_yaml::Value::as_sequence) {
                for item in items {
                    if let Some(pat) = item.as_str() {
                        expand_workspace_pattern(root, pat, &mut add_node_pkg);
                    }
                }
            }
        }
    }

    // Check root package.json workspaces
    if let Ok(pkg_raw) = read_limited(&root.join("package.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&pkg_raw) {
            let list = val
                .get("workspaces")
                .and_then(|w| w.as_array().or_else(|| w.get("packages").and_then(Value::as_array)));
            if let Some(items) = list {
                for item in items {
                    if let Some(pat) = item.as_str() {
                        expand_workspace_pattern(root, pat, &mut add_node_pkg);
                    }
                }
            }
        }
    }

    packages
}

fn add_rust_pkg(
    root: &Path,
    rel: &str,
    seen_paths: &mut HashSet<String>,
    packages: &mut Vec<WorkspacePackage>,
) {
    let dir = if rel == "." {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    let cargo_file = dir.join("Cargo.toml");
    if !cargo_file.is_file() || !seen_paths.insert(format!("rust:{rel}")) {
        return;
    }
    let name = read_cargo_package_name(&cargo_file)
        .unwrap_or_else(|| if rel == "." { "rust".into() } else { rel.to_string() });
    packages.push(WorkspacePackage {
        name,
        path: rel.to_string(),
        kind: "rust".into(),
    });
}

fn expand_workspace_pattern(root: &Path, pattern: &str, add_fn: &mut dyn FnMut(&str)) {
    let clean = pattern.trim().trim_start_matches("./").trim_end_matches('/');
    if clean.is_empty() || clean.starts_with('!') {
        return;
    }
    if let Some(base) = clean.strip_suffix("/*") {
        let dir = root.join(base);
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    add_fn(&format!("{base}/{name}"));
                }
            }
        }
    } else if !clean.contains('*') {
        add_fn(clean);
    }
}

fn read_cargo_package_name(path: &Path) -> Option<String> {
    let text = read_limited(path).ok()?;
    let mut in_pkg = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_pkg = trimmed == "[package]";
            continue;
        }
        if in_pkg {
            if let Some(rest) = trimmed.strip_prefix("name") {
                if let Some((_, val)) = rest.split_once('=') {
                    let unquoted = val.trim().trim_matches('"').trim_matches('\'');
                    if !unquoted.is_empty() {
                        return Some(unquoted.to_string());
                    }
                }
            }
        }
    }
    None
}

fn detect_frameworks(root: &Path, packages: &[WorkspacePackage]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut push = |name: &str| {
        if !found.iter().any(|item| item == name) {
            found.push(name.to_string());
        }
    };

    if root.join("src-tauri").join("tauri.conf.json").is_file()
        || root.join("tauri.conf.json").is_file()
        || packages.iter().any(|pkg| pkg.kind == "rust" && root.join(&pkg.path).join("tauri.conf.json").is_file())
    {
        push("Tauri");
    }
    if packages.iter().any(|pkg| pkg.kind == "rust") {
        push("Rust");
    }

    let mut pkg_dirs = vec![root.to_path_buf()];
    for pkg in packages {
        if pkg.kind == "node" && pkg.path != "." {
            pkg_dirs.push(root.join(&pkg.path));
        }
    }
    for dir in &pkg_dirs {
        if dir.join("tsconfig.json").is_file() {
            push("TypeScript");
        }
        if dir.join("vite.config.ts").is_file()
            || dir.join("vite.config.js").is_file()
            || dir.join("vite.config.mjs").is_file()
        {
            push("Vite");
        }
        let Ok(raw) = read_limited(&dir.join("package.json")) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        for section in ["dependencies", "devDependencies"] {
            let Some(deps) = val.get(section).and_then(Value::as_object) else {
                continue;
            };
            if deps.contains_key("@tauri-apps/api") || deps.contains_key("@tauri-apps/cli") {
                push("Tauri");
            }
            if deps.contains_key("typescript") {
                push("TypeScript");
            }
            if deps.contains_key("react") {
                push("React");
            }
            if deps.contains_key("vite") {
                push("Vite");
            }
            if deps.contains_key("next") {
                push("Next.js");
            }
            if deps.contains_key("tailwindcss") || deps.contains_key("@tailwindcss/vite") {
                push("Tailwind");
            }
            if deps.contains_key("vitest") {
                push("Vitest");
            }
            if deps.contains_key("jest") {
                push("Jest");
            }
            if deps.contains_key("eslint") {
                push("ESLint");
            }
        }
    }

    if root.join("pyproject.toml").is_file() || root.join("requirements.txt").is_file() {
        push("Python");
    }
    found
}

fn discover_rule_files(root: &Path) -> Vec<String> {
    let mut files = Vec::new();
    if root.join("AGENTS.md").is_file() {
        files.push("AGENTS.md".to_string());
    }
    let ce_ade_dir = root.join(".ce-ade").join("rules");
    if ce_ade_dir.is_dir() {
        let mut items = Vec::new();
        if let Ok(entries) = fs::read_dir(&ce_ade_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let ext = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default();
                    if ext == "mdc" {
                        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                            items.push((name.to_ascii_lowercase(), format!(".ce-ade/rules/{name}")));
                        }
                    }
                }
            }
        }
        items.sort_by(|left, right| {
            (left.0 != "rules.mdc", &left.0).cmp(&(right.0 != "rules.mdc", &right.0))
        });
        files.extend(items.into_iter().map(|(_, path)| path));
    }
    let cursor_dir = root.join(".cursor").join("rules");
    if cursor_dir.is_dir() {
        let mut items = Vec::new();
        if let Ok(entries) = fs::read_dir(&cursor_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let ext = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default();
                    if ext == "md" || ext == "mdc" {
                        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                            items.push(format!(".cursor/rules/{name}"));
                        }
                    }
                }
            }
        }
        items.sort();
        files.extend(items);
    }
    files
}

fn looks_persistent(name: &str, command: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let c = command.to_ascii_lowercase();
    n == "dev"
        || n.starts_with("dev:")
        || n.contains("run dev")
        || n.contains("watch")
        || n == "serve"
        || n == "start"
        || c.contains("tauri dev")
        || c.contains("vite preview")
        || c.ends_with("vite")
        || c.contains("--watch")
}

pub(crate) fn categorize_task(name: &str, command: &str, group: &str, persistent: bool) -> String {
    if persistent || group == "dev" || looks_persistent(name, command) {
        return "dev".into();
    }
    let n = name.to_ascii_lowercase();
    let c = command.to_ascii_lowercase();
    if n.contains("publish") || n.contains("release") || n == "bump" || c.contains(" publish") || c.contains("bump-version") {
        return "release".into();
    }
    if n.ends_with("clean") || c.contains(" clean") { return "cleanup".into(); }
    if n.starts_with("install") || c.ends_with(" install") { return "install".into(); }
    if n.contains("audit") || c.contains(" audit") { return "audit".into(); }
    if group == "test"
        || n.contains("test")
        || c.contains("vitest")
        || c.contains("jest")
        || c.contains("cargo test")
        || c.contains("pytest") || c.contains(" test") || c.contains("node --test")
    {
        return "test".into();
    }
    if n.contains("typecheck")
        || n.contains("ts:check")
        || n == "check"
        || n.ends_with("-check") || n.ends_with(" check") || n.contains("type-check")
        || c.contains("pyright") || c.contains("ruff check") || c.contains("mypy") || c.contains(" lint")
        || n.contains("lint")
        || n.contains("clippy")
        || c.contains("tsc --noemit")
        || c.contains("ts:check")
        || c.contains("eslint")
        || c.contains("cargo check")
        || c.contains("cargo clippy")
    {
        return "validate".into();
    }
    if group == "build" || n.contains("build") || c.contains("vite build") || c.contains("cargo build") {
        return "build".into();
    }
    "other".into()
}

fn infer_file_patterns(name: &str, command: &str) -> Vec<String> {
    let blob = format!("{name} {command}").to_ascii_lowercase();
    if blob.contains("cargo audit") { return vec!["Cargo.toml".into(), "Cargo.lock".into()]; }
    if blob.contains("cargo") || blob.contains("rust") || blob.contains("clippy") {
        return vec!["*.rs".into(), "Cargo.toml".into(), "Cargo.lock".into()];
    }
    if blob.contains("tsc")
        || blob.contains("typecheck") || blob.contains("ts check") || blob.contains("type-check")
        || blob.contains("ts:check")
        || blob.contains("eslint")
        || blob.contains("vitest")
        || blob.contains("jest")
    {
        return vec![
            "*.ts".into(),
            "*.tsx".into(),
            "*.mts".into(),
            "*.cts".into(),
            "*.js".into(),
            "*.jsx".into(),
        ];
    }
    if blob.contains("pytest") || blob.contains("pyright") || blob.contains("ruff") {
        return vec!["*.py".into()];
    }
    Vec::new()
}

fn slug_id(source: &str, name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-');
    let slug = if slug.is_empty() { "task" } else { slug };
    if source == "ade" {
        slug.to_string()
    } else {
        format!("{source}:{slug}")
    }
}

fn resolve_cwd(root: &Path, raw: Option<&str>) -> String {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return root.display().to_string();
    };
    let path = Path::new(raw);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    crate::files::display_path(&joined).display().to_string()
}

fn substitute_vars(root: &Path, text: &str) -> String {
    let root_str = root.display().to_string();
    text.replace("${workspaceFolder}", &root_str)
        .replace("${workspaceRoot}", &root_str)
}

fn quote_if_needed(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".into();
    }
    if arg.chars().any(char::is_whitespace) && !arg.starts_with('"') {
        format!("\"{arg}\"")
    } else {
        arg.to_string()
    }
}

fn strip_json_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.trim_start_matches('\u{feff}').chars().collect();
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn read_limited(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|error| error.to_string())?;
    if meta.len() > MAX_CONFIG_BYTES {
        return Err("file is too large".into());
    }
    fs::read_to_string(path).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::discover;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_workspace(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ce-ade-discover-{name}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn discovers_package_manager_frameworks_cargo_and_inferred_hooks() {
        let root = temp_workspace("full");
        fs::write(root.join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n").unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"name":"demo","scripts":{"dev":"vite","typecheck":"tsc --noEmit","build":"vite build"},"devDependencies":{"typescript":"^5.0.0","react":"^19.0.0","vite":"^6.0.0"}}"#,
        )
        .unwrap();
        fs::create_dir_all(root.join("src-tauri")).unwrap();
        fs::write(
            root.join("src-tauri").join("Cargo.toml"),
            "[package]\nname = \"demo-tauri\"\n",
        )
        .unwrap();
        fs::write(root.join("src-tauri").join("tauri.conf.json"), "{}").unwrap();
        fs::write(root.join("AGENTS.md"), "# Agent Notes\n").unwrap();

        let profile = discover(root.to_str().unwrap()).unwrap();
        assert_eq!(profile.package_manager.as_deref(), Some("pnpm"));
        assert!(profile.frameworks.contains(&"Tauri".to_string()));
        assert!(profile.frameworks.contains(&"Rust".to_string()));
        assert!(profile.frameworks.contains(&"React".to_string()));
        assert!(profile.frameworks.contains(&"TypeScript".to_string()));
        assert!(profile.rule_files.contains(&"AGENTS.md".to_string()));
        assert!(!profile.hooks.configured);
        assert_eq!(profile.hooks.before_turn_complete.len(), 2);
        assert!(profile
            .tasks
            .iter()
            .any(|t| t.name == "typecheck" && t.in_before_turn_complete));
        assert!(profile
            .tasks
            .iter()
            .any(|t| t.name == "rust-check" && t.in_before_turn_complete));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovers_desktop_crate_inside_pnpm_workspace() {
        let root = temp_workspace("desktop");
        let native = root.join("desktop/src-tauri");
        fs::create_dir_all(&native).unwrap();
        fs::write(root.join("pnpm-workspace.yaml"), "packages:\n  - desktop\n").unwrap();
        fs::write(root.join("desktop/package.json"), r#"{"name":"desktop"}"#).unwrap();
        fs::write(native.join("Cargo.toml"), "[package]\nname = \"demo\"\n").unwrap();
        fs::write(native.join("tauri.conf.json"), "{}").unwrap();

        let profile = discover(root.to_str().unwrap()).unwrap();
        assert!(profile.frameworks.iter().any(|name| name == "Tauri"));
        assert!(profile.frameworks.iter().any(|name| name == "Rust"));
        assert!(profile.tasks.iter().any(|task| {
            task.command == "cargo check" && std::path::Path::new(&task.cwd).ends_with("desktop/src-tauri")
        }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn yaml_selects_task_definitions_and_keeps_json_preferences() {
        for filename in ["tasks.yml", "tasks.yaml"] {
            let root = temp_workspace(filename);
            let ade = root.join(".ce-ade");
            fs::create_dir(&ade).unwrap();
            fs::write(ade.join(filename), "Inspect:\n  command: |-\n    echo first\n    echo second\n").unwrap();
            fs::write(root.join("ade.json"), r#"{"tasks":{"Legacy":"old"},"validation":{"timeoutSecs":73},"hooks":{"beforeTurnComplete":["Inspect"]}}"#).unwrap();
            let profile = discover(root.to_str().unwrap()).unwrap();
            assert_eq!(profile.task_config_file, Some(format!(".ce-ade/{filename}")));
            assert_eq!(profile.validation.timeout_secs, 73);
            assert_eq!(profile.tasks.len(), 1);
            let task = &profile.tasks[0];
            assert_eq!(task.command, "echo first\necho second");
            assert_eq!(task.category, "other");
            assert!(!task.in_before_turn_complete);
            assert!(!profile.hooks.configured);
            fs::write(ade.join(filename), "").unwrap();
            let empty = discover(root.to_str().unwrap()).unwrap();
            assert!(empty.tasks.is_empty() && !empty.hooks.configured);
            fs::write(ade.join(filename), "[unterminated").unwrap();
            let invalid = discover(root.to_str().unwrap()).unwrap();
            assert!(invalid.tasks.is_empty());
            assert!(!invalid.warnings.is_empty());
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn cargo_recommendations_deduplicate_within_each_working_directory() {
        let root = temp_workspace("cargo-alias");
        fs::create_dir(root.join("src-tauri")).unwrap();
        for file in ["Cargo.toml", "src-tauri/Cargo.toml"] {
            fs::write(root.join(file), "[package]\nname = \"demo\"\n").unwrap();
        }
        fs::write(root.join("ade.json"), r#"{"tasks":{"Inspect":"cargo check"}}"#).unwrap();
        let profile = discover(root.to_str().unwrap()).unwrap();
        let checks: Vec<_> = profile.tasks.iter().filter(|t| t.command == "cargo check").collect();
        assert_eq!(checks.len(), 2);
        assert_ne!(checks[0].cwd, checks[1].cwd);
        assert_eq!(checks[0].name, "Inspect");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn identity_file_keeps_root_tasks_visible() {
        let root = temp_workspace("identity");
        fs::create_dir_all(root.join(".ce-ade")).unwrap();
        fs::write(root.join(".ce-ade/ade.json"), "{ \"project_id\": \"abc\" // warning\n}").unwrap();
        fs::write(root.join("ade.json"), r#"{"tasks":{"Build":"make"}}"#).unwrap();
        let mut warnings = Vec::new();
        let (source, config) = super::load_ade_config(&root, &mut warnings);
        assert!(warnings.is_empty());
        assert_eq!(source.as_deref(), Some("ade.json"));
        assert_eq!(config.unwrap()["tasks"]["Build"], "make");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ade_json_overrides_hooks_and_validation_settings() {
        let root = temp_workspace("ade-json");
        fs::create_dir_all(root.join(".ce-ade")).unwrap();
        fs::create_dir_all(root.join(".vscode")).unwrap();
        fs::write(
            root.join(".vscode").join("tasks.json"),
            "// comment\n{\"version\":\"2.0.0\",\"tasks\":[{\"label\":\"Lint\",\"command\":\"pnpm lint\"}]}",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("ade.json"),
            r#"{
  "tasks": {
    "typecheck": { "command": "pnpm exec tsc --noEmit" },
    "dev": { "command": "pnpm dev", "persistent": true, "singleton": true }
  },
  "hooks": {
    "beforeTurnComplete": ["typecheck"]
  },
  "validation": {
    "maxRetries": 3,
    "timeoutSecs": 90,
    "autoFix": true
  }
}"#,
        )
        .unwrap();

        let profile = discover(root.to_str().unwrap()).unwrap();
        assert_eq!(profile.config_file.as_deref(), Some(".ce-ade/ade.json"));
        assert!(profile.hooks.configured);
        assert_eq!(profile.hooks.before_turn_complete, vec!["typecheck"]);
        assert_eq!(profile.validation.max_retries, 3);
        assert_eq!(profile.validation.timeout_secs, 90);
        assert!(profile.validation.auto_fix);
        assert!(profile.tasks.iter().any(|t| t.name == "Lint" && t.source == "vscode"));
        assert!(profile.tasks.iter().any(|t| t.name == "dev" && t.persistent && t.singleton));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovers_ce_ade_mdc_rules_with_rules_mdc_first_and_ignores_md() {
        let root = temp_workspace("rules-mdc");
        fs::create_dir_all(root.join(".ce-ade").join("rules")).unwrap();
        fs::write(root.join(".ce-ade").join("rules.md"), "# Legacy\n").unwrap();
        fs::write(root.join(".ce-ade").join("rules").join("legacy.md"), "# Legacy\n").unwrap();
        fs::write(root.join(".ce-ade").join("rules").join("z-last.mdc"), "# Last\n").unwrap();
        fs::write(root.join(".ce-ade").join("rules").join("a-first.mdc"), "# First\n").unwrap();
        fs::write(root.join(".ce-ade").join("rules").join("rules.mdc"), "# Main\n").unwrap();

        let files = super::discover_rule_files(&root);
        assert_eq!(
            files,
            vec![
                ".ce-ade/rules/rules.mdc",
                ".ce-ade/rules/a-first.mdc",
                ".ce-ade/rules/z-last.mdc",
            ]
        );

        let _ = fs::remove_dir_all(&root);
    }
}
