//! Project settings that live in `<project>/.ce-ade`.
//!
//! `tasks.yml` is a map of task name to command and color. `mcp.json` is the
//! MCP servers for this project, merged over the servers in ce-ade.json when
//! an agent starts.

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
pub struct ProjectTask {
    pub name: String,
    pub command: String,
    pub color: String,
    pub status_bar: bool,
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
    pub tasks_file: bool,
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

/// Stable file for the MCP document passed to acpx for one project.
pub fn mcp_state_path(project: &str) -> PathBuf {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in project_key(project).bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    app_settings::default_settings_folder()
        .join("state")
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
    let (tasks, tasks_error, tasks_file) = match tasks_path(&root) {
        Some(path) => match read_limited(&path, ".ce-ade/tasks.yml") {
            Ok(text) => match parse_tasks(&text) {
                Ok(tasks) => (tasks, None, true),
                Err(error) => (Vec::new(), Some(error), true),
            },
            Err(error) => (Vec::new(), Some(error), true),
        },
        None => (Vec::new(), None, false),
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
        tasks_file,
        mcp,
        mcp_error,
        mcp_file,
        ade_dir: root.join(".ce-ade").is_dir(),
    })
}

pub fn task_named(project: &str, name: &str) -> Result<ProjectTask, String> {
    let files = load(project)?;
    if let Some(error) = files.tasks_error {
        return Err(error);
    }
    files
        .tasks
        .into_iter()
        .find(|task| task.name == name)
        .ok_or_else(|| format!("No task named \"{name}\" in .ce-ade/tasks.yml."))
}

/// Servers from `.ce-ade/mcp.json`. A missing file is an empty list.
pub fn mcp_servers(project: &str) -> Result<Vec<McpServer>, String> {
    let root = require_dir(project)?;
    let path = root.join(".ce-ade").join("mcp.json");
    if !path.is_file() {
        return Ok(Vec::new());
    }
    parse_mcp(&read_limited(&path, ".ce-ade/mcp.json")?)
}

pub fn parse_tasks(text: &str) -> Result<Vec<ProjectTask>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let value: serde_yaml::Value =
        serde_yaml::from_str(text).map_err(|error| format!(".ce-ade/tasks.yml: {error}"))?;
    if value.is_null() {
        return Ok(Vec::new());
    }
    let Some(map) = value.as_mapping() else {
        return Err(".ce-ade/tasks.yml must be a map of task names.".into());
    };
    let mut tasks = Vec::new();
    let mut names = std::collections::HashSet::new();
    for (key, spec) in map {
        if tasks.len() >= MAX_TASKS {
            break;
        }
        let name = yaml_name(key);
        if name.is_empty() || !names.insert(name.to_ascii_lowercase()) {
            continue;
        }
        let Some(command) = task_command(spec) else {
            continue;
        };
        if command.is_empty() || command.len() > MAX_COMMAND || command.chars().any(|ch| ch == '\0')
        {
            continue;
        }
        let (color, status_bar) = match spec {
            serde_yaml::Value::Mapping(fields) => (task_color(fields), task_status_bar(fields)),
            _ => (DEFAULT_COLOR.to_string(), false),
        };
        tasks.push(ProjectTask {
            name,
            command,
            color,
            status_bar,
        });
    }
    Ok(tasks)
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

fn task_command(spec: &serde_yaml::Value) -> Option<String> {
    match spec {
        serde_yaml::Value::String(command) => Some(command.trim().to_string()),
        serde_yaml::Value::Mapping(fields) => {
            yaml_text(fields, "command").map(|command| command.trim().to_string())
        }
        _ => None,
    }
}

fn task_color(fields: &serde_yaml::Mapping) -> String {
    match yaml_text(fields, "color") {
        Some(color) if is_hex_color(color.trim()) => color.trim().to_ascii_lowercase(),
        _ => DEFAULT_COLOR.to_string(),
    }
}

fn task_status_bar(fields: &serde_yaml::Mapping) -> bool {
    yaml_flag(fields, "statusBar") || yaml_flag(fields, "status_bar")
}

fn yaml_text(fields: &serde_yaml::Mapping, key: &str) -> Option<String> {
    match fields.get(serde_yaml::Value::String(key.to_string()))? {
        serde_yaml::Value::String(text) => Some(text.clone()),
        serde_yaml::Value::Number(number) => Some(number.to_string()),
        serde_yaml::Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

fn yaml_flag(fields: &serde_yaml::Mapping, key: &str) -> bool {
    match fields.get(serde_yaml::Value::String(key.to_string())) {
        Some(serde_yaml::Value::Bool(flag)) => *flag,
        Some(serde_yaml::Value::String(text)) => {
            matches!(text.trim().to_ascii_lowercase().as_str(), "true" | "yes")
        }
        _ => false,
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
    use super::{load, merge_servers, parse_mcp, parse_tasks, project_key};
    use crate::app_settings::{McpPair, McpServer};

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

    #[test]
    fn tasks_keep_file_order_commands_and_colors() {
        let tasks = parse_tasks(SAMPLE).unwrap();
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[0].name, "Run Dev");
        assert_eq!(tasks[0].command, "pnpm tauri dev");
        assert_eq!(tasks[0].color, "#cef413");
        assert!(!tasks[0].status_bar);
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
    fn a_bad_color_falls_back_and_a_bad_file_is_an_error() {
        let tasks = parse_tasks("\"Build\":\n  command: pnpm build\n  color: red\n").unwrap();
        assert_eq!(tasks[0].color, "#8fbce1");
        assert!(parse_tasks("- just a list").is_err());
        assert!(parse_tasks("").unwrap().is_empty());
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
