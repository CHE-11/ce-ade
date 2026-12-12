//! Finds MCP servers already configured on this machine and in saved projects.
//!
//! The scan reads well-known config files from Cursor, Claude, VS Code, Codex,
//! Gemini, Windsurf, Zed, Continue, Cline, Copilot, and acpx, plus project
//! files such as `.cursor/mcp.json` and `.ce-ade/mcp.json`. Missing files are
//! skipped. A file that exists but cannot be parsed is reported as a note.

use std::collections::HashSet;
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::app_settings::{self, McpPair, McpServer};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_FOUND: usize = 200;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpServer {
    pub name: String,
    pub source: String,
    pub source_path: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<McpPair>,
    pub url: String,
    pub headers: Vec<McpPair>,
    pub enabled: bool,
    /// `found`, `missing`, `remote`, or `offline`.
    pub availability: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpDiscovery {
    pub servers: Vec<DiscoveredMcpServer>,
    pub scanned: Vec<String>,
    pub notes: Vec<String>,
}

struct Candidate {
    source: String,
    path: PathBuf,
    kind: FileKind,
    project: Option<PathBuf>,
}

#[derive(Clone, Copy)]
enum FileKind {
    Json,
    Yaml,
    Toml,
}

struct RawServer {
    name: String,
    enabled: bool,
    transport: String,
    command: String,
    args: Vec<String>,
    env: Vec<McpPair>,
    url: String,
    headers: Vec<McpPair>,
}

/// Scans known MCP config locations and the folders saved as projects.
pub fn discover(app: &AppHandle) -> Result<McpDiscovery, String> {
    let settings = app_settings::app_settings(app)?;
    let projects: Vec<(String, PathBuf)> = settings
        .projects
        .iter()
        .filter(|project| !project.path.trim().is_empty())
        .map(|project| {
            let label = if project.name.trim().is_empty() {
                folder_label(&project.path)
            } else {
                project.name.clone()
            };
            (label, PathBuf::from(&project.path))
        })
        .collect();
    Ok(scan(&projects))
}

fn scan(projects: &[(String, PathBuf)]) -> McpDiscovery {
    let mut servers = Vec::new();
    let mut scanned = Vec::new();
    let mut notes = Vec::new();
    let mut seen_paths = HashSet::new();
    let mut seen_servers = HashSet::new();

    for candidate in candidates(projects) {
        let key = path_key(&candidate.path);
        if !seen_paths.insert(key) {
            continue;
        }
        if !candidate.path.is_file() {
            continue;
        }
        scanned.push(candidate.path.display().to_string());
        match read_candidate(&candidate) {
            Ok(found) => {
                for raw in found {
                    if servers.len() >= MAX_FOUND {
                        notes.push(format!("Stopped after {MAX_FOUND} servers."));
                        return finish(servers, scanned, notes);
                    }
                    let Some(server) = finish_server(raw, &candidate) else {
                        continue;
                    };
                    let identity = format!(
                        "{}|{}|{}|{}|{}",
                        server.name.to_ascii_lowercase(),
                        server.command,
                        server.args.join("\u{1f}"),
                        server.url,
                        server.source_path
                    );
                    if seen_servers.insert(identity) {
                        servers.push(server);
                    }
                }
            }
            Err(error) => notes.push(format!("{}: {error}", candidate.path.display())),
        }
    }

    servers.sort_by(|left, right| {
        left.name
            .to_ascii_lowercase()
            .cmp(&right.name.to_ascii_lowercase())
            .then_with(|| left.source.cmp(&right.source))
    });
    finish(servers, scanned, notes)
}

fn finish(
    servers: Vec<DiscoveredMcpServer>,
    scanned: Vec<String>,
    notes: Vec<String>,
) -> McpDiscovery {
    McpDiscovery {
        servers,
        scanned,
        notes,
    }
}

fn candidates(projects: &[(String, PathBuf)]) -> Vec<Candidate> {
    let mut list = Vec::new();
    let home = home_dir();
    let roaming = roaming_dir();

    if let Some(home) = &home {
        push(&mut list, "Cursor", home.join(".cursor").join("mcp.json"), FileKind::Json, None);
        push(
            &mut list,
            "Claude Code",
            home.join(".claude.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Claude Code",
            home.join(".claude").join("settings.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Windsurf",
            home.join(".codeium").join("windsurf").join("mcp_config.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Gemini",
            home.join(".gemini").join("settings.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Codex",
            home.join(".codex").join("config.toml"),
            FileKind::Toml,
            None,
        );
        push(
            &mut list,
            "acpx",
            home.join(".acpx").join("config.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Continue",
            home.join(".continue").join("config.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Continue",
            home.join(".continue").join("config.yaml"),
            FileKind::Yaml,
            None,
        );
        push(
            &mut list,
            "Copilot",
            home.join(".copilot").join("mcp-config.json"),
            FileKind::Json,
            None,
        );
        push(
            &mut list,
            "Zed",
            home.join(".config").join("zed").join("settings.json"),
            FileKind::Json,
            None,
        );
    }

    if let Some(roaming) = &roaming {
        push(
            &mut list,
            "Claude Desktop",
            roaming.join("Claude").join("claude_desktop_config.json"),
            FileKind::Json,
            None,
        );
        for (source, folder) in [
            ("VS Code", "Code"),
            ("VS Code Insiders", "Code - Insiders"),
            ("Cursor", "Cursor"),
            ("Windsurf", "Windsurf"),
            ("VSCodium", "VSCodium"),
        ] {
            push(
                &mut list,
                source,
                roaming.join(folder).join("User").join("mcp.json"),
                FileKind::Json,
                None,
            );
            push(
                &mut list,
                source,
                roaming.join(folder).join("User").join("settings.json"),
                FileKind::Json,
                None,
            );
            push(
                &mut list,
                "Cline",
                roaming
                    .join(folder)
                    .join("User")
                    .join("globalStorage")
                    .join("saoudrizwan.claude-dev")
                    .join("settings")
                    .join("cline_mcp_settings.json"),
                FileKind::Json,
                None,
            );
        }
        push(
            &mut list,
            "Zed",
            roaming.join("Zed").join("settings.json"),
            FileKind::Json,
            None,
        );
    }

    for (label, root) in projects {
        if !root.is_dir() {
            continue;
        }
        let source = format!("Project · {label}");
        let project = Some(root.clone());
        for (relative, kind) in [
            (PathBuf::from(".ce-ade").join("mcp.json"), FileKind::Json),
            (PathBuf::from(".cursor").join("mcp.json"), FileKind::Json),
            (PathBuf::from(".vscode").join("mcp.json"), FileKind::Json),
            (PathBuf::from(".mcp.json"), FileKind::Json),
            (PathBuf::from("mcp.json"), FileKind::Json),
            (PathBuf::from(".gemini").join("settings.json"), FileKind::Json),
            (PathBuf::from(".acpxrc.json"), FileKind::Json),
            (PathBuf::from(".codex").join("config.toml"), FileKind::Toml),
        ] {
            push(&mut list, &source, root.join(relative), kind, project.clone());
        }
    }

    list
}

fn push(
    list: &mut Vec<Candidate>,
    source: &str,
    path: PathBuf,
    kind: FileKind,
    project: Option<PathBuf>,
) {
    list.push(Candidate {
        source: source.to_string(),
        path,
        kind,
        project,
    });
}

fn read_candidate(candidate: &Candidate) -> Result<Vec<RawServer>, String> {
    let text = read_text(&candidate.path)?;
    match candidate.kind {
        FileKind::Json => parse_json_servers(&text),
        FileKind::Yaml => parse_yaml_servers(&text),
        FileKind::Toml => Ok(parse_toml_servers(&text)),
    }
}

fn read_text(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|error| format!("Could not read: {error}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err("file is too large".into());
    }
    fs::read_to_string(path).map_err(|error| format!("Could not read: {error}"))
}

fn parse_json_servers(text: &str) -> Result<Vec<RawServer>, String> {
    let cleaned = strip_jsonc(text.trim_start_matches('\u{feff}'));
    if cleaned.trim().is_empty() {
        return Ok(Vec::new());
    }
    let value: Value =
        serde_json::from_str(&cleaned).map_err(|error| format!("invalid JSON: {error}"))?;
    Ok(servers_from_value(&value))
}

fn parse_yaml_servers(text: &str) -> Result<Vec<RawServer>, String> {
    let value: serde_yaml::Value =
        serde_yaml::from_str(text).map_err(|error| format!("invalid YAML: {error}"))?;
    let json = serde_json::to_value(value).map_err(|error| format!("invalid YAML: {error}"))?;
    Ok(servers_from_value(&json))
}

fn servers_from_value(value: &Value) -> Vec<RawServer> {
    let Some(object) = value.as_object() else {
        return match value {
            Value::Array(items) => items.iter().filter_map(server_from_array_item).collect(),
            _ => Vec::new(),
        };
    };
    for key in ["mcpServers", "servers", "context_servers", "mcp_servers"] {
        if let Some(found) = object.get(key) {
            return collect_servers(found);
        }
    }
    if let Some(mcp) = object.get("mcp") {
        if let Some(servers) = mcp.get("servers").or_else(|| mcp.get("mcpServers")) {
            return collect_servers(servers);
        }
    }
    Vec::new()
}

fn collect_servers(value: &Value) -> Vec<RawServer> {
    match value {
        Value::Array(items) => items.iter().filter_map(server_from_array_item).collect(),
        Value::Object(map) => map
            .iter()
            .filter_map(|(name, spec)| server_from_named(name, spec))
            .collect(),
        _ => Vec::new(),
    }
}

fn server_from_array_item(item: &Value) -> Option<RawServer> {
    let name = item.get("name").and_then(Value::as_str).unwrap_or("").trim();
    server_from_named(name, item)
}

fn server_from_named(name: &str, spec: &Value) -> Option<RawServer> {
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

    let (command, args, env_from_command) = command_parts(spec);
    let url = first_text(spec, &["url", "httpUrl", "serverUrl", "uri"]);
    let transport = transport_of(spec, &url, &command);
    let mut env = json_pairs(spec.get("env"));
    env.extend(env_from_command);
    let headers = json_pairs(spec.get("headers"));
    let disabled = spec.get("disabled").and_then(Value::as_bool) == Some(true)
        || spec.get("enabled").and_then(Value::as_bool) == Some(false);
    if command.is_empty() && url.is_empty() {
        return None;
    }
    Some(RawServer {
        name,
        enabled: !disabled,
        transport,
        command,
        args,
        env,
        url,
        headers,
    })
}

fn command_parts(spec: &serde_json::Map<String, Value>) -> (String, Vec<String>, Vec<McpPair>) {
    match spec.get("command") {
        Some(Value::String(text)) => (
            text.trim().to_string(),
            json_strings(spec.get("args")),
            Vec::new(),
        ),
        Some(Value::Array(items)) => {
            let mut parts: Vec<String> = items
                .iter()
                .filter_map(Value::as_str)
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect();
            if parts.is_empty() {
                return (String::new(), Vec::new(), Vec::new());
            }
            let command = parts.remove(0);
            parts.extend(json_strings(spec.get("args")));
            (command, parts, Vec::new())
        }
        Some(Value::Object(map)) => {
            let command = map
                .get("path")
                .or_else(|| map.get("command"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let args = json_strings(map.get("args"));
            let env = json_pairs(map.get("env"));
            (command, args, env)
        }
        _ => (String::new(), json_strings(spec.get("args")), Vec::new()),
    }
}

fn transport_of(spec: &serde_json::Map<String, Value>, url: &str, command: &str) -> String {
    let raw = spec
        .get("type")
        .and_then(Value::as_str)
        .or_else(|| spec.get("transport").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .replace('_', "-");
    match raw.as_str() {
        "http" | "streamable-http" | "streamablehttp" => "http".into(),
        "sse" => "sse".into(),
        "stdio" => "stdio".into(),
        _ if !url.is_empty() && command.is_empty() => "http".into(),
        _ => "stdio".into(),
    }
}

fn finish_server(mut raw: RawServer, candidate: &Candidate) -> Option<DiscoveredMcpServer> {
    let name = sanitize_name(&raw.name)?;
    if let Some(project) = &candidate.project {
        expand_for_project(project, &mut raw);
    }
    let probe = McpServer {
        name: name.clone(),
        enabled: raw.enabled,
        transport: raw.transport.clone(),
        command: raw.command.clone(),
        args: raw.args.clone(),
        env: raw.env.clone(),
        url: raw.url.clone(),
        headers: raw.headers.clone(),
        ..McpServer::default()
    };
    let normalized = app_settings::normalize_mcp_servers(vec![probe]);
    let server = normalized.into_iter().next()?;
    let (availability, detail) = inspect(&server);
    Some(DiscoveredMcpServer {
        name: server.name,
        source: candidate.source.clone(),
        source_path: candidate.path.display().to_string(),
        transport: server.transport,
        command: server.command,
        args: server.args,
        env: server.env,
        url: server.url,
        headers: server.headers,
        enabled: server.enabled,
        availability,
        detail,
    })
}

fn expand_for_project(root: &Path, server: &mut RawServer) {
    let root_text = root.display().to_string();
    server.command = resolve_project_path(root, &substitute(&server.command, &root_text));
    for arg in &mut server.args {
        *arg = resolve_project_path(root, &substitute(arg, &root_text));
    }
    server.url = substitute(&server.url, &root_text);
    for pair in &mut server.env {
        pair.value = substitute(&pair.value, &root_text);
    }
    for pair in &mut server.headers {
        pair.value = substitute(&pair.value, &root_text);
    }
}

fn substitute(text: &str, root: &str) -> String {
    text.replace("${workspaceFolder}", root)
        .replace("${workspaceRoot}", root)
}

fn resolve_project_path(root: &Path, text: &str) -> String {
    if !is_relative_path(text) {
        return text.to_string();
    }
    root.join(text).display().to_string()
}

fn is_relative_path(text: &str) -> bool {
    if text.is_empty() || text.starts_with('-') || text.contains("://") {
        return false;
    }
    let path = Path::new(text);
    !path.is_absolute() && (text.starts_with('.') || text.contains('/') || text.contains('\\'))
}

fn inspect(server: &McpServer) -> (String, String) {
    if server.transport == "http" || server.transport == "sse" {
        if let Some(addresses) = loopback_endpoints(&server.url) {
            let open = addresses.into_iter().any(|address| {
                TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok()
            });
            return if open {
                ("found".into(), "Listening".into())
            } else {
                ("offline".into(), "Not listening".into())
            };
        }
        return ("remote".into(), server.url.clone());
    }
    match crate::lsp::find_program(&server.command) {
        Some(path) => ("found".into(), path.display().to_string()),
        None => ("missing".into(), "Command not found".into()),
    }
}

fn loopback_endpoints(raw: &str) -> Option<Vec<SocketAddr>> {
    let url = url::Url::parse(raw).ok()?;
    let host = url.host_str()?.trim_matches(['[', ']']);
    let port = url.port_or_known_default()?;
    if host.eq_ignore_ascii_case("localhost") {
        return Some(vec![
            SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
        ]);
    }
    if host == "127.0.0.1" {
        return Some(vec![SocketAddr::from((Ipv4Addr::LOCALHOST, port))]);
    }
    if host.eq_ignore_ascii_case("::1") {
        return Some(vec![SocketAddr::from((Ipv6Addr::LOCALHOST, port))]);
    }
    None
}

fn sanitize_name(name: &str) -> Option<String> {
    let mut out = String::new();
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else if ch.is_whitespace() || matches!(ch, '/' | '\\' | ':') {
            if !out.is_empty() && !out.ends_with('-') {
                out.push('-');
            }
        }
        if out.len() >= 64 {
            break;
        }
    }
    let out = out
        .trim_matches(|ch| ch == '-' || ch == '.')
        .chars()
        .take(64)
        .collect::<String>();
    let mut chars = out.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphanumeric() {
        return None;
    }
    if !chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.')) {
        return None;
    }
    Some(out)
}

fn first_text(spec: &serde_json::Map<String, Value>, keys: &[&str]) -> String {
    for key in keys {
        if let Some(text) = spec.get(*key).and_then(Value::as_str) {
            let text = text.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }
    String::new()
}

fn json_strings(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(|item| item.trim().to_string())
            .filter(|item| !item.is_empty())
            .collect(),
        Some(Value::String(text)) => {
            let text = text.trim();
            if text.is_empty() {
                Vec::new()
            } else {
                vec![text.to_string()]
            }
        }
        _ => Vec::new(),
    }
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

fn strip_jsonc(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut index = 0;
    let mut in_string = false;
    let mut escape = false;
    while index < chars.len() {
        let ch = chars[index];
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            index += 1;
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '/' {
            index += 2;
            while index < chars.len() && chars[index] != '\n' {
                index += 1;
            }
            continue;
        }
        if ch == '/' && index + 1 < chars.len() && chars[index + 1] == '*' {
            index += 2;
            while index + 1 < chars.len() && !(chars[index] == '*' && chars[index + 1] == '/') {
                index += 1;
            }
            index = (index + 2).min(chars.len());
            continue;
        }
        out.push(ch);
        index += 1;
    }
    strip_trailing_commas(&out)
}

fn strip_trailing_commas(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut index = 0;
    let mut in_string = false;
    let mut escape = false;
    while index < chars.len() {
        let ch = chars[index];
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            index += 1;
            continue;
        }
        if ch == ',' {
            let mut look = index + 1;
            while look < chars.len() && chars[look].is_whitespace() {
                look += 1;
            }
            if look < chars.len() && (chars[look] == '}' || chars[look] == ']') {
                index += 1;
                continue;
            }
        }
        out.push(ch);
        index += 1;
    }
    out
}

fn parse_toml_servers(text: &str) -> Vec<RawServer> {
    let mut servers = Vec::new();
    let mut current: Option<RawServer> = None;
    let mut env_table = false;
    let mut array_key: Option<String> = None;
    let mut array_buf = String::new();

    let flush = |current: &mut Option<RawServer>, servers: &mut Vec<RawServer>| {
        if let Some(server) = current.take() {
            if !server.command.is_empty() || !server.url.is_empty() {
                servers.push(server);
            }
        }
    };

    for raw_line in text.lines() {
        let line = strip_toml_comment(raw_line).trim().to_string();
        if let Some(key) = array_key.as_mut() {
            array_buf.push(' ');
            array_buf.push_str(&line);
            if line.contains(']') {
                apply_toml_array(current.as_mut(), key, &array_buf);
                array_key = None;
                array_buf.clear();
            }
            continue;
        }
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') {
            let header = line.trim_matches(|ch| ch == '[' || ch == ']').trim();
            if let Some(rest) = header.strip_prefix("mcp_servers.") {
                if let Some(name) = rest.strip_suffix(".env") {
                    env_table = true;
                    if current.as_ref().map(|server| server.name.as_str()) != Some(unquote(name).as_str())
                    {
                        flush(&mut current, &mut servers);
                        current = Some(empty_raw(unquote(name)));
                    }
                    continue;
                }
                flush(&mut current, &mut servers);
                env_table = false;
                current = Some(empty_raw(unquote(rest)));
                continue;
            }
            flush(&mut current, &mut servers);
            env_table = false;
            continue;
        }
        let Some(server) = current.as_mut() else {
            continue;
        };
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim();
        if env_table {
            server.env.push(McpPair {
                name: unquote(key),
                value: unquote(value),
            });
            continue;
        }
        if value.starts_with('[') && !value.contains(']') {
            array_key = Some(key.to_string());
            array_buf = value.to_string();
            continue;
        }
        apply_toml_field(server, key, value);
    }
    flush(&mut current, &mut servers);
    servers
}

fn empty_raw(name: String) -> RawServer {
    RawServer {
        name,
        enabled: true,
        transport: "stdio".into(),
        command: String::new(),
        args: Vec::new(),
        env: Vec::new(),
        url: String::new(),
        headers: Vec::new(),
    }
}

fn apply_toml_field(server: &mut RawServer, key: &str, value: &str) {
    match key {
        "command" => server.command = unquote(value),
        "url" => {
            server.url = unquote(value);
            if server.command.is_empty() {
                server.transport = "http".into();
            }
        }
        "args" => server.args = parse_toml_string_array(value),
        "enabled" => server.enabled = value.trim() != "false",
        "disabled" => {
            if value.trim() == "true" {
                server.enabled = false;
            }
        }
        "type" | "transport" => {
            let kind = unquote(value).to_ascii_lowercase();
            server.transport = match kind.as_str() {
                "sse" => "sse".into(),
                "http" | "streamable-http" => "http".into(),
                _ => "stdio".into(),
            };
        }
        "env" => server.env.extend(parse_toml_inline_table(value)),
        "headers" | "http_headers" => server.headers.extend(parse_toml_inline_table(value)),
        _ => {}
    }
}

fn apply_toml_array(server: Option<&mut RawServer>, key: &str, value: &str) {
    let Some(server) = server else {
        return;
    };
    if key == "args" {
        server.args = parse_toml_string_array(value);
    }
}

fn parse_toml_string_array(value: &str) -> Vec<String> {
    let inner = value
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim();
    if inner.is_empty() {
        return Vec::new();
    }
    let mut items = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in inner.chars() {
        if let Some(mark) = quote {
            if ch == mark {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            continue;
        }
        if ch == ',' {
            let item = current.trim().to_string();
            if !item.is_empty() {
                items.push(item);
            }
            current.clear();
            continue;
        }
        current.push(ch);
    }
    let item = current.trim().to_string();
    if !item.is_empty() {
        items.push(item);
    }
    items
}

fn parse_toml_inline_table(value: &str) -> Vec<McpPair> {
    let inner = value
        .trim()
        .trim_start_matches('{')
        .trim_end_matches('}')
        .trim();
    if inner.is_empty() {
        return Vec::new();
    }
    inner
        .split(',')
        .filter_map(|part| {
            let (name, item) = part.split_once('=')?;
            Some(McpPair {
                name: unquote(name),
                value: unquote(item),
            })
        })
        .collect()
}

fn unquote(value: &str) -> String {
    let value = value.trim().trim_end_matches(',');
    if (value.starts_with('"') && value.ends_with('"') && value.len() >= 2)
        || (value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2)
    {
        value[1..value.len() - 1].to_string()
    } else {
        value.to_string()
    }
}

fn strip_toml_comment(line: &str) -> &str {
    let mut in_string = false;
    let mut quote = '"';
    for (index, ch) in line.char_indices() {
        if in_string {
            if ch == quote {
                in_string = false;
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            in_string = true;
            quote = ch;
            continue;
        }
        if ch == '#' {
            return &line[..index];
        }
    }
    line
}

fn home_dir() -> Option<PathBuf> {
    let primary = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(primary)
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn roaming_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        return std::env::var_os("APPDATA").map(PathBuf::from);
    }
    if cfg!(target_os = "macos") {
        return home_dir().map(|home| home.join("Library").join("Application Support"));
    }
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".config")))
}

fn folder_label(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string())
}

fn path_key(path: &Path) -> String {
    let text = path.display().to_string();
    if cfg!(windows) {
        text.to_ascii_lowercase()
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::{
        parse_json_servers, parse_toml_servers, parse_yaml_servers, sanitize_name, strip_jsonc,
    };

    #[test]
    fn reads_cursor_style_servers() {
        let servers = parse_json_servers(
            r#"{
              "mcpServers": {
                "github": { "command": "npx", "args": ["-y", "server-github"], "env": { "TOKEN": "x" } },
                "docs": { "url": "https://example.com/mcp", "type": "sse" }
              }
            }"#,
        )
        .unwrap();
        assert_eq!(servers.len(), 2);
        let github = servers.iter().find(|server| server.name == "github").unwrap();
        assert_eq!(github.command, "npx");
        assert_eq!(github.args, vec!["-y", "server-github"]);
        assert_eq!(github.env[0].name, "TOKEN");
        let docs = servers.iter().find(|server| server.name == "docs").unwrap();
        assert_eq!(docs.transport, "sse");
        assert_eq!(docs.url, "https://example.com/mcp");
    }

    #[test]
    fn reads_jsonc_and_vscode_servers() {
        let servers = parse_json_servers(
            r#"{
              // user servers
              "servers": {
                "ce-ade": { "type": "stdio", "command": "node", "args": ["mcp/dev-server.mjs"], },
              },
            }"#,
        )
        .unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].name, "ce-ade");
        assert_eq!(servers[0].command, "node");
    }

    #[test]
    fn reads_command_arrays_and_zed_objects() {
        let servers = parse_json_servers(
            r#"{
              "context_servers": {
                "local": { "command": ["npx", "-y", "pkg"] },
                "zed": { "command": { "path": "uvx", "args": ["tool"], "env": { "A": "1" } } }
              }
            }"#,
        )
        .unwrap();
        assert_eq!(servers.len(), 2);
        let local = servers.iter().find(|server| server.name == "local").unwrap();
        assert_eq!(local.command, "npx");
        assert_eq!(local.args, vec!["-y", "pkg"]);
        let zed = servers.iter().find(|server| server.name == "zed").unwrap();
        assert_eq!(zed.command, "uvx");
        assert_eq!(zed.env[0].value, "1");
    }

    #[test]
    fn reads_yaml_and_disabled_servers() {
        let servers = parse_yaml_servers(
            "mcpServers:\n  - name: docs\n    url: https://example.com/mcp\n    enabled: false\n",
        )
        .unwrap();
        assert_eq!(servers.len(), 1);
        assert!(!servers[0].enabled);
        assert_eq!(servers[0].transport, "http");
    }

    #[test]
    fn reads_codex_toml() {
        let servers = parse_toml_servers(
            r#"
model = "gpt"

[mcp_servers.github]
command = "npx"
args = [
  "-y",
  "server-github",
]
env = { TOKEN = "x" }

[mcp_servers.docs]
url = "https://example.com/mcp"
"#,
        );
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].name, "github");
        assert_eq!(servers[0].args, vec!["-y", "server-github"]);
        assert_eq!(servers[0].env[0].name, "TOKEN");
        assert_eq!(servers[1].url, "https://example.com/mcp");
        assert_eq!(servers[1].transport, "http");
    }

    #[test]
    fn finds_servers_in_a_project_folder() {
        let dir = std::env::temp_dir().join(format!("ce-ade-mcp-discover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".cursor")).unwrap();
        std::fs::write(
            dir.join(".cursor").join("mcp.json"),
            r#"{"mcpServers":{"demo":{"command":"node","args":["mcp/dev-server.mjs"]}}}"#,
        )
        .unwrap();
        let result = super::scan(&[("demo-project".into(), dir.clone())]);
        let _ = std::fs::remove_dir_all(&dir);
        let found = result
            .servers
            .iter()
            .find(|server| server.name == "demo" && server.source.contains("demo-project"))
            .expect("project server");
        assert_eq!(found.command, "node");
        assert!(found.args[0].contains("dev-server.mjs"));
        assert!(found.args[0].contains(&dir.display().to_string()) || found.args[0].ends_with("dev-server.mjs"));
    }

    #[test]
    fn sanitizes_names_and_keeps_comment_markers_in_strings() {
        assert_eq!(sanitize_name("Git Hub").as_deref(), Some("Git-Hub"));
        assert_eq!(sanitize_name("***"), None);
        let cleaned = strip_jsonc(r#"{ "url": "https://example.com/a//b" }"#);
        assert!(cleaned.contains("https://example.com/a//b"));
    }
}
