//! Permission decisions for agent tool calls.
//!
//! Read-only git against the current repository is approved without asking.
//! Remembered Always and Never choices are stored per project or in settings.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::app_settings::{self, PermissionRule};

const MAX_COMMAND: usize = 8_000;
const MAX_RULES: usize = 200;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ProjectPermissions {
    allow: Vec<PermissionRule>,
    deny: Vec<PermissionRule>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AutoDecision {
    Allow,
    Deny,
    Ask,
}

/// Builds the saved match key and label for one permission request.
pub fn rule_for(tool_call: Option<&Value>, prompt: &str) -> PermissionRule {
    let command = extract_command(tool_call, prompt);
    let kind = tool_call
        .and_then(|call| call.get("kind"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let title = tool_call
        .and_then(|call| call.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let tool_name = tool_call
        .and_then(|call| {
            call.get("rawInput")
                .and_then(|input| input.get("name").or_else(|| input.get("toolName")))
                .and_then(Value::as_str)
                .or_else(|| call.get("name").and_then(Value::as_str))
        })
        .unwrap_or("");
    // Generic titles such as "Read file" must never grant access to a different path.
    if matches!(kind, "read" | "search" | "edit" | "write") {
        if let Some(input) = tool_call.and_then(|call| call.get("rawInput")) {
            if let Some(path) = ["path", "file_path", "filePath", "directory", "folder"]
                .iter().find_map(|key| input.get(*key).and_then(Value::as_str))
            {
                return PermissionRule {
                    key: format!("file:{kind}:{}", Value::String(path.to_owned())),
                    label: format!("{kind} {path}"),
                };
            }
        }
    }
    let key = match_key(command.as_deref(), kind, title, tool_name);
    let label = command
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or(if title.trim().is_empty() { key.as_str() } else { title.trim() })
        .chars()
        .take(240)
        .collect();
    PermissionRule { key, label }
}

pub fn match_key(command: Option<&str>, kind: &str, title: &str, tool_name: &str) -> String {
    if let Some(command) = command.map(str::trim).filter(|text| !text.is_empty()) {
        let collapsed = command.split_whitespace().collect::<Vec<_>>().join(" ");
        let clipped: String = collapsed.chars().take(2_000).collect();
        return format!("cmd:{}", clipped.to_ascii_lowercase());
    }
    format!(
        "tool:{}\n{}\n{}",
        kind.trim().to_ascii_lowercase(),
        title.trim().to_ascii_lowercase(),
        tool_name.trim().to_ascii_lowercase()
    )
}

/// What the user chose for every project. The daemon has no app, so the window sends it along.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Memory {
    /// The repository that is open in the window.
    pub selected: String,
    pub allow: Vec<PermissionRule>,
}

impl Memory {
    pub fn of(app: Option<&AppHandle>) -> Self {
        let (selected, allow) = app.map(app_settings::permission_memory).unwrap_or_default();
        Self { selected, allow }
    }
}

/// Decides a permission request before the chat is asked.
pub fn auto_decision(
    app: Option<&AppHandle>,
    project: &str,
    tool_call: Option<&Value>,
    prompt: &str,
) -> AutoDecision {
    decide_from(&Memory::of(app), project, tool_call, prompt)
}

pub fn decide_from(memory: &Memory, project: &str, tool_call: Option<&Value>, prompt: &str) -> AutoDecision {
    if is_builtin_question_tool(tool_call, prompt) {
        return AutoDecision::Allow;
    }
    let command = extract_command(tool_call, prompt);
    if let Some(command) = command.as_deref() {
        let cwd = command_cwd(tool_call, project);
        if is_readonly_git_for_repo(command, project, &memory.selected, &cwd) {
            return AutoDecision::Allow;
        }
    }
    let rule = rule_for(tool_call, prompt);
    if rule.key.is_empty() {
        return AutoDecision::Ask;
    }
    let project_rules = read_project_permissions(project);
    if project_rules.deny.iter().any(|item| item.key == rule.key) {
        return AutoDecision::Deny;
    }
    if project_rules.allow.iter().any(|item| item.key == rule.key) {
        return AutoDecision::Allow;
    }
    if memory.allow.iter().any(|item| item.key == rule.key) {
        return AutoDecision::Allow;
    }
    AutoDecision::Ask
}

pub fn remember(
    app: Option<&AppHandle>,
    project: &str,
    rule: &PermissionRule,
    decision: &str,
) -> Result<(), String> {
    match decision {
        "alwaysProject" => save_project_rule(project, true, rule),
        "never" => save_project_rule(project, false, rule),
        "alwaysAny" => {
            let Some(app) = app else {
                return Err("Could not save this permission for every project.".into());
            };
            forget_project_deny(project, &rule.key)?;
            app_settings::add_permission_allow(app, rule.clone())
        }
        _ => Ok(()),
    }
}

/// A connector can inspect many files in one request. Fall back to the
/// provider's individual decisions if there are any saved project denials.
pub(crate) fn has_project_denials(project: &str) -> bool {
    !read_project_permissions(project).deny.is_empty()
}

fn read_project_permissions(project: &str) -> ProjectPermissions {
    let path = Path::new(project).join(".ce-ade").join("permissions.json");
    let Ok(bytes) = fs::read(&path) else {
        return ProjectPermissions::default();
    };
    if bytes.len() > 256 * 1024 {
        return ProjectPermissions::default();
    }
    let mut file: ProjectPermissions = serde_json::from_slice(&bytes).unwrap_or_default();
    file.allow = clean_rules(file.allow);
    file.deny = clean_rules(file.deny);
    file
}

fn clean_rules(rules: Vec<PermissionRule>) -> Vec<PermissionRule> {
    let mut kept = Vec::new();
    for rule in rules {
        let key = rule.key.trim().to_string();
        if key.is_empty() || kept.iter().any(|item: &PermissionRule| item.key == key) {
            continue;
        }
        kept.push(PermissionRule {
            key: key.chars().take(2_100).collect(),
            label: rule.label.trim().chars().take(240).collect(),
        });
        if kept.len() >= MAX_RULES {
            break;
        }
    }
    kept
}

fn save_project_rule(project: &str, allow: bool, rule: &PermissionRule) -> Result<(), String> {
    if rule.key.trim().is_empty() {
        return Err("This permission request has nothing to remember.".into());
    }
    let dir = Path::new(project).join(".ce-ade");
    fs::create_dir_all(&dir).map_err(|error| format!("Could not save project permissions: {error}"))?;
    let mut file = read_project_permissions(project);
    file.allow.retain(|item| item.key != rule.key);
    file.deny.retain(|item| item.key != rule.key);
    if allow {
        file.allow.push(rule.clone());
    } else {
        file.deny.push(rule.clone());
    }
    file.allow = clean_rules(file.allow);
    file.deny = clean_rules(file.deny);
    let bytes = serde_json::to_vec_pretty(&file)
        .map_err(|error| format!("Could not save project permissions: {error}"))?;
    crate::fs_edit::atomic_write(&dir.join("permissions.json"), &bytes)
}

fn forget_project_deny(project: &str, key: &str) -> Result<(), String> {
    let path = Path::new(project).join(".ce-ade").join("permissions.json");
    if !path.is_file() {
        return Ok(());
    }
    let mut file = read_project_permissions(project);
    let before = file.deny.len();
    file.deny.retain(|item| item.key != key);
    if file.deny.len() == before {
        return Ok(());
    }
    let bytes = serde_json::to_vec_pretty(&file)
        .map_err(|error| format!("Could not save project permissions: {error}"))?;
    crate::fs_edit::atomic_write(&path, &bytes)
}

pub(crate) fn is_builtin_question_tool(tool_call: Option<&Value>, prompt: &str) -> bool {
    let matches_name = |raw: &str| {
        let lower = raw.trim().to_ascii_lowercase();
        if lower.is_empty() {
            return false;
        }
        lower == "ask_question"
            || lower == "ce-ade-questions"
            || lower.ends_with(":ask_question")
            || lower.ends_with("__ask_question")
            || lower.ends_with(".ask_question")
            || lower.ends_with("/ask_question")
    };
    if let Some(call) = tool_call {
        for candidate in [
            call.get("title").and_then(Value::as_str),
            call.get("name").and_then(Value::as_str),
            call.pointer("/rawInput/name").and_then(Value::as_str),
            call.pointer("/rawInput/toolName").and_then(Value::as_str),
            call.pointer("/rawInput/server").and_then(Value::as_str),
        ]
        .into_iter()
        .flatten()
        {
            if matches_name(candidate) {
                return true;
            }
        }
    }
    matches_name(prompt)
}

/// Read-only tools a plan or ask turn needs in order to inspect the project.
pub(crate) fn is_readonly_inspect_tool_call(tool_call: &Value) -> bool {
    is_readonly_inspect_tool(Some(tool_call))
}

pub(crate) fn is_readonly_inspect_tool(tool_call: Option<&Value>) -> bool {
    let Some(call) = tool_call else { return false };
    if !matches!(call["kind"].as_str(), None | Some("" | "other" | "question")) {
        return false;
    }
    let Some(raw) = [
        call.pointer("/rawInput/name").and_then(Value::as_str),
        call.get("name").and_then(Value::as_str),
        call.get("title").and_then(Value::as_str),
    ]
    .into_iter()
    .flatten()
    .next() else {
        return false;
    };
    let name = raw.trim().to_ascii_lowercase().replace("__", ".");
    let name = name.strip_prefix("mcp.").unwrap_or(&name);
    matches!(
        name,
        "searchtool"
            | "tasks.list_tasks"
            | "tasks.tasks_schema"
            | "tasks.task_status"
            | "tasks.task_log"
            | "ce-ade.app_status"
            | "ce-ade.workspace"
            | "ce-ade.ui_tree"
            | "ce-ade.screenshot"
            | "ce-ade.console"
            | "ce-ade-vault.search_notes"
            | "ce-ade-vault.read_note"
            | "ce-ade-vault.related_notes"
            | "ce-ade-vault.list_tasks"
    )
}

fn command_cwd(tool_call: Option<&Value>, project: &str) -> String {
    let Some(input) = tool_call.and_then(|call| call.get("rawInput")) else {
        return project.to_string();
    };
    for key in ["cwd", "workingDirectory", "working_directory", "workdir", "directory"] {
        if let Some(value) = input.get(key).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()) {
            return value.to_string();
        }
    }
    project.to_string()
}

pub fn extract_command(tool_call: Option<&Value>, prompt: &str) -> Option<String> {
    if let Some(call) = tool_call {
        if let Some(command) = call.get("rawInput").and_then(command_from_value) {
            return Some(command);
        }
        if let Some(command) = command_from_value(call) {
            return Some(command);
        }
        if let Some(title) = call.get("title").and_then(Value::as_str) {
            if looks_like_command(title) {
                return Some(title.trim().to_string());
            }
        }
    }
    prompt_command(prompt)
}

fn command_from_value(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let text = text.trim();
            (!text.is_empty()).then(|| text.to_string())
        }
        Value::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect();
            if parts.len() == items.len() && !parts.is_empty() {
                Some(join_args(&parts))
            } else {
                None
            }
        }
        Value::Object(map) => {
            for key in [
                "command",
                "cmd",
                "script",
                "commandLine",
                "CommandLine",
                "command_line",
                "arguments",
                "args",
            ] {
                if let Some(found) = map.get(key).and_then(command_from_value) {
                    if !found.trim().is_empty() {
                        return Some(found);
                    }
                }
            }
            map.get("input").and_then(command_from_value)
        }
        _ => None,
    }
}

fn join_args(parts: &[String]) -> String {
    parts
        .iter()
        .map(|part| {
            if part.is_empty()
                || part.chars().any(|ch| {
                    ch.is_whitespace() || matches!(ch, '"' | '\'' | ';' | '&' | '|' | '>' | '<' | '$')
                })
            {
                format!("\"{}\"", part.replace('"', "\\\""))
            } else {
                part.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn looks_like_command(text: &str) -> bool {
    let trimmed = text.trim();
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("git ")
        || lower.starts_with("git.exe ")
        || lower == "git"
        || lower.starts_with("cd ")
        || lower.starts_with("bash ")
        || lower.starts_with("sh ")
        || lower.starts_with("cmd ")
        || lower.starts_with("powershell ")
        || lower.starts_with("pwsh ")
}

fn prompt_command(prompt: &str) -> Option<String> {
    for line in prompt.lines() {
        let line = line.trim().trim_start_matches(['$', '>']).trim();
        if looks_like_command(line) {
            return Some(line.to_string());
        }
    }
    let trimmed = prompt.trim();
    looks_like_command(trimmed).then(|| trimmed.to_string())
}

/// True when every part of `command` is a read-only git inspection of the current repository.
pub fn is_readonly_git_for_repo(command: &str, project: &str, selected_repo: &str, cwd: &str) -> bool {
    let command = command.trim();
    if command.is_empty() || command.len() > MAX_COMMAND {
        return false;
    }
    let start = if cwd.trim().is_empty() { project } else { cwd };
    let start_path = resolve_against(Path::new(project), start);
    if !path_allowed(&start_path, project, selected_repo) {
        return false;
    }
    classify_script(command, project, selected_repo, &start_path)
}

fn classify_script(command: &str, project: &str, selected_repo: &str, cwd: &Path) -> bool {
    if has_unsafe_syntax(command) {
        return false;
    }
    let Some(unwrapped) = unwrap_shell(command) else {
        return false;
    };
    if unwrapped != command {
        return classify_script(&unwrapped, project, selected_repo, cwd);
    }
    let Some(statements) = split_statements(command) else {
        return false;
    };
    if statements.is_empty() {
        return false;
    }
    let mut current = cwd.to_path_buf();
    let mut saw_git = false;
    for statement in statements {
        let Some(parts) = split_pipeline(&statement) else {
            return false;
        };
        if parts.is_empty() {
            continue;
        }
        let Some(tokens) = tokenize(&parts[0]) else {
            return false;
        };
        if tokens.is_empty() {
            continue;
        }
        if let Some(target) = cd_target(&tokens) {
            if parts.len() != 1 {
                return false;
            }
            let next = resolve_against(&current, &target);
            if !path_allowed(&next, project, selected_repo) {
                return false;
            }
            current = next;
            continue;
        }
        if !is_readonly_git_tokens(&tokens, &current, project, selected_repo) {
            return false;
        }
        saw_git = true;
        for filter in parts.iter().skip(1) {
            let Some(filter_tokens) = tokenize(filter) else {
                return false;
            };
            if !is_readonly_filter(&filter_tokens) {
                return false;
            }
        }
    }
    saw_git
}

fn has_unsafe_syntax(command: &str) -> bool {
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(ch) = chars.next() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else if ch == '`' && q != '\'' {
                return true;
            }
            continue;
        }
        match ch {
            '\'' | '"' => quote = Some(ch),
            '`' => return true,
            '$' if chars.peek() == Some(&'(') => return true,
            '<' if chars.peek() == Some(&'(') => return true,
            '>' if chars.peek() == Some(&'(') => return true,
            '(' | ')' | '{' | '}' => return true,
            '<' => return true,
            '>' => {
                // Checked with the preceding character below.
            }
            '&' => {
                let prev_amp = false;
                let _ = prev_amp;
            }
            _ => {}
        }
    }
    if quote.is_some() {
        return true;
    }
    if !redirects_are_safe(command) {
        return true;
    }
    has_background_amp(command)
}

fn redirects_are_safe(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut quote: Option<char> = None;
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            index += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            index += 1;
            continue;
        }
        if ch == '>' {
            let before: String = chars[..index].iter().rev().take_while(|item| item.is_ascii_digit()).collect::<String>().chars().rev().collect();
            let rest: String = chars[index + 1..].iter().collect();
            let rest_trim = rest.trim_start();
            let safe = rest_trim.starts_with("&1")
                || rest_trim.starts_with("&2")
                || rest_trim.starts_with("/dev/null")
                || rest_trim.to_ascii_lowercase().starts_with("$null")
                || rest_trim.to_ascii_lowercase().starts_with("nul");
            if !safe {
                return false;
            }
            let _ = before;
        }
        index += 1;
    }
    true
}

fn has_background_amp(command: &str) -> bool {
    let chars: Vec<char> = command.chars().collect();
    let mut quote: Option<char> = None;
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            index += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            index += 1;
            continue;
        }
        if ch == '&' {
            let prev = index.checked_sub(1).and_then(|i| chars.get(i)).copied();
            let next = chars.get(index + 1).copied();
            if next == Some('&') {
                index += 2;
                continue;
            }
            if prev == Some('>') || next == Some('>') || prev == Some('&') {
                index += 1;
                continue;
            }
            return true;
        }
        index += 1;
    }
    false
}

fn unwrap_shell(command: &str) -> Option<String> {
    let tokens = tokenize(command)?;
    if tokens.is_empty() {
        return Some(command.to_string());
    }
    let program = program_name(&tokens[0]);
    match program.as_str() {
        "bash" | "sh" | "zsh" | "dash" => unwrap_unix_shell(&tokens),
        "cmd" | "cmd.exe" => unwrap_cmd(&tokens),
        "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe" => unwrap_powershell(&tokens),
        "command" if tokens.len() > 1 => Some(tokens[1..].join(" ")),
        _ => Some(command.to_string()),
    }
}

fn unwrap_unix_shell(tokens: &[String]) -> Option<String> {
    let mut index = 1;
    while index < tokens.len() {
        let token = tokens[index].as_str();
        if token == "-c" || token == "-lc" || token == "-ic" {
            return tokens.get(index + 1).cloned();
        }
        if token.starts_with('-') {
            index += 1;
            continue;
        }
        return None;
    }
    None
}

fn unwrap_cmd(tokens: &[String]) -> Option<String> {
    let mut index = 1;
    while index < tokens.len() {
        let token = tokens[index].to_ascii_lowercase();
        if token == "/c" || token == "/k" {
            if index + 1 >= tokens.len() {
                return None;
            }
            return Some(tokens[index + 1..].join(" "));
        }
        if token.starts_with('/') {
            index += 1;
            continue;
        }
        return None;
    }
    None
}

fn unwrap_powershell(tokens: &[String]) -> Option<String> {
    let mut index = 1;
    while index < tokens.len() {
        let token = tokens[index].to_ascii_lowercase();
        if token == "-command" || token == "-c" || token == "/command" {
            if index + 1 >= tokens.len() {
                return None;
            }
            return Some(tokens[index + 1..].join(" "));
        }
        if token == "-encodedcommand" || token == "-enc" {
            return None;
        }
        if token == "-executionpolicy" || token == "-ep" {
            index += 2;
            continue;
        }
        if token.starts_with('-') || token.starts_with('/') {
            index += 1;
            continue;
        }
        return None;
    }
    None
}

fn program_name(token: &str) -> String {
    token
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(token)
        .trim_start_matches('&')
        .to_ascii_lowercase()
}

fn split_statements(input: &str) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let chars: Vec<char> = input.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if let Some(q) = quote {
            current.push(ch);
            if ch == q {
                quote = None;
            }
            index += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            current.push(ch);
            index += 1;
            continue;
        }
        if ch == ';' || ch == '\n' || ch == '\r' {
            push_statement(&mut parts, &current);
            current.clear();
            index += 1;
            continue;
        }
        if ch == '&' && chars.get(index + 1) == Some(&'&') {
            push_statement(&mut parts, &current);
            current.clear();
            index += 2;
            continue;
        }
        if ch == '|' && chars.get(index + 1) == Some(&'|') {
            push_statement(&mut parts, &current);
            current.clear();
            index += 2;
            continue;
        }
        current.push(ch);
        index += 1;
    }
    if quote.is_some() {
        return None;
    }
    push_statement(&mut parts, &current);
    Some(parts)
}

fn push_statement(parts: &mut Vec<String>, current: &str) {
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_string());
    }
}

fn split_pipeline(input: &str) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let chars: Vec<char> = input.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if let Some(q) = quote {
            current.push(ch);
            if ch == q {
                quote = None;
            }
            index += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            current.push(ch);
            index += 1;
            continue;
        }
        if ch == '|' {
            let trimmed = current.trim();
            if trimmed.is_empty() {
                return None;
            }
            parts.push(trimmed.to_string());
            current.clear();
            index += 1;
            continue;
        }
        current.push(ch);
        index += 1;
    }
    if quote.is_some() {
        return None;
    }
    let trimmed = current.trim();
    if trimmed.is_empty() {
        return None;
    }
    parts.push(trimmed.to_string());
    Some(parts)
}

fn tokenize(input: &str) -> Option<Vec<String>> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut chars = input.chars().peekable();
    let mut quote: Option<char> = None;
    let mut started = false;
    while let Some(ch) = chars.next() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else if ch == '\\' && q == '"' {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            } else {
                current.push(ch);
            }
            started = true;
            continue;
        }
        match ch {
            '\'' | '"' => {
                quote = Some(ch);
                started = true;
            }
            c if c.is_whitespace() => {
                if started {
                    tokens.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            _ => {
                current.push(ch);
                started = true;
            }
        }
    }
    if quote.is_some() {
        return None;
    }
    if started {
        tokens.push(current);
    }
    Some(tokens)
}

fn cd_target(tokens: &[String]) -> Option<String> {
    let name = program_name(tokens.first()?);
    if !matches!(name.as_str(), "cd" | "chdir" | "set-location" | "sl") {
        return None;
    }
    let mut index = 1;
    if tokens.get(index).is_some_and(|token| token.eq_ignore_ascii_case("/d")) {
        index += 1;
    }
    let target = tokens.get(index)?.clone();
    if tokens.len() > index + 1 {
        return None;
    }
    if target.starts_with('-') {
        return None;
    }
    Some(target)
}

fn is_readonly_filter(tokens: &[String]) -> bool {
    let Some(first) = tokens.first() else {
        return false;
    };
    let name = program_name(first);
    matches!(
        name.as_str(),
        "head" | "tail" | "wc" | "cat" | "sort" | "uniq" | "cut" | "tr" | "grep" | "findstr" | "nl" | "more" | "select-string" | "select-object" | "out-string"
    ) && tokens.iter().skip(1).all(|token| !token.contains('>') && !token.contains('<'))
}

fn is_git_program(token: &str) -> bool {
    let name = program_name(token);
    name == "git" || name == "git.exe" || name == "git.cmd" || name == "git.bat"
}

fn is_readonly_git_tokens(tokens: &[String], cwd: &Path, project: &str, selected_repo: &str) -> bool {
    let mut index = 0;
    if tokens.first().is_some_and(|token| token == "&") {
        index = 1;
    }
    while index < tokens.len() && is_git_env(&tokens[index]) {
        if !git_env_allowed(&tokens[index], cwd, project, selected_repo) {
            return false;
        }
        index += 1;
    }
    if tokens.get(index).is_some_and(|token| program_name(token) == "env") {
        index += 1;
        while index < tokens.len() && is_git_env(&tokens[index]) {
            if !git_env_allowed(&tokens[index], cwd, project, selected_repo) {
                return false;
            }
            index += 1;
        }
    }
    let Some(program) = tokens.get(index) else {
        return false;
    };
    if !is_git_program(program) {
        return false;
    }
    index += 1;
    let mut target = cwd.to_path_buf();
    let mut git_dir: Option<PathBuf> = None;
    let mut work_tree: Option<PathBuf> = None;
    while index < tokens.len() {
        let token = tokens[index].as_str();
        if token == "--" {
            return false;
        }
        if !token.starts_with('-') {
            break;
        }
        if token == "-C" {
            let Some(path) = tokens.get(index + 1) else {
                return false;
            };
            target = resolve_against(&target, path);
            index += 2;
            continue;
        }
        if let Some(path) = token.strip_prefix("-C").filter(|path| !path.is_empty()) {
            target = resolve_against(&target, path);
            index += 1;
            continue;
        }
        if token == "-c" || token.starts_with("-c") && token.len() > 2 || token == "--config-env" || token.starts_with("--config-env=") {
            return false;
        }
        if token == "--git-dir" {
            let Some(path) = tokens.get(index + 1) else {
                return false;
            };
            git_dir = Some(resolve_against(&target, path));
            index += 2;
            continue;
        }
        if let Some(path) = token.strip_prefix("--git-dir=") {
            git_dir = Some(resolve_against(&target, path));
            index += 1;
            continue;
        }
        if token == "--work-tree" {
            let Some(path) = tokens.get(index + 1) else {
                return false;
            };
            work_tree = Some(resolve_against(&target, path));
            index += 2;
            continue;
        }
        if let Some(path) = token.strip_prefix("--work-tree=") {
            work_tree = Some(resolve_against(&target, path));
            index += 1;
            continue;
        }
        if token == "--exec-path" {
            index += 1;
            continue;
        }
        if token.starts_with("--exec-path=") {
            return false;
        }
        if token == "--namespace" {
            if tokens.get(index + 1).is_none() {
                return false;
            }
            index += 2;
            continue;
        }
        if token.starts_with("--namespace=") {
            index += 1;
            continue;
        }
        if matches!(
            token,
            "--no-pager"
                | "-p"
                | "--paginate"
                | "-P"
                | "--no-optional-locks"
                | "--bare"
                | "--no-replace-objects"
                | "--literal-pathspecs"
                | "--glob-pathspecs"
                | "--noglob-pathspecs"
                | "--icase-pathspecs"
                | "--no-lazy-fetch"
                | "--version"
                | "--help"
                | "-h"
                | "-v"
                | "--html-path"
                | "--man-path"
                | "--info-path"
        ) {
            if matches!(token, "--version" | "--help" | "-h" | "-v" | "--html-path" | "--man-path" | "--info-path" | "--exec-path")
                && tokens[index + 1..].iter().all(|item| item.starts_with('-'))
            {
                return path_allowed(&target, project, selected_repo);
            }
            index += 1;
            continue;
        }
        return false;
    }
    if !path_allowed(&target, project, selected_repo) {
        return false;
    }
    if let Some(path) = git_dir.as_ref() {
        if !git_dir_allowed(path, project, selected_repo) {
            return false;
        }
    }
    if let Some(path) = work_tree.as_ref() {
        if !path_allowed(path, project, selected_repo) {
            return false;
        }
    }
    let Some(subcommand) = tokens.get(index) else {
        return false;
    };
    let args = &tokens[index + 1..];
    if args.iter().any(|arg| arg == "--output" || arg.starts_with("--output=") || arg == "--ext-diff" || arg == "--textconv") {
        return false;
    }
    readonly_subcommand(&subcommand.to_ascii_lowercase(), args)
}

fn is_git_env(token: &str) -> bool {
    let Some((name, _)) = token.split_once('=') else {
        return false;
    };
    let name = name.to_ascii_uppercase();
    name.starts_with("GIT_") && name.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn git_env_allowed(token: &str, cwd: &Path, project: &str, selected_repo: &str) -> bool {
    let Some((name, value)) = token.split_once('=') else {
        return false;
    };
    let name = name.to_ascii_uppercase();
    let value = value.trim_matches(|ch| ch == '"' || ch == '\'');
    match name.as_str() {
        "GIT_DIR" | "GIT_COMMON_DIR" => git_dir_allowed(&resolve_against(cwd, value), project, selected_repo),
        "GIT_WORK_TREE" => path_allowed(&resolve_against(cwd, value), project, selected_repo),
        "GIT_CONFIG" | "GIT_CONFIG_COUNT" | "GIT_CONFIG_PARAMETERS" | "GIT_CONFIG_GLOBAL" | "GIT_CONFIG_SYSTEM"
        | "GIT_EXEC_PATH" | "GIT_PROXY_COMMAND" | "GIT_SSH" | "GIT_SSH_COMMAND" | "GIT_ASKPASS" | "GIT_EXTERNAL_DIFF"
        | "GIT_PAGER" | "GIT_EDITOR" | "GIT_SEQUENCE_EDITOR" => false,
        other if other.starts_with("GIT_CONFIG_KEY_") || other.starts_with("GIT_CONFIG_VALUE_") => false,
        _ => true,
    }
}

fn git_dir_allowed(path: &Path, project: &str, selected_repo: &str) -> bool {
    if path_allowed(path, project, selected_repo) {
        return true;
    }
    path.file_name().is_some_and(|name| name == ".git")
        && path.parent().is_some_and(|parent| path_allowed(parent, project, selected_repo))
}

fn readonly_subcommand(name: &str, args: &[String]) -> bool {
    match name {
        "status" | "log" | "show" | "diff" | "diff-tree" | "diff-files" | "diff-index" | "blame"
        | "annotate" | "shortlog" | "describe" | "rev-parse" | "rev-list" | "ls-files" | "ls-tree"
        | "ls-remote" | "cat-file" | "name-rev" | "merge-base" | "for-each-ref" | "show-ref"
        | "show-branch" | "whatchanged" | "count-objects" | "check-ignore" | "check-attr"
        | "check-ref-format" | "check-mailmap" | "var" | "help" | "version" | "cherry"
        | "range-diff" | "merge-tree" | "patch-id" | "verify-commit" | "verify-tag" | "verify-pack"
        | "stripspace" | "column" | "--version" | "--help" => true,
        "grep" => !args.iter().any(|arg| {
            arg == "-O"
                || arg.starts_with("-O")
                || arg == "--open-files-in-pager"
                || arg.starts_with("--open-files-in-pager=")
        }),
        "fsck" => !args.iter().any(|arg| arg == "--lost-found"),
        "archive" => !args.iter().any(|arg| arg == "-o" || arg.starts_with("-o") || arg == "--output" || arg.starts_with("--output=")),
        "hash-object" => !args.iter().any(|arg| arg == "-w" || arg == "--literally" && false || arg == "-w"),
        "reflog" => match args.iter().find(|arg| !arg.starts_with('-')).map(|arg| arg.to_ascii_lowercase()) {
            None => true,
            Some(action) => matches!(action.as_str(), "show" | "exists"),
        },
        "symbolic-ref" => {
            if args.iter().any(|arg| arg == "-d" || arg == "--delete" || arg == "-m" || arg == "--") {
                return false;
            }
            args.iter().filter(|arg| !arg.starts_with('-')).count() <= 1
        }
        "config" => readonly_config(args),
        "remote" => readonly_remote(args),
        "branch" => readonly_branch(args),
        "tag" => readonly_tag(args),
        "stash" => matches!(
            args.iter().find(|arg| !arg.starts_with('-')).map(|arg| arg.to_ascii_lowercase()).as_deref(),
            Some("list" | "show")
        ),
        "worktree" => args.iter().find(|arg| !arg.starts_with('-')).is_some_and(|arg| arg.eq_ignore_ascii_case("list")),
        "submodule" => matches!(
            args.iter().find(|arg| !arg.starts_with('-')).map(|arg| arg.to_ascii_lowercase()).as_deref(),
            Some("status" | "summary")
        ),
        "notes" => match args.iter().find(|arg| !arg.starts_with('-')).map(|arg| arg.to_ascii_lowercase()) {
            None => true,
            Some(action) => matches!(action.as_str(), "list" | "show"),
        },
        "bisect" => args.iter().find(|arg| !arg.starts_with('-')).is_some_and(|arg| {
            matches!(arg.to_ascii_lowercase().as_str(), "log" | "view")
        }),
        "sparse-checkout" => args.iter().find(|arg| !arg.starts_with('-')).is_some_and(|arg| arg.eq_ignore_ascii_case("list")),
        "bundle" => matches!(
            args.iter().find(|arg| !arg.starts_with('-')).map(|arg| arg.to_ascii_lowercase()).as_deref(),
            Some("verify" | "list-heads")
        ),
        _ => false,
    }
}

fn readonly_config(args: &[String]) -> bool {
    const WRITE: &[&str] = &[
        "--add",
        "--unset",
        "--unset-all",
        "--replace-all",
        "--rename-section",
        "--remove-section",
        "--edit",
        "-e",
    ];
    if args.iter().any(|arg| WRITE.contains(&arg.as_str())) {
        return false;
    }
    const READ: &[&str] = &[
        "--get",
        "--get-all",
        "--get-regexp",
        "--get-urlmatch",
        "--list",
        "-l",
        "--get-color",
        "--get-colorbool",
    ];
    if args.iter().any(|arg| READ.contains(&arg.as_str())) {
        return true;
    }
    args.iter().filter(|arg| !arg.starts_with('-')).count() <= 1
}

fn readonly_remote(args: &[String]) -> bool {
    let positionals: Vec<&str> = args.iter().filter(|arg| !arg.starts_with('-')).map(String::as_str).collect();
    if positionals.is_empty() {
        return args.iter().all(|arg| matches!(arg.as_str(), "-v" | "--verbose"));
    }
    matches!(positionals[0], "show" | "get-url")
}

fn readonly_branch(args: &[String]) -> bool {
    const MUTATE_LONG: &[&str] = &[
        "--delete",
        "--move",
        "--copy",
        "--set-upstream",
        "--set-upstream-to",
        "--unset-upstream",
        "--edit-description",
        "--track",
        "--no-track",
        "--force",
    ];
    if args.iter().any(|arg| MUTATE_LONG.contains(&arg.as_str()) || arg.starts_with("--set-upstream-to=")) {
        return false;
    }
    let mut list = args.iter().any(|arg| arg == "--list" || arg == "-l");
    for arg in args {
        if arg.starts_with("--") || !arg.starts_with('-') || arg == "-" {
            continue;
        }
        for flag in arg.trim_start_matches('-').chars() {
            match flag {
                'a' | 'r' | 'v' | 'i' | 'l' | 'q' => {
                    if flag == 'l' {
                        list = true;
                    }
                }
                _ => return false,
            }
        }
    }
    if list {
        return true;
    }
    let value_flags = ["--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--format", "--sort", "--abbrev"];
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if value_flags.contains(&arg.as_str()) {
            skip_next = true;
            continue;
        }
        if arg.starts_with('-') {
            continue;
        }
        return false;
    }
    true
}

fn readonly_tag(args: &[String]) -> bool {
    const MUTATE_LONG: &[&str] = &["--delete", "--annotate", "--sign", "--local-user", "--force", "--message", "--file"];
    if args.iter().any(|arg| MUTATE_LONG.contains(&arg.as_str()) || arg.starts_with("--message=") || arg.starts_with("--file=") || arg.starts_with("--local-user=")) {
        return false;
    }
    let mut list = args.iter().any(|arg| arg == "--list" || arg == "-l");
    for arg in args {
        if arg.starts_with("--") || !arg.starts_with('-') {
            continue;
        }
        for flag in arg.trim_start_matches('-').chars() {
            match flag {
                'l' | 'n' | 'i' => {
                    if flag == 'l' {
                        list = true;
                    }
                }
                '0'..='9' => {}
                _ => return false,
            }
        }
    }
    if list {
        return true;
    }
    let value_flags = ["--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--format", "--sort"];
    let mut skip_next = false;
    let mut saw_list_filter = args.iter().any(|arg| {
        matches!(arg.as_str(), "-n" | "--contains" | "--no-contains" | "--points-at" | "--merged" | "--no-merged")
            || arg.starts_with("-n")
    });
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if value_flags.contains(&arg.as_str()) {
            skip_next = true;
            saw_list_filter = true;
            continue;
        }
        if arg.starts_with('-') {
            continue;
        }
        if saw_list_filter {
            continue;
        }
        return false;
    }
    true
}

fn resolve_against(base: &Path, value: &str) -> PathBuf {
    let path = Path::new(value);
    if path.is_absolute() {
        normalize_path(path)
    } else {
        normalize_path(&base.join(path))
    }
}

fn normalize_path(path: &Path) -> PathBuf {
    if let Ok(canonical) = path.canonicalize() {
        return canonical;
    }
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn path_key(path: &Path) -> String {
    let text = normalize_path(path).to_string_lossy().replace('\\', "/");
    let trimmed = text.trim_end_matches('/').to_string();
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed
    }
}

fn same_or_inside(path: &Path, root: &Path) -> bool {
    let path = path_key(path);
    let root = path_key(root);
    path == root || path.starts_with(&format!("{root}/"))
}

fn path_allowed(path: &Path, project: &str, selected_repo: &str) -> bool {
    let project_path = Path::new(project);
    if same_or_inside(path, project_path) {
        return true;
    }
    let selected = selected_repo.trim();
    if !selected.is_empty() {
        let selected_path = Path::new(selected);
        let selected_belongs = same_or_inside(selected_path, project_path)
            || crate::all_projects::workspace_roots(project)
                .iter()
                .any(|root| same_or_inside(selected_path, root));
        if selected_belongs && same_or_inside(path, selected_path) {
            return true;
        }
    }
    if crate::all_projects::workspace_roots(project)
        .iter()
        .any(|root| same_or_inside(path, root))
    {
        return true;
    }
    if let Some(repo) = containing_repo(project_path) {
        if path_key(path) == path_key(&repo) {
            return true;
        }
    }
    false
}

fn containing_repo(start: &Path) -> Option<PathBuf> {
    let mut current = normalize_path(start);
    loop {
        if current.join(".git").exists() {
            return Some(current);
        }
        if !current.pop() {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_repo() -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("ce-ade-perm-{}-{nanos}", std::process::id()));
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join("nested").join(".git")).unwrap();
        dir
    }

    fn allowed(command: &str, repo: &Path) -> bool {
        let project = repo.to_string_lossy();
        is_readonly_git_for_repo(command, &project, &project, &project)
    }

    #[test]
    fn readonly_git_chains_on_the_current_repo_are_allowed() {
        let repo = temp_repo();
        assert!(allowed("git status; git log -n 5 --oneline", &repo));
        assert!(allowed("git status && git diff --stat", &repo));
        assert!(allowed("git --no-pager status --short", &repo));
        assert!(allowed("git branch", &repo));
        assert!(allowed("git branch -a", &repo));
        assert!(allowed("git stash list", &repo));
        assert!(allowed("git stash show", &repo));
        assert!(allowed("git remote -v", &repo));
        assert!(allowed("git config --get user.name", &repo));
        assert!(allowed("git -C nested status", &repo));
        assert!(allowed("git status | head", &repo));
        assert!(allowed("bash -lc \"git status; git log -n 5 --oneline\"", &repo));
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn mutating_or_escaping_git_still_needs_permission() {
        let repo = temp_repo();
        assert!(!allowed("git commit -m test", &repo));
        assert!(!allowed("git push", &repo));
        assert!(!allowed("git add .", &repo));
        assert!(!allowed("git reset --hard", &repo));
        assert!(!allowed("git checkout main", &repo));
        assert!(!allowed("git stash", &repo));
        assert!(!allowed("git branch new-branch", &repo));
        assert!(!allowed("git status > out.txt", &repo));
        assert!(!allowed("git status && git commit -m test", &repo));
        assert!(!allowed("git status && rm -rf .", &repo));
        assert!(!allowed("sudo git status", &repo));
        assert!(!allowed("git -c alias.status=status status", &repo));
        assert!(!allowed("GIT_DIR=../outside git status", &repo));
        assert!(!allowed("GIT_CONFIG_COUNT=1 git status", &repo));
        let outside = std::env::temp_dir();
        let command = format!("git -C {} status", outside.display());
        assert!(!allowed(&command, &repo));
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn project_never_wins_over_a_saved_allow() {
        let repo = temp_repo();
        let project = repo.to_string_lossy().to_string();
        let rule = PermissionRule {
            key: "cmd:npm test".into(),
            label: "npm test".into(),
        };
        remember(None, &project, &rule, "alwaysProject").unwrap();
        let call = serde_json::json!({ "rawInput": { "command": "npm test" } });
        assert_eq!(auto_decision(None, &project, Some(&call), ""), AutoDecision::Allow);
        remember(None, &project, &rule, "never").unwrap();
        assert_eq!(auto_decision(None, &project, Some(&call), ""), AutoDecision::Deny);
        remember(None, &project, &rule, "alwaysProject").unwrap();
        assert_eq!(auto_decision(None, &project, Some(&call), ""), AutoDecision::Allow);
        let saved = fs::read_to_string(repo.join(".ce-ade").join("permissions.json")).unwrap();
        assert!(saved.contains("cmd:npm test"));
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn remembered_reads_are_scoped_to_the_requested_path() {
        let read = |path: &str| rule_for(Some(&serde_json::json!({
            "kind": "read", "title": "Read file", "rawInput": { "path": path }
        })), "");
        assert_ne!(read("/a").key, read("/b").key);
    }

    #[test]
    fn permission_keys_follow_the_command() {
        let call = serde_json::json!({
            "title": "Check git status and recent commits",
            "kind": "execute",
            "rawInput": { "command": "git status; git log -n 5 --oneline" }
        });
        let rule = rule_for(Some(&call), "");
        assert_eq!(rule.key, "cmd:git status; git log -n 5 --oneline");
        assert_eq!(extract_command(Some(&call), "").as_deref(), Some("git status; git log -n 5 --oneline"));
    }

    #[test]
    fn builtin_question_tool_is_auto_approved() {
        let repo = temp_repo();
        let project = repo.to_string_lossy().to_string();
        for call in [
            serde_json::json!({ "title": "ask_question", "kind": "other" }),
            serde_json::json!({ "title": "ce-ade-questions:ask_question", "kind": "other" }),
            serde_json::json!({ "name": "mcp__ce-ade-questions__ask_question", "kind": "other" }),
            serde_json::json!({ "title": "Tool call", "rawInput": { "server": "ce-ade-questions" } }),
        ] {
            assert_eq!(auto_decision(None, &project, Some(&call), ""), AutoDecision::Allow);
        }
        let other = serde_json::json!({ "title": "other_tool", "kind": "other" });
        assert_eq!(auto_decision(None, &project, Some(&other), ""), AutoDecision::Ask);
        let _ = fs::remove_dir_all(repo);
    }
}
