//! Project settings that live in `<project>/.ce-ade`.
//!
//! `tasks.yml` maps names to commands under `Tasks` or directly at the root.
//! Optional `Groups` configure display. Task definitions accept VS Code `tasks.json`
//! keys (`command`, `dependsOn`, `group`, `options`, `presentation`, ...). `mcp.json` is the
//! MCP servers for this project, merged over the servers in ce-ade.json when
//! an agent starts. `${workspaceFolder}` in a command, argument, URL, or
//! environment value expands to this project, and a relative command or
//! argument is resolved from the project folder.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::app_settings::{self, McpPair, McpServer};

const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TASKS: usize = 40;
const MAX_COMMAND: usize = 16 * 1024;
const DEFAULT_COLOR: &str = "#8fbce1";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPresentation {
    /// Tasks with the same group share one split terminal.
    pub group: String,
    /// `always`, `silent` (only when the task fails), or `never`.
    pub reveal: String,
    pub focus: bool,
    pub clear: bool,
    /// Close the terminal when the task exits with code 0.
    pub close: bool,
}

impl Default for TaskPresentation {
    fn default() -> Self {
        Self {
            group: String::new(),
            reveal: "always".into(),
            focus: false,
            clear: false,
            close: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskGroupOptions {
    pub name: String,
    pub color: Option<String>,
    pub group_in_taskbar: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTask {
    pub name: String,
    /// Empty for a compound task that only runs `depends_on`.
    pub command: String,
    pub color: String,
    pub status_bar: bool,
    /// VS Code task group kind, such as `build` or `test`. Empty when ungrouped.
    pub group: String,
    pub group_options: Option<TaskGroupOptions>,
    pub is_default: bool,
    pub detail: String,
    /// Shown in the Tasks panel unless explicitly disabled. Can still run as a dependency.
    pub show_in_panel: bool,
    /// Absolute working directory.
    pub cwd: String,
    pub env: Vec<McpPair>,
    pub depends_on: Vec<String>,
    /// `parallel` or `sequence`.
    pub depends_order: String,
    pub is_background: bool,
    /// A background task counts as ready once a line matches this pattern.
    pub ready_pattern: String,
    /// MCP server this task starts, from `mcpServer`, `mcp`, or `startsMcp`.
    pub mcp_server: String,
    pub presentation: TaskPresentation,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ParsedTasks {
    pub tasks: Vec<ProjectTask>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMcp {
    pub name: String,
    pub transport: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFiles {
    pub tasks: Vec<ProjectTask>,
    pub tasks_error: Option<String>,
    /// Problems with single tasks or keys. The rest of the file still loads.
    pub tasks_warnings: Vec<String>,
    pub tasks_file: bool,
    pub task_config_file: Option<String>,
    pub mcp: Vec<ProjectMcp>,
    pub mcp_error: Option<String>,
    pub mcp_file: bool,
    /// The project has a `.ce-ade` directory.
    pub ade_dir: bool,
}

pub fn project_key(path: &str) -> String {
    let slashed = path.replace('\\', "/");
    let trimmed = slashed.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

/// Stable file for the MCP document passed to the agent service for one project.
pub fn mcp_state_path(project: &str) -> PathBuf {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in project_key(project).bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    app_settings::state_folder()
        .join("mcp")
        .join(format!("{hash:016x}.json"))
}

/// Enabled global servers, with a project server of the same name replacing them.
/// A disabled project server removes the global one.
pub fn merge_servers(global: Vec<McpServer>, project: Vec<McpServer>) -> Vec<McpServer> {
    let mut servers: Vec<McpServer> = global.into_iter().filter(|server| server.enabled).collect();
    for server in project {
        let name = server.name.clone();
        servers.retain(|item| !item.name.eq_ignore_ascii_case(&name));
        if server.enabled {
            servers.push(server);
        }
    }
    servers
}

pub fn load(project: &str) -> Result<ProjectFiles, String> {
    let root = require_dir(project)?;
    let path = tasks_path(&root);
    let task_config_file = path.as_ref().and_then(|p| p.file_name())
        .map(|name| format!(".ce-ade/{}", name.to_string_lossy()));
    let (tasks, tasks_warnings, tasks_error, tasks_file) = match path {
        Some(path) => match read_limited(&path, ".ce-ade/tasks.yml") {
            Ok(text) => match parse_tasks(&text, &root) {
                Ok(parsed) => (parsed.tasks, parsed.warnings, None, true),
                Err(error) => (Vec::new(), Vec::new(), Some(error), true),
            },
            Err(error) => (Vec::new(), Vec::new(), Some(error), true),
        },
        None => (Vec::new(), Vec::new(), None, false),
    };
    let mcp_path = root.join(".ce-ade").join("mcp.json");
    let (mcp, mcp_error, mcp_file) = if mcp_path.is_file() {
        match read_limited(&mcp_path, ".ce-ade/mcp.json") {
            Ok(text) => match parse_mcp(&text) {
                Ok(servers) => (summarize(&servers), None, true),
                Err(error) => (Vec::new(), Some(error), true),
            },
            Err(error) => (Vec::new(), Some(error), true),
        }
    } else {
        (Vec::new(), None, false)
    };
    Ok(ProjectFiles {
        tasks,
        tasks_error,
        tasks_warnings,
        tasks_file,
        task_config_file,
        mcp,
        mcp_error,
        mcp_file,
        ade_dir: root.join(".ce-ade").is_dir(),
    })
}

/// Every task in the project, for resolving dependencies.
pub fn all_tasks(project: &str) -> Result<Vec<ProjectTask>, String> {
    let files = load(project)?;
    match files.tasks_error {
        Some(error) => Err(error),
        None => Ok(files.tasks),
    }
}

/// Servers from `.ce-ade/mcp.json`. A missing file is an empty list.
pub fn mcp_servers(project: &str) -> Result<Vec<McpServer>, String> {
    let root = require_dir(project)?;
    let path = root.join(".ce-ade").join("mcp.json");
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let mut servers = parse_mcp(&read_limited(&path, ".ce-ade/mcp.json")?)?;
    expand_mcp_servers(&root, &mut servers);
    Ok(servers)
}

/// Fills `${workspaceFolder}` and turns a relative command or argument into a
/// path under `root`. Flags and a bare program name such as `node` stay as written.
fn expand_mcp_servers(root: &Path, servers: &mut [McpServer]) {
    let context = TaskContext {
        root: crate::files::display_path(root),
    };
    for server in servers {
        server.command = resolve_mcp_path(&context, &server.command);
        for arg in &mut server.args {
            *arg = resolve_mcp_path(&context, arg);
        }
        server.url = context.substitute(&server.url);
        for pair in &mut server.env {
            pair.value = context.substitute(&pair.value);
        }
        for pair in &mut server.headers {
            pair.value = context.substitute(&pair.value);
        }
    }
}

fn resolve_mcp_path(context: &TaskContext, text: &str) -> String {
    let text = context.substitute(text);
    if !is_relative_mcp_path(&text) {
        return text;
    }
    crate::files::display_path(&context.root.join(text))
        .display()
        .to_string()
}

fn is_relative_mcp_path(text: &str) -> bool {
    if text.is_empty() || text.starts_with('-') || text.contains("://") {
        return false;
    }
    let path = Path::new(text);
    !path.is_absolute() && (text.starts_with('.') || text.contains('/') || text.contains('\\'))
}

/// Parses `tasks.yml`. Keys follow VS Code `tasks.json`. A bad key is a warning, not an error.
// Parse identical YAML once. Expand paths and dynamic task fields on every read.
fn task_document(text: &str) -> Result<std::sync::Arc<serde_yaml::Value>, String> {
    type Document = std::sync::Arc<serde_yaml::Value>;
    static DOCUMENTS: std::sync::Mutex<Vec<(String, Document)>> = std::sync::Mutex::new(Vec::new());
    if let Ok(entries) = DOCUMENTS.lock()
        && let Some((_, value)) = entries.iter().find(|(key, _)| key == text)
    {
        return Ok(value.clone());
    }
    let doc: Document = std::sync::Arc::new(serde_yaml::from_str(text)
        .map_err(|error| format!(".ce-ade/tasks.yml: {error}"))?);
    if text.len() <= 131072 && let Ok(mut entries) = DOCUMENTS.lock() {
        if entries.len() >= 8 { entries.remove(0); }
        entries.push((text.to_owned(), doc.clone()));
    }
    Ok(doc)
}

pub fn parse_tasks(text: &str, root: &Path) -> Result<ParsedTasks, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(ParsedTasks::default());
    }
    let value = task_document(text)?;
    if value.is_null() {
        return Ok(ParsedTasks::default());
    }
    let Some(map) = value.as_mapping() else {
        return Err(".ce-ade/tasks.yml must be a map of task names.".into());
    };
    let context = TaskContext {
        root: crate::files::display_path(root),
    };
    let mut tasks = Vec::new();
    let mut warnings = Vec::new();
    let mut groups = HashMap::new();
    let mut entries = Vec::new();
    for (key, spec) in map {
        let section = yaml_name(key).to_ascii_lowercase();
        // Flat files can contain real tasks named "Tasks" or "Groups".
        if !matches!(section.as_str(), "groups" | "tasks")
            || spec.is_string()
            || spec.get("command").is_some_and(|value| value_text(value).is_some())
            || spec.get("dependsOn").is_some_and(|value| !value.is_mapping())
            || (map.len() == 1 && ["windows", "linux", "osx"].iter().any(|os| {
                spec.get(*os).is_some_and(|fields| fields.get("command").is_some() || fields.get("dependsOn").is_some())
            }))
        {
            entries.push((key, spec));
            continue;
        }
        let Some(items) = spec.as_mapping() else {
            if !spec.is_null() {
                warnings.push(format!("{} must be a map of names.", yaml_name(key)));
            }
            continue;
        };
        if section == "groups" {
            parse_groups(items, &mut groups, &mut warnings);
        } else {
            entries.extend(items);
        }
    }

    let mut names = HashSet::new();
    for (key, spec) in entries {
        if tasks.len() >= MAX_TASKS {
            warnings.push(format!("Only the first {MAX_TASKS} tasks are loaded."));
            break;
        }
        let name = yaml_name(key);
        if name.is_empty() {
            continue;
        }
        if !names.insert(name.to_ascii_lowercase()) {
            warnings.push(format!(
                "\"{name}\" is listed twice. The first one is used."
            ));
            continue;
        }
        if let Some(task) = parse_task(name, spec, &context, &groups, &mut warnings) {
            tasks.push(task);
        }
    }
    resolve_dependencies(&mut tasks, &mut warnings);
    Ok(ParsedTasks { tasks, warnings })
}

struct TaskContext {
    root: PathBuf,
}

impl TaskContext {
    fn substitute(&self, text: &str) -> String {
        let root = self.root.display().to_string();
        let base = self
            .root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut out = text
            .replace("${workspaceFolder}", &root)
            .replace("${workspaceRoot}", &root)
            .replace("${workspaceFolderBasename}", &base)
            .replace("${pathSeparator}", std::path::MAIN_SEPARATOR_STR);
        while let Some(start) = out.find("${env:") {
            let Some(length) = out[start..].find('}') else {
                break;
            };
            let variable = &out[start + 6..start + length];
            let value = std::env::var(variable).unwrap_or_default();
            out.replace_range(start..start + length + 1, &value);
        }
        out
    }

    fn cwd(&self, raw: Option<String>) -> String {
        let Some(raw) = raw.map(|text| self.substitute(text.trim())) else {
            return self.root.display().to_string();
        };
        if raw.is_empty() {
            return self.root.display().to_string();
        }
        let path = Path::new(&raw);
        let joined = if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.root.join(path)
        };
        crate::files::display_path(&joined).display().to_string()
    }
}

fn platform_key() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "osx"
    } else {
        "linux"
    }
}

fn parse_groups(
    items: &serde_yaml::Mapping,
    groups: &mut HashMap<String, TaskGroupOptions>,
    warnings: &mut Vec<String>,
) {
    for (key, spec) in items {
        let name = yaml_name(key);
        let id = name.to_ascii_lowercase();
        if name.is_empty() || !spec.is_mapping() {
            warnings.push(format!("Group \"{name}\" needs a name and a map of options."));
            continue;
        }
        if groups.contains_key(&id) {
            warnings.push(format!("Group \"{name}\" is listed twice. The first one is used."));
            continue;
        }
        let color = spec.get("color").and_then(|value| {
            let color = value.as_str().unwrap_or_default().trim();
            if is_hex_color(color) {
                Some(color.to_ascii_lowercase())
            } else {
                warnings.push(format!("Group \"{name}\" needs a hex color like #8fbce1."));
                None
            }
        });
        let group_in_taskbar = match spec.get("groupInTaskbar") {
            None => true,
            Some(value) => value_flag(Some(value)).unwrap_or_else(|| {
                warnings.push(format!("Group \"{name}\" needs true or false for groupInTaskbar."));
                true
            }),
        };
        groups.insert(id, TaskGroupOptions { name, color, group_in_taskbar });
    }
}

fn parse_task(
    name: String,
    spec: &serde_yaml::Value,
    context: &TaskContext,
    groups: &HashMap<String, TaskGroupOptions>,
    warnings: &mut Vec<String>,
) -> Option<ProjectTask> {
    let empty = serde_yaml::Mapping::new();
    let fields = match spec {
        serde_yaml::Value::String(_) => &empty,
        serde_yaml::Value::Mapping(fields) => fields,
        _ => {
            warnings.push(format!(
                "\"{name}\" must be a command or a map of task keys."
            ));
            return None;
        }
    };
    let platform = yaml_map(fields, platform_key());
    let lookup = |key: &str| {
        platform
            .and_then(|map| map.get(key))
            .or_else(|| fields.get(key))
    };

    let mut command = match spec {
        serde_yaml::Value::String(command) => command.trim().to_string(),
        _ => lookup("command")
            .and_then(value_text)
            .map(|command| command.trim().to_string())
            .unwrap_or_default(),
    };
    let args = value_strings(lookup("args"));
    if !command.is_empty() && !args.is_empty() {
        let quoted: Vec<String> = args.iter().map(|arg| quote_arg(arg)).collect();
        command = format!("{command} {}", quoted.join(" "));
    }
    let mut command = context.substitute(&command);
    if command.len() > MAX_COMMAND || command.contains('\0') {
        warnings.push(format!("\"{name}\" has a command that cannot run."));
        command.clear();
    }

    let options = lookup("options").and_then(serde_yaml::Value::as_mapping);
    let statusbar = options.and_then(|map| yaml_map(map, "statusbar"));
    let cwd = context.cwd(options.and_then(|map| map.get("cwd")).and_then(value_text));
    let mut env = Vec::new();
    for source in [options.and_then(|map| map.get("env")), lookup("env")] {
        for (key, value) in source
            .and_then(serde_yaml::Value::as_mapping)
            .into_iter()
            .flatten()
        {
            let key = yaml_name(key);
            if key.is_empty() || key.contains('=') {
                continue;
            }
            let value = context.substitute(&value_text(value).unwrap_or_default());
            env.retain(|pair: &McpPair| pair.name != key);
            env.push(McpPair { name: key, value });
        }
    }

    let (group, is_default) = match lookup("group") {
        Some(serde_yaml::Value::Mapping(map)) => (
            map.get("kind").and_then(value_text).unwrap_or_default(),
            map.get("isDefault")
                .is_some_and(|value| value_flag(Some(value)).unwrap_or(value.is_string())),
        ),
        Some(value) => (value_text(value).unwrap_or_default(), false),
        None => (String::new(), false),
    };
    let group = group.trim().to_ascii_lowercase();
    let group = if group == "none" {
        String::new()
    } else {
        group
    };

    let group_options = groups.get(&group).cloned();
    let fallback_color = group_options.as_ref()
        .and_then(|options| options.color.as_deref())
        .unwrap_or(DEFAULT_COLOR);
    let color = match lookup("color").and_then(value_text) {
        Some(color) if is_hex_color(color.trim()) => color.trim().to_ascii_lowercase(),
        Some(_) => {
            warnings.push(format!(
                "\"{name}\" has a color that is not a hex value like #8fbce1."
            ));
            fallback_color.to_string()
        }
        None => statusbar
            .and_then(|map| map.get("color"))
            .and_then(value_text)
            .map(|color| color.trim().to_ascii_lowercase())
            .filter(|color| is_hex_color(color))
            .unwrap_or_else(|| fallback_color.to_string()),
    };
    let status_bar = [
        "showInStatusBar",
        "show_in_status_bar",
        "showInTaskbar",
        "show_in_taskbar",
        "statusBar",
        "status_bar",
    ]
    .iter()
    .find_map(|key| value_flag(lookup(key)))
    .or_else(|| value_flag(statusbar.and_then(|map| map.get("hide"))).map(|hide| !hide))
    .unwrap_or(true);

    let mut depends_on: Vec<String> = Vec::new();
    for dependency in value_strings(lookup("dependsOn")) {
        if !depends_on
            .iter()
            .any(|item| item.eq_ignore_ascii_case(&dependency))
        {
            depends_on.push(dependency);
        } else {
            warnings.push(format!("{name} lists {dependency} more than once. Running it once."));
        }
    }
    let depends_order = match lookup("dependsOrder").and_then(value_text) {
        None => "parallel".to_string(),
        Some(order) => match order.trim().to_ascii_lowercase().as_str() {
            "sequence" => "sequence".to_string(),
            "parallel" => "parallel".to_string(),
            _ => {
                warnings.push(format!(
                    "\"{name}\" has dependsOrder \"{order}\". Use parallel or sequence."
                ));
                "parallel".to_string()
            }
        },
    };

    let ready_pattern = lookup("readyPattern")
        .and_then(value_text)
        .or_else(|| problem_matcher_end(lookup("problemMatcher")))
        .unwrap_or_default();
    let ready_pattern = if ready_pattern.is_empty() || regex::Regex::new(&ready_pattern).is_ok() {
        ready_pattern
    } else {
        warnings.push(format!(
            "\"{name}\" has a readyPattern that is not a valid regex."
        ));
        String::new()
    };

    let presentation = parse_presentation(&name, lookup("presentation"), warnings);

    if command.is_empty() && depends_on.is_empty() {
        if !fields.is_empty() || matches!(spec, serde_yaml::Value::String(_)) {
            warnings.push(format!("\"{name}\" needs a command or dependsOn."));
        }
        return None;
    }

    Some(ProjectTask {
        name,
        command,
        color,
        status_bar,
        group,
        group_options,
        is_default,
        detail: lookup("detail")
            .and_then(value_text)
            .map(|text| text.trim().chars().take(200).collect())
            .unwrap_or_default(),
        show_in_panel: value_flag(lookup("showInPanel")).unwrap_or(true),
        cwd,
        env,
        depends_on,
        depends_order,
        is_background: value_flag(lookup("isBackground")).unwrap_or(false),
        ready_pattern,
        mcp_server: mcp_server_of(lookup("mcpServer").or_else(|| lookup("mcp")).or_else(|| lookup("startsMcp"))),
        presentation,
    })
}

fn mcp_server_of(value: Option<&serde_yaml::Value>) -> String {
    match value {
        Some(serde_yaml::Value::Bool(true)) => "*".into(),
        Some(serde_yaml::Value::Bool(false)) | None => String::new(),
        Some(other) => value_text(other)
            .map(|text| text.trim().chars().take(80).collect())
            .unwrap_or_default(),
    }
}

/// Task that should start a project's local MCP or Tauri dev server.
pub fn task_for_dev_server(tasks: &[ProjectTask], server_name: &str) -> Option<String> {
    let mut best: Option<(i32, &str)> = None;
    for task in tasks {
        let score = dev_task_score(task, server_name);
        if score < 40 {
            continue;
        }
        if best.is_none_or(|(current, _)| score > current) {
            best = Some((score, task.name.as_str()));
        }
    }
    best.map(|(_, name)| name.to_string())
}

fn dev_task_score(task: &ProjectTask, server_name: &str) -> i32 {
    if !task.mcp_server.is_empty() {
        if task.mcp_server == "*" || task.mcp_server.eq_ignore_ascii_case(server_name) {
            return 1000;
        }
        return 0;
    }
    let name = task.name.to_ascii_lowercase();
    let command = task.command.to_ascii_lowercase();
    let mut score = 0;
    if command.contains("tauri dev") || (command.contains("tauri") && command.contains("dev")) {
        score += 80;
    }
    if name.contains("tauri") {
        score += 40;
    }
    if name.contains("run dev")
        || name == "dev"
        || name == "run tauri"
        || (name.starts_with("run ") && name.contains("dev"))
    {
        score += 30;
    }
    if task.is_background {
        score += 15;
    }
    if command.contains("pnpm dev") || command.contains("npm run dev") || command.contains("vite") {
        score += 10;
    }
    if name.contains("build")
        || name.contains("publish")
        || name.contains("install")
        || name.contains("clean")
        || name.contains("audit")
        || name.contains("check")
        || name.contains("bump")
    {
        score -= 50;
    }
    if command.contains("build:") || command.contains("cargo build") || command.contains("build:exe")
    {
        score -= 40;
    }
    score
}

const TASKS_LEAD: &str = "<!-- ce-ade-tasks -->\n";
const TASKS_END: &str = "\n<!-- end of ce-ade-tasks -->\n\n";

/// Instructions that tell the agent how to run this project's tasks and reach its dev MCP.
pub fn wrap_task_guidance(project: &str, prompt: &str) -> String {
    let guidance = agent_task_guidance(project);
    let questions = "When requirements, scope, or design choices are genuinely ambiguous or you need alignment with the user before proceeding, call the `ask_question` tool (`ce-ade-questions`) and wait for the user's response instead of guessing. Inspect relevant files first so questions are grounded in the codebase. Put any recommended choice first prefixed with `(Recommended)`, keep choices unnumbered, and omit an `Other` option (the UI adds both).";
    let completion = "Before finishing, check that you have addressed each part of the request within the selected mode. If useful authorized work remains, continue it now. Progress updates, preambles stating what you will inspect or update, and tool calls alone do not finish the turn—invoke tools instead of stopping after an announcement. Give a visible final answer in the requested format. For changes, report what changed, which checks actually ran and their results. If blocked, identify the specific obstacle and what remains incomplete. Only claim results supported by evidence.";
    format!("{TASKS_LEAD}{guidance}\n\n{questions}\n\n{completion}{TASKS_END}{prompt}")
}

pub fn unwrap_task_guidance(text: &str) -> &str {
    let Some(rest) = text.strip_prefix(TASKS_LEAD) else {
        return text;
    };
    match rest.find(TASKS_END) {
        Some(index) => &rest[index + TASKS_END.len()..],
        None => text,
    }
}

fn task_recommendation(task: &crate::workspace_discovery::DiscoveredTask) -> String {
    let (purpose, condition) = match task.category.as_str() {
        "validate" | "check" => ("Check", "after relevant edits"),
        "test" => ("Test", "when the changed behavior is covered by this suite"),
        "dev" | "runtime" | "server" => ("Runtime server", "when live verification is needed; reuse an active run and wait for readiness"),
        "install" => ("Install dependencies", "when dependencies are missing"),
        "audit" => ("Dependency audit", "when dependencies change"),
        "release" => ("Release", "only with explicit release intent"),
        "build" => ("Build", "only for a requested build or a build required by project rules; release packaging or publishing requires explicit release intent"),
        "maintenance" | "cleanup" => ("Maintenance", "only for the requested maintenance operation; cleanup requires explicit cleanup intent"),
        _ => ("Project task", "only when its purpose matches the request"),
    };
    let files = if task.file_patterns.is_empty() {
        "scope unspecified".into()
    } else {
        task.file_patterns.join(", ")
    };
    let detail = task.detail.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut line = format!("- {} [{}]", task.name, purpose);
    if !detail.is_empty() {
        line.push_str(" — ");
        line.push_str(&detail);
    }
    line.push_str(&format!(". Files: {files}. Run {condition}."));
    if task.in_before_turn_complete && matches!(purpose, "Check" | "Test") {
        line.push_str(" Selected for before-turn-complete validation when applicable.");
    }
    line.push('\n');
    line
}

fn agent_task_guidance(project: &str) -> String {
    let profile = crate::workspace_discovery::discover(project).ok();
    let mut seen = std::collections::HashSet::new();
    let mut text = String::from("Choose relevant checks and tests based on the changed files and request. Follow user instructions and project rules for every recommendation, including tool and read-only restrictions. Release packaging or publishing requires explicit release intent. Cleanup requires explicit cleanup intent. Use the supplied inventory; refresh it only if missing, stale, or required by project rules. Use Tasks MCP for registered tasks. A discovered script or editor task may not be registered.\n");
    let mut has_native_dev_app = false;
    if let Ok(files) = load(project) {
        if !files.tasks.is_empty() {
            text.push_str(
                "This project defines named ce-ade tasks. Use the tasks MCP tools to run them: list_tasks, run_task, stop_task, close_task, task_status, and task_log. Do not start the same command in a shell. A tool response may arrive before its task finishes. While a task is running or starting, keep waiting with task_status (name, runId when available, waitSeconds: 20), and keep the user informed. Read task_log after exit. Do not report completion from empty output or a null exit code. Background tasks can remain running once ready. Stop monitoring after cancellation, closure, replacement or when the user leaves it in the background. Register use of an existing service with run_task (attach) or a named task_status wait. Usage ends with the turn. Before cleanup inspect task_status and task_log for evidence of failure, a stall or an unneeded task. Preserve required services and leave shared runs alone, explaining the conflict. Check canStop, canClose and canRestart. For any eligible project run regardless of starter, pass exact name and runId to stop_task to keep output or close_task to stop and dismiss its tab, including exited tabs. Verify status before reporting cleanup or starting a replacement.\n",
            );
            text.push_str("You can rerun tasks independently. Inspect task_status without a name for project task terminals. After exit or closure, run_task by name starts fresh. For an active task, attach by name, pass restartRunId to replace that run, or set parallel: true for a separate terminal when concurrent execution is safe and project rules allow it. Follow the returned name and runId for each copy.\n");
            for task in &files.tasks {
                if let Some(item) = profile.as_ref().and_then(|p| p.tasks.iter().find(|t| t.source == "ce-ade" && t.name == task.name)) {
                    if !seen.insert((item.command.clone(), project_key(&item.cwd))) { continue; }
                    text.push_str(task_recommendation(item).trim_end());
                } else {
                    text.push_str("- ");
                    text.push_str(&task.name);
                    if !task.command.is_empty() {
                        text.push_str(": ");
                        text.push_str(task.command.lines().next().unwrap_or(&task.command));
                    }
                }
                if task.is_background {
                    text.push_str(" (background)");
                }
                if !task.mcp_server.is_empty() {
                    text.push_str(" starts MCP ");
                    text.push_str(&task.mcp_server);
                }

                text.push('\n');
            }
            let servers = mcp_servers(project).unwrap_or_default();
            let local: Vec<_> = servers
                .iter()
                .filter(|server| server.enabled && looks_like_dev_mcp(server))
                .collect();
            if !local.is_empty() {
                has_native_dev_app = true;
                text.push_str("Project MCP servers that inspect the running app:\n");
                let mut has_loopback = false;
                for server in &local {
                    let is_loopback = server.transport == "http" || server.transport == "sse";
                    if is_loopback {
                        has_loopback = true;
                    }
                    text.push_str("- ");
                    text.push_str(&server.name);
                    if !server.url.is_empty() {
                        text.push_str(" at ");
                        text.push_str(&server.url);
                    } else if server.transport == "stdio" {
                        text.push_str(" (stdio MCP, connected in this session)");
                    }
                    if let Some(task) = task_for_dev_server(&files.tasks, &server.name) {
                        if is_loopback {
                            text.push_str(". Start it with run_task \"");
                            text.push_str(&task);
                            text.push_str("\" when those tools are missing, then wait until the server answers.");
                        } else {
                            text.push_str(". You have access to start \"");
                            text.push_str(&task);
                            text.push_str("\" and review UI/app changes through this MCP automatically: after editing UI or app code (when editing is allowed), call its status tool; if the app is not running, check task_status for \"");
                            text.push_str(&task);
                            text.push_str("\", start it with run_task \"");
                            text.push_str(&task);
                            text.push_str("\" if no run is active, wait with task_status and task_log until ready, and then call the ");
                            text.push_str(&server.name);
                            text.push_str(" MCP tools in this same turn without asking the user.");
                        }
                    }
                    text.push('\n');
                }
                if has_loopback {
                    text.push_str("ce-ade starts the matching task and waits for a loopback MCP before the turn when it can. If loopback HTTP/SSE tools are still missing, run that task, wait with task_log or task_status, and use the MCP tools on the next message.\n");
                }
            } else if let Some(task) = task_for_dev_server(&files.tasks, "") {
                let is_tauri = files
                    .tasks
                    .iter()
                    .find(|item| item.name == task)
                    .is_some_and(|item| item.command.to_ascii_lowercase().contains("tauri"));
                if is_tauri {
                    has_native_dev_app = true;
                    text.push_str("To open the app under development, run_task \"");
                    text.push_str(&task);
                    text.push_str("\" and leave it running. A Tauri dev task starts the native window. Do not open the Vite URL in a browser.\n");
                }
            }
        }
    }

    if let Some(profile) = profile {
        let mut meta = Vec::new();
        if let Some(pm) = &profile.package_manager {
            meta.push(format!("packageManager={pm}"));
        }
        if !profile.frameworks.is_empty() {
            meta.push(format!("stack={}", profile.frameworks.join(", ")));
        }
        if !meta.is_empty() || !profile.tasks.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str("Workspace context:");
            if !meta.is_empty() {
                text.push(' ');
                text.push_str(&meta.join(" · "));
            }
            text.push('\n');
            for task in &profile.tasks {
                if task.source == "ce-ade" || !seen.insert((task.command.clone(), project_key(&task.cwd))) { continue; }
                if profile.task_config_file.is_some() && !matches!(task.category.as_str(), "test" | "validate") { continue; }
                text.push_str("Supplementary (not registered) ");
                text.push_str(&task_recommendation(task));
            }
        }
    }

    let active_runs: Vec<_> = crate::tasks::snapshots(project)
        .into_iter()
        .filter(|run| run.running)
        .collect();
    if !active_runs.is_empty() {
        text.push_str("Running tasks/servers (reuse instead of starting duplicates):\n");
        for run in &active_runs {
            text.push_str(&format!("- {} (state={}", run.name, run.state));
            if !run.urls.is_empty() {
                text.push_str(", urls=");
                text.push_str(&run.urls.join(", "));
            }
            text.push_str(")\n");
        }
    }

    let browser_tabs = crate::browser::open_tab_snapshots(project);
    if !browser_tabs.is_empty() {
        text.push_str("Open internal browser tabs in ce-ade:\n");
        for tab in &browser_tabs {
            text.push_str(&format!("- [{}] {}", tab.key, tab.url));
            if !tab.title.is_empty() {
                text.push_str(&format!(" \"{}\"", tab.title));
            }
            if tab.active {
                text.push_str(" (active)");
            }
            text.push('\n');
        }
    }

    if !has_native_dev_app {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(
            "Internal editor browser (ce-ade-browser MCP): You have access to open and inspect local web applications directly inside ce-ade's built-in browser (`list_browsers`, `open_browser`, `navigate_browser`, `reload_browser`, `read_browser`, `inspect_browser`, `console_browser`, `click_browser`, `type_browser`, `select_browser`, `hover_browser`, `press_browser`, `scroll_browser`, `wait_browser`, `eval_browser`, `screenshot_browser`, `close_browser`). For responsive web app checks on Windows, use `list_browser_devices`, `devtools_browser` and `viewport_browser` to preview phone sizes, orientation, installed mode and keyboard. When building or reviewing a web app (when editing is permitted), reuse an already-running dev server URL or open browser tab (or start the dev server task via `tasks` MCP / command and wait until its localhost URL is ready), open or reload it in `ce-ade-browser`, wait for rendering (`wait_browser`), inspect controls/errors (`read_browser`, `console_browser` with `onlyErrors: true`), test the changed UI flow, and visually verify with `screenshot_browser`.\n",
        );
    }

    text
}

fn looks_like_dev_mcp(server: &McpServer) -> bool {
    if server.transport == "http" || server.transport == "sse" {
        let url = server.url.to_ascii_lowercase();
        return url.contains("127.0.0.1") || url.contains("localhost") || url.contains("[::1]");
    }
    let blob = format!("{} {}", server.command, server.args.join(" ")).to_ascii_lowercase();
    blob.contains("dev-server")
        || blob.contains("passage")
        || blob.contains("mcp/")
        || blob.contains("mcp\\")
}

fn parse_presentation(
    name: &str,
    value: Option<&serde_yaml::Value>,
    warnings: &mut Vec<String>,
) -> TaskPresentation {
    let mut presentation = TaskPresentation::default();
    let Some(map) = value.and_then(serde_yaml::Value::as_mapping) else {
        return presentation;
    };
    presentation.group = map
        .get("group")
        .and_then(value_text)
        .map(|group| group.trim().chars().take(80).collect())
        .unwrap_or_default();
    if let Some(reveal) = map.get("reveal").and_then(value_text) {
        match reveal.trim().to_ascii_lowercase().as_str() {
            "always" | "silent" | "never" => {
                presentation.reveal = reveal.trim().to_ascii_lowercase()
            }
            _ => warnings.push(format!(
                "\"{name}\" has presentation.reveal \"{reveal}\". Use always, silent, or never."
            )),
        }
    }
    presentation.focus = value_flag(map.get("focus")).unwrap_or(false);
    presentation.clear = value_flag(map.get("clear")).unwrap_or(false);
    presentation.close = value_flag(map.get("close")).unwrap_or(false);
    presentation
}

/// The background `endsPattern` from a VS Code problem matcher, so a copied task keeps its ready signal.
fn problem_matcher_end(value: Option<&serde_yaml::Value>) -> Option<String> {
    match value? {
        serde_yaml::Value::Sequence(items) => items
            .iter()
            .find_map(|item| problem_matcher_end(Some(item))),
        serde_yaml::Value::Mapping(map) => {
            let ends = yaml_map(map, "background")?.get("endsPattern")?;
            match ends {
                serde_yaml::Value::Mapping(pattern) => pattern.get("regexp").and_then(value_text),
                other => value_text(other),
            }
        }
        _ => None,
    }
}

/// Drops unknown and circular dependencies, then tasks left with nothing to run.
fn resolve_dependencies(tasks: &mut Vec<ProjectTask>, warnings: &mut Vec<String>) {
    let names: Vec<String> = tasks.iter().map(|task| task.name.clone()).collect();
    for task in tasks.iter_mut() {
        let own = task.name.clone();
        let mut kept = Vec::new();
        for dependency in task.depends_on.drain(..) {
            if dependency.eq_ignore_ascii_case(&own) {
                warnings.push(format!(
                    "\"{own}\" depends on itself. That dependency is ignored."
                ));
                continue;
            }
            match names
                .iter()
                .find(|name| name.eq_ignore_ascii_case(&dependency))
            {
                Some(name) => kept.push(name.clone()),
                None => warnings.push(format!(
                    "\"{own}\" depends on \"{dependency}\", which is not in tasks.yml."
                )),
            }
        }
        task.depends_on = kept;
    }

    let index: HashMap<String, usize> = names
        .iter()
        .enumerate()
        .map(|(position, name)| (name.clone(), position))
        .collect();
    let mut state = vec![0u8; tasks.len()];
    for start in 0..tasks.len() {
        if state[start] == 0 {
            break_cycles(start, tasks, &index, &mut state, warnings);
        }
    }

    loop {
        let before = tasks.len();
        let mut dropped = Vec::new();
        tasks.retain(|task| {
            let keep = !task.command.is_empty() || !task.depends_on.is_empty();
            if !keep {
                dropped.push(task.name.clone());
            }
            keep
        });
        if tasks.len() == before {
            break;
        }
        for name in &dropped {
            warnings.push(format!("\"{name}\" has nothing left to run."));
        }
        for task in tasks.iter_mut() {
            task.depends_on
                .retain(|dependency| !dropped.contains(dependency));
        }
    }
}

fn break_cycles(
    at: usize,
    tasks: &mut [ProjectTask],
    index: &HashMap<String, usize>,
    state: &mut [u8],
    warnings: &mut Vec<String>,
) {
    state[at] = 1;
    let dependencies = tasks[at].depends_on.clone();
    let mut kept = Vec::new();
    for dependency in dependencies {
        let Some(&next) = index.get(&dependency) else {
            continue;
        };
        if state[next] == 1 {
            warnings.push(format!(
                "\"{}\" and \"{dependency}\" depend on each other. \"{}\" skips \"{dependency}\".",
                tasks[at].name, tasks[at].name
            ));
            continue;
        }
        if state[next] == 0 {
            break_cycles(next, tasks, index, state, warnings);
        }
        kept.push(dependency);
    }
    tasks[at].depends_on = kept;
    state[at] = 2;
}

fn quote_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".into();
    }
    let quoted = arg.starts_with('"') || arg.starts_with('\'');
    if !quoted && arg.chars().any(char::is_whitespace) {
        format!("\"{arg}\"")
    } else {
        arg.to_string()
    }
}

pub fn parse_mcp(text: &str) -> Result<Vec<McpServer>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let value: Value =
        serde_json::from_str(text).map_err(|error| format!(".ce-ade/mcp.json: {error}"))?;
    let Some(root) = value.as_object() else {
        return Err(".ce-ade/mcp.json must be an object.".into());
    };
    let Some(servers) = root.get("mcpServers") else {
        return Ok(Vec::new());
    };
    let raw = match servers {
        Value::Array(items) => items.iter().filter_map(server_from_array_item).collect(),
        Value::Object(map) => map
            .iter()
            .filter_map(|(name, spec)| server_from_named(name, spec))
            .collect(),
        Value::Null => Vec::new(),
        _ => return Err(".ce-ade/mcp.json mcpServers must be an object or a list.".into()),
    };
    Ok(app_settings::normalize_mcp_servers(raw))
}

fn summarize(servers: &[McpServer]) -> Vec<ProjectMcp> {
    servers
        .iter()
        .map(|server| ProjectMcp {
            name: server.name.clone(),
            transport: server.transport.clone(),
            enabled: server.enabled,
        })
        .collect()
}

fn require_dir(project: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(project);
    if path.is_dir() {
        Ok(path)
    } else {
        Err(format!("Folder does not exist: {}", path.display()))
    }
}

fn tasks_path(root: &Path) -> Option<PathBuf> {
    let yml = root.join(".ce-ade").join("tasks.yml");
    if yml.is_file() {
        return Some(yml);
    }
    let yaml = root.join(".ce-ade").join("tasks.yaml");
    yaml.is_file().then_some(yaml)
}

fn read_limited(path: &Path, label: &str) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|error| format!("Could not read {label}: {error}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!("{label} is too large."));
    }
    fs::read_to_string(path).map_err(|error| format!("Could not read {label}: {error}"))
}

fn yaml_name(key: &serde_yaml::Value) -> String {
    let text = match key {
        serde_yaml::Value::String(text) => text.clone(),
        serde_yaml::Value::Number(number) => number.to_string(),
        _ => String::new(),
    };
    text.trim().chars().take(80).collect()
}

fn yaml_map<'a>(fields: &'a serde_yaml::Mapping, key: &str) -> Option<&'a serde_yaml::Mapping> {
    fields.get(key).and_then(serde_yaml::Value::as_mapping)
}

fn value_text(value: &serde_yaml::Value) -> Option<String> {
    match value {
        serde_yaml::Value::String(text) => Some(text.clone()),
        serde_yaml::Value::Number(number) => Some(number.to_string()),
        serde_yaml::Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

/// A string or a list of strings.
fn value_strings(value: Option<&serde_yaml::Value>) -> Vec<String> {
    let items: Vec<String> = match value {
        Some(serde_yaml::Value::Sequence(items)) => items.iter().filter_map(value_text).collect(),
        Some(other) => value_text(other).into_iter().collect(),
        None => Vec::new(),
    };
    items
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect()
}

fn value_flag(value: Option<&serde_yaml::Value>) -> Option<bool> {
    match value? {
        serde_yaml::Value::Bool(flag) => Some(*flag),
        serde_yaml::Value::String(text) => match text.trim().to_ascii_lowercase().as_str() {
            "true" | "yes" => Some(true),
            "false" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn is_hex_color(text: &str) -> bool {
    let Some(rest) = text.strip_prefix('#') else {
        return false;
    };
    matches!(rest.len(), 3 | 6 | 8) && rest.chars().all(|ch| ch.is_ascii_hexdigit())
}

fn server_from_array_item(item: &Value) -> Option<McpServer> {
    let name = item
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    server_from_named(name, item)
}

fn server_from_named(name: &str, spec: &Value) -> Option<McpServer> {
    let spec = spec.as_object()?;
    let name = spec
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(name)
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let command = json_text(spec.get("command"));
    let url = json_text(spec.get("url"));
    let transport = spec
        .get("type")
        .and_then(Value::as_str)
        .or_else(|| spec.get("transport").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let transport = match transport.as_str() {
        "http" | "sse" | "stdio" => transport,
        _ if !url.is_empty() => "http".to_string(),
        _ => "stdio".to_string(),
    };
    Some(McpServer {
        id: String::new(),
        name,
        enabled: spec.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        transport,
        command,
        args: json_strings(spec.get("args")),
        env: json_pairs(spec.get("env")),
        url,
        headers: json_pairs(spec.get("headers")),
    })
}

fn json_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.trim().to_string(),
        _ => String::new(),
    }
}

fn json_strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn json_pairs(value: Option<&Value>) -> Vec<McpPair> {
    match value {
        Some(Value::Object(map)) => map
            .iter()
            .map(|(name, item)| McpPair {
                name: name.clone(),
                value: pair_value(item),
            })
            .collect(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                Some(McpPair {
                    name,
                    value: item.get("value").map(pair_value).unwrap_or_default(),
                })
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn pair_value(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn changed_task_documents_are_reparsed() {
        let first = super::task_document("check: first").unwrap();
        assert_eq!(first["check"].as_str(), Some("first"));
        assert_eq!(super::task_document("check: other").unwrap()["check"].as_str(), Some("other"));
        assert!(super::task_document("check: [").is_err());
    }

    use super::{
        ParsedTasks, TaskPresentation, load, mcp_servers, merge_servers, parse_mcp, parse_tasks,
        project_key,
    };
    use crate::app_settings::{McpPair, McpServer};
    use std::path::PathBuf;

    const SAMPLE: &str = r##"
"Run Dev":
  command: "pnpm tauri dev"
  color: "#cef413"
"Cargo Audit":
  command: |
    cd src-tauri
    cargo audit --file "Cargo.lock"
  color: "#ffb22d"
  statusBar: true
"Broken":
  command: ""
"Plain": "pnpm test"
"##;

    fn root() -> PathBuf {
        std::env::temp_dir().join("ce-ade-tasks-root")
    }

    fn parse(text: &str) -> ParsedTasks {
        parse_tasks(text, &root()).unwrap()
    }

    #[test]
    fn task_sections_apply_group_defaults_and_keep_task_overrides() {
        let parsed = parse(r##"
"Groups":
  "Web UI":
    color: "#08CAB4"
    groupInTaskbar: false
"Tasks":
  Setup: pnpm install
  Dev:
    command: pnpm dev
    group: web ui
    presentation: { group: servers }
  Check:
    dependsOn: [Setup, Dev]
    group: { kind: Web UI, isDefault: true }
    color: "#cef413"
    showInStatusBar: false
"##);
        assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
        let [setup, dev, check] = &parsed.tasks[..] else { panic!("Expected three tasks") };
        assert_eq!(setup.name, "Setup");
        assert_eq!(dev.group, "web ui");
        assert_eq!(dev.color, "#08cab4");
        assert_eq!(dev.presentation.group, "servers");
        let data = serde_json::to_value(dev).unwrap();
        assert_eq!(data["groupOptions"]["name"], "Web UI");
        assert_eq!(data["groupOptions"]["color"], "#08cab4");
        assert_eq!(data["groupOptions"]["groupInTaskbar"], false);
        assert!(dev.status_bar);
        assert!(check.is_default && !check.status_bar);
        assert_eq!(check.color, "#cef413");
        assert_eq!(check.depends_on, ["Setup", "Dev"]);
    }

    #[test]
    fn invalid_group_settings_warn_without_dropping_tasks() {
        let parsed = parse(r#"
tasks:
  Check: { command: pnpm test, group: Tests }
  Dev: { command: pnpm dev, group: build }
groups:
  Tests: { color: red, groupInTaskbar: sometimes }
  Unused: []
"#);
        assert_eq!(parsed.warnings.len(), 3);
        assert_eq!(parsed.tasks.len(), 2);
        let check = &parsed.tasks[0];
        assert_eq!(check.color, super::DEFAULT_COLOR);
        assert!(check.group_options.as_ref().unwrap().group_in_taskbar);
        assert!(parsed.tasks[1].group_options.is_none());
    }

    #[test]
    fn section_names_still_work_as_flat_tasks() {
        let parsed = parse("Tasks: echo hello\nGroups: { dependsOn: Tasks }");
        assert!(parsed.warnings.is_empty());
        assert_eq!(parsed.tasks.len(), 2);
        assert_eq!(parsed.tasks[1].depends_on, ["Tasks"]);
    }

    #[test]
    fn tasks_keep_file_order_commands_and_colors() {
        let tasks = parse(SAMPLE).tasks;
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[0].name, "Run Dev");
        assert_eq!(tasks[0].command, "pnpm tauri dev");
        assert_eq!(tasks[0].color, "#cef413");
        assert!(tasks[0].status_bar);
        assert_eq!(
            tasks[1].command,
            "cd src-tauri\ncargo audit --file \"Cargo.lock\""
        );
        assert!(tasks[1].status_bar);
        assert_eq!(tasks[2].name, "Plain");
        assert_eq!(tasks[2].command, "pnpm test");
        assert_eq!(tasks[2].color, "#8fbce1");
    }

    #[test]
    fn an_old_file_loads_with_defaults() {
        let tasks = parse(SAMPLE).tasks;
        let task = &tasks[0];
        assert_eq!(task.group, "");
        assert!(task.depends_on.is_empty());
        assert_eq!(task.depends_order, "parallel");
        assert_eq!(task.presentation, TaskPresentation::default());
        assert_eq!(task.cwd, root().display().to_string());
        assert!(task.show_in_panel);
        assert!(!task.is_background);
        assert!(task.mcp_server.is_empty());
    }

    #[test]
    fn mcp_server_keys_are_read() {
        let parsed = parse(
            r#"
"Run Tauri":
  command: pnpm tauri dev
  mcpServer: ce-browser
"Run Dev":
  command: pnpm tauri dev
  startsMcp: true
"#,
        );
        assert_eq!(parsed.tasks[0].mcp_server, "ce-browser");
        assert_eq!(parsed.tasks[1].mcp_server, "*");
    }

    #[test]
    fn a_tauri_dev_task_is_chosen_for_a_project_mcp() {
        let tasks = parse(
            r#"
"Install Deps":
  command: pnpm install
"Run Dev":
  command: pnpm tauri dev
"Build":
  command: pnpm build:exe
"Check":
  command: pnpm ts:check
"#,
        )
        .tasks;
        assert_eq!(
            super::task_for_dev_server(&tasks, "ce-browser").as_deref(),
            Some("Run Dev")
        );
        let named = parse(
            r#"
"Run Tauri":
  command: pnpm tauri dev
"Build":
  command: pnpm build:exe
"#,
        )
        .tasks;
        assert_eq!(
            super::task_for_dev_server(&named, "ce-browser").as_deref(),
            Some("Run Tauri")
        );
        let explicit = parse(
            r#"
"Run Dev":
  command: pnpm tauri dev
"Launch App":
  command: pnpm start
  mcpServer: ce-browser
"#,
        )
        .tasks;
        assert_eq!(
            super::task_for_dev_server(&explicit, "ce-browser").as_deref(),
            Some("Launch App")
        );
    }

    #[test]
    fn task_guidance_wraps_and_unwraps() {
        let wrapped = format!(
            "{}Use the tasks MCP.\n{}hello",
            super::TASKS_LEAD,
            super::TASKS_END
        );
        assert_eq!(super::unwrap_task_guidance(&wrapped), "hello");
        assert_eq!(super::unwrap_task_guidance("hello"), "hello");
    }

    #[test]
    fn stdio_dev_mcp_guidance_explains_same_turn_dev_start_and_review() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ce-ade-guidance-{nanos}"));
        std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
        std::fs::write(
            root.join(".ce-ade").join("tasks.yml"),
            "\"Run Dev\":\n  command: pnpm tauri dev\n  isBackground: true\n  mcpServer: ce-ade\n",
        )
        .unwrap();
        std::fs::write(
            root.join(".ce-ade").join("mcp.json"),
            r#"{"mcpServers":{"ce-ade":{"command":"node","args":["mcp/dev-server.mjs"]}}}"#,
        )
        .unwrap();
        let guided = super::wrap_task_guidance(root.to_str().unwrap(), "verify ui");
        assert!(guided.contains("stdio MCP, connected in this session"), "{guided}");
        assert!(guided.contains("run_task \"Run Dev\""), "{guided}");
        assert!(guided.contains("in this same turn without asking the user"), "{guided}");
        assert!(!guided.contains("use the MCP tools on the next message"), "{guided}");
        assert_eq!(super::unwrap_task_guidance(&guided), "verify ui");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn context_recommends_classified_tasks_once_and_preserves_execution_conditions() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("ce-ade-recommendations-{nanos}"));
        std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
        std::fs::write(root.join(".ce-ade/tasks.yml"), r#"
TS Check:
  command: pnpm ts:check
  detail: Check frontend types
Rust Tests:
  command: cargo test
Run Dev:
  command: pnpm tauri dev
  isBackground: true
  mcpServer: ce-ade
Publish: pnpm publish:exe
Cargo Clean: cargo clean
Cargo Audit: cargo audit
Lint: pnpm lint
Alias: pnpm lint
Build Installer:
  command: pnpm build:exe
"#).unwrap();
        let guided = super::wrap_task_guidance(root.to_str().unwrap(), "review only");
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(guided.matches("- TS Check").count(), 1);
        let check = guided.lines().find(|line| line.starts_with("- TS Check")).unwrap();
        for expected in ["[Check]", "Check frontend types", "*.tsx", "after relevant edits"] {
            assert!(check.contains(expected), "{check}");
        }
        assert!(!guided.contains("- Alias"));
        for expected in ["Lint [Check]", "Cargo Audit [Dependency audit]", "Publish [Release]", "Cargo Clean [Maintenance]", "(background) starts MCP ce-ade", "Rust Tests [Test]", "Run Dev [Runtime server]", "Build Installer [Build]", "explicit release intent", "explicit cleanup intent", "waitSeconds: 20"] {
            assert!(guided.contains(expected), "{guided}");
        }
        assert_eq!(super::unwrap_task_guidance(&guided), "review only");
    }

    #[test]
    fn web_projects_get_internal_browser_guidance() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ce-ade-web-guidance-{nanos}"));
        std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
        std::fs::write(
            root.join(".ce-ade").join("tasks.yml"),
            "\"Dev\":\n  command: pnpm dev\n  isBackground: true\n",
        )
        .unwrap();
        let guided = super::wrap_task_guidance(root.to_str().unwrap(), "check the app");
        assert!(guided.contains("ce-ade-browser MCP"), "{guided}");
        assert!(guided.contains("open_browser"), "{guided}");
        assert!(guided.contains("inspect_browser"), "{guided}");
        assert!(!guided.contains("Do not open the Vite URL in a browser"), "{guided}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_bad_color_falls_back_and_a_bad_file_is_an_error() {
        let parsed = parse("\"Build\":\n  command: pnpm build\n  color: red\n");
        assert_eq!(parsed.tasks[0].color, "#8fbce1");
        assert_eq!(parsed.warnings.len(), 1);
        assert!(parse_tasks("- just a list", &root()).is_err());
        assert!(parse("").tasks.is_empty());
    }

    #[test]
    fn vs_code_keys_are_read() {
        let parsed = parse(
            r##"
"Build":
  command: cargo
  args: ["build", "--manifest-path", "${workspaceFolder}/my dir/Cargo.toml"]
  group: { kind: build, isDefault: true }
  detail: Release build
  options:
    cwd: src-tauri
    env: { RUST_LOG: info }
    statusbar: { hide: true, color: "#123456" }
  presentation: { group: dev, reveal: silent, close: true }
"Dev":
  command: pnpm dev
  isBackground: true
  problemMatcher:
    background: { endsPattern: "ready in \\d+" }
  show_in_taskbar: false
  showInPanel: false
  group: test
"##,
        );
        assert!(parsed.warnings.is_empty(), "{:?}", parsed.warnings);
        let build = &parsed.tasks[0];
        let root = root().display().to_string();
        assert_eq!(
            build.command,
            format!("cargo build --manifest-path \"{root}/my dir/Cargo.toml\"")
        );
        assert_eq!(build.group, "build");
        assert!(build.is_default);
        assert_eq!(build.detail, "Release build");
        assert!(build.cwd.ends_with("src-tauri"));
        assert_eq!(build.env[0].name, "RUST_LOG");
        assert!(!build.status_bar);
        assert_eq!(build.color, "#123456");
        assert_eq!(build.presentation.group, "dev");
        assert_eq!(build.presentation.reveal, "silent");
        assert!(build.presentation.close);
        let dev = &parsed.tasks[1];
        assert!(dev.is_background);
        assert_eq!(dev.ready_pattern, "ready in \\d+");
        assert!(!dev.status_bar);
        assert!(!dev.show_in_panel);
        assert_eq!(dev.group, "test");
    }

    #[test]
    fn parallel_services_keep_independent_working_directories() {
        let parsed = parse(r#"
Start Backend:
  command: doppler run -- pnpm run start
  isBackground: true
  showInTaskbar: false
  options:
    cwd: "${workspaceFolder}/backend"
Start Frontend:
  command: doppler run -- pnpm run dev
  isBackground: true
  showInTaskbar: false
  options:
    cwd: "${workspaceFolder}/frontend"
Run:
  dependsOn: ["Start Backend", "Start Frontend", "start backend"]
  showInTaskbar: true
"#);
        let tasks = parsed.tasks;
        assert_eq!(tasks.len(), 3);
        for (i, folder) in ["backend", "frontend"].into_iter().enumerate() {
            assert_eq!(std::path::Path::new(&tasks[i].cwd), root().join(folder));
            assert!(tasks[i].is_background && !tasks[i].status_bar);
        }
        assert_eq!(tasks[0].command, "doppler run -- pnpm run start");
        assert_eq!(tasks[1].command, "doppler run -- pnpm run dev");
        assert_eq!(tasks[2].depends_order, "parallel");
        assert_eq!(tasks[2].depends_on, vec!["Start Backend", "Start Frontend"]);
        assert!(tasks[2].status_bar);
        assert!(parsed.warnings.iter().any(|w| w.contains("more than once")));
    }

    #[test]
    fn compound_tasks_resolve_dependencies() {
        let parsed = parse(
            r#"
"All":
  dependsOn: ["dev", "Check", "Missing"]
  dependsOrder: sequence
"Dev": pnpm dev
"Check": pnpm check
"Self":
  dependsOn: Self
"#,
        );
        assert_eq!(parsed.tasks.len(), 3);
        let all = &parsed.tasks[0];
        assert!(all.command.is_empty());
        assert_eq!(all.depends_on, vec!["Dev", "Check"]);
        assert_eq!(all.depends_order, "sequence");
        assert!(
            parsed
                .warnings
                .iter()
                .any(|warning| warning.contains("Missing"))
        );
        assert!(
            parsed
                .warnings
                .iter()
                .any(|warning| warning.contains("itself"))
        );
    }

    #[test]
    fn cycles_are_broken() {
        let parsed = parse(
            r#"
"A":
  command: a
  dependsOn: B
"B":
  command: b
  dependsOn: A
"#,
        );
        assert_eq!(parsed.tasks.len(), 2);
        assert_eq!(parsed.tasks[0].depends_on, vec!["B"]);
        assert!(parsed.tasks[1].depends_on.is_empty());
        assert_eq!(parsed.warnings.len(), 1);
    }

    #[test]
    fn bad_values_fall_back_with_warnings() {
        let parsed = parse(
            r#"
"A":
  command: a
  dependsOrder: sideways
  readyPattern: "(["
  presentation: { reveal: loud }
"#,
        );
        let task = &parsed.tasks[0];
        assert_eq!(task.depends_order, "parallel");
        assert_eq!(task.ready_pattern, "");
        assert_eq!(task.presentation.reveal, "always");
        assert_eq!(parsed.warnings.len(), 3);
    }

    #[test]
    fn mcp_json_accepts_a_name_map_and_a_list() {
        let servers = parse_mcp(
            r#"{"mcpServers":{
                "local":{"command":"node","args":["srv.js"],"env":{"TOKEN":"secret"}},
                "remote":{"url":"https://example.com/mcp","headers":{"Authorization":"Bearer x"},"enabled":false}
            }}"#,
        )
        .unwrap();
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].name, "local");
        assert_eq!(servers[0].transport, "stdio");
        assert_eq!(servers[0].command, "node");
        assert_eq!(servers[0].args, vec!["srv.js"]);
        assert_eq!(servers[0].env[0].name, "TOKEN");
        assert_eq!(servers[0].env[0].value, "secret");
        assert_eq!(servers[1].transport, "http");
        assert!(!servers[1].enabled);
        assert_eq!(servers[1].headers[0].value, "Bearer x");

        let listed = parse_mcp(
            r#"{"mcpServers":[{"name":"local","type":"stdio","command":"node","env":[{"name":"TOKEN","value":"secret"}]}]}"#,
        )
        .unwrap();
        assert_eq!(listed[0].command, "node");
        assert_eq!(listed[0].env[0].value, "secret");
        assert!(parse_mcp(r#"{"mcpServers":"nope"}"#).is_err());
        assert!(parse_mcp("{}").unwrap().is_empty());
    }

    #[test]
    fn mcp_paths_expand_against_the_project() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ce-ade-mcp-paths-{nanos}"));
        std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
        std::fs::write(
            root.join(".ce-ade").join("mcp.json"),
            r#"{"mcpServers":{"ce-ade":{"command":"node","args":["${workspaceFolder}/mcp/dev-server.mjs","mcp/other.mjs","--stdio"],"env":{"ROOT":"${workspaceFolder}"}}}}"#,
        )
        .unwrap();
        let servers = mcp_servers(root.to_str().unwrap()).unwrap();
        let root_text = crate::files::display_path(&root)
            .display()
            .to_string()
            .replace('\\', "/");
        let script = servers[0].args[0].replace('\\', "/");
        let other = servers[0].args[1].replace('\\', "/");
        assert_eq!(servers[0].command, "node");
        assert!(
            script.starts_with(root_text.trim_end_matches('/')),
            "{script}"
        );
        assert!(script.ends_with("/mcp/dev-server.mjs"), "{script}");
        assert!(other.ends_with("/mcp/other.mjs"), "{other}");
        assert_eq!(servers[0].args[2], "--stdio");
        assert_eq!(servers[0].env[0].value.replace('\\', "/"), root_text);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_project_server_replaces_or_removes_the_global_one() {
        let global = vec![
            McpServer {
                name: "local".into(),
                command: "old".into(),
                ..McpServer::default()
            },
            McpServer {
                name: "kept".into(),
                command: "stay".into(),
                ..McpServer::default()
            },
        ];
        let project = vec![
            McpServer {
                name: "local".into(),
                command: "new".into(),
                env: vec![McpPair {
                    name: "A".into(),
                    value: "b".into(),
                }],
                ..McpServer::default()
            },
            McpServer {
                name: "kept".into(),
                enabled: false,
                command: "stay".into(),
                ..McpServer::default()
            },
        ];
        let merged = merge_servers(global, project);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].name, "local");
        assert_eq!(merged[0].command, "new");
    }

    #[test]
    fn a_missing_ce_ade_folder_is_reported() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ce-ade-project-ade-{nanos}"));
        std::fs::create_dir_all(&root).unwrap();
        let missing = load(root.to_str().unwrap()).unwrap();
        assert!(!missing.ade_dir);
        assert!(!missing.tasks_file);
        std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
        let empty = load(root.to_str().unwrap()).unwrap();
        assert!(empty.ade_dir);
        assert!(!empty.tasks_file);
        std::fs::write(
            root.join(".ce-ade").join("tasks.yml"),
            "\"Dev\":\n  command: pnpm dev\n",
        )
        .unwrap();
        let present = load(root.to_str().unwrap()).unwrap();
        assert!(present.ade_dir);
        assert!(present.tasks_file);
        assert_eq!(present.tasks[0].name, "Dev");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn project_keys_match_the_frontend() {
        #[cfg(windows)]
        assert_eq!(project_key("C:\\Repo\\"), "c:/repo");
        #[cfg(not(windows))]
        assert_eq!(project_key("/Repo/"), "/Repo");
    }
}
