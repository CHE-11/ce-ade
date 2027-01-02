use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

const POINTER_STORE: &str = "settings.json";
const POINTER_KEY: &str = "settingsFolder";
const SETTINGS_FILE_NAME: &str = "ce-ade.json";
pub(crate) use crate::dev_pair::profile;
const STATE_FOLDER_NAME: &str = "state";
const DEV_STATE_FOLDER_NAME: &str = "state-dev";
const WORKSPACE_STATE_FILE: &str = "workspace-state.json";
const MAX_WORKSPACE_STATE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PROJECTS: usize = 200;
const MAX_PROJECT_GROUPS: usize = 100;
const MAX_GROUP_NAME: usize = 120;
const DEFAULT_AGENT: &str = "codex";
const PERMISSION_MODES: &[&str] = &[
    "read-project-strict",
    "edit-project-ask",
    "full-access",
    "policy",
];
const CHAT_SEND_KEYS: &[&str] = &["enter", "ctrl-enter"];
const AI_CHAT_PROVIDERS: &[&str] = &["vercel", "openrouter", "cloudflare", "requesty", "litellm"];
const AI_CHAT_REGIONS: &[&str] = &["global", "eu"];
const AI_CHAT_SOUNDS: &[&str] = &["none", "chime", "bell", "pop", "ding", "soft", "knock", "alert"];
pub const DEFAULT_LITELLM_BASE: &str = "http://127.0.0.1:4000/v1";
const AUTO_SAVE_MODES: &[&str] = &["off", "afterDelay", "onFocusChange"];
const LINE_NUMBER_MODES: &[&str] = &["on", "relative", "off"];
const WHITESPACE_MODES: &[&str] = &["none", "boundary", "selection", "trailing", "all"];
const CURSOR_STYLES: &[&str] = &["line", "block", "underline"];
const DEFAULT_VERBOSITY: &str = "quick";
const DEFAULT_THINKING: &str = "low";
const DEFAULT_ZOOM: u32 = 100;
const MIN_ZOOM: u32 = 60;
const MAX_ZOOM: u32 = 160;
const ZOOM_STEP: u32 = 10;
const DEFAULT_BASE_FONT: u32 = 12;
const MIN_BASE_FONT: u32 = 8;
const MAX_BASE_FONT: u32 = 32;
const DEFAULT_PROJECTS_ROW_HEIGHT: u32 = 22;
const MIN_PROJECTS_ROW_HEIGHT: u32 = 16;
const MAX_PROJECTS_ROW_HEIGHT: u32 = 40;
const DEFAULT_PROJECTS_PADDING: u32 = 8;
const MAX_PROJECTS_PADDING: u32 = 24;
const DEFAULT_PROJECTS_BOTTOM_PADDING: u32 = 20;
const MAX_PROJECTS_BOTTOM_PADDING: u32 = 50;
const DEFAULT_PROJECTS_TEXT_SIZE: u32 = 13;
const MIN_PROJECTS_TEXT_SIZE: u32 = 8;
const MAX_PROJECTS_TEXT_SIZE: u32 = 18;
const DEFAULT_EXPLORER_ROW_HEIGHT: u32 = 22;
const MIN_EXPLORER_ROW_HEIGHT: u32 = 16;
const MAX_EXPLORER_ROW_HEIGHT: u32 = 40;
const DEFAULT_EXPLORER_PADDING: u32 = 8;
const MAX_EXPLORER_PADDING: u32 = 24;
const DEFAULT_EXPLORER_TEXT_SIZE: u32 = 13;
const MIN_EXPLORER_TEXT_SIZE: u32 = 8;
const MAX_EXPLORER_TEXT_SIZE: u32 = 18;
const DEFAULT_SEARCH_ROW_HEIGHT: u32 = 22;
const MIN_SEARCH_ROW_HEIGHT: u32 = 14;
const MAX_SEARCH_ROW_HEIGHT: u32 = 40;
const DEFAULT_SEARCH_SPACING: u32 = 4;
const MAX_SEARCH_SPACING: u32 = 16;
const DEFAULT_SEARCH_TEXT_SIZE: u32 = 12;
const MIN_SEARCH_TEXT_SIZE: u32 = 8;
const MAX_SEARCH_TEXT_SIZE: u32 = 18;
const DEFAULT_SKILLS_ROW_HEIGHT: u32 = 44;
const DEFAULT_SKILLS_HEADER_SIZE: u32 = 13;
const DEFAULT_SKILLS_DESCRIPTION_SIZE: u32 = 11;
const DEFAULT_TERMINAL_FONT_SIZE: u32 = 13;
const MIN_TERMINAL_FONT_SIZE: u32 = 8;
const MAX_TERMINAL_FONT_SIZE: u32 = 24;
const DEFAULT_TERMINAL_LINE_HEIGHT: u32 = 100;
const MIN_TERMINAL_LINE_HEIGHT: u32 = 100;
const MAX_TERMINAL_LINE_HEIGHT: u32 = 200;
const TERMINAL_LINE_HEIGHT_STEP: u32 = 10;
const DEFAULT_STATUS_BAR_TEXT_SIZE: u32 = 11;
const MIN_STATUS_BAR_TEXT_SIZE: u32 = 8;
const MAX_STATUS_BAR_TEXT_SIZE: u32 = 18;
const MAX_STATUS_BAR_GAP: u32 = 24;
const DEFAULT_CHAT_TEXT_SIZE: u32 = 12;
const MIN_CHAT_TEXT_SIZE: u32 = 11;
const MAX_CHAT_TEXT_SIZE: u32 = 20;
const DEFAULT_CHAT_LINE_HEIGHT: u32 = 160;
const MIN_CHAT_LINE_HEIGHT: u32 = 120;
const MAX_CHAT_LINE_HEIGHT: u32 = 200;
const CHAT_LINE_HEIGHT_STEP: u32 = 10;
const DEFAULT_CHAT_MESSAGE_GAP: u32 = 12;
const MIN_CHAT_MESSAGE_GAP: u32 = 4;
const MAX_CHAT_MESSAGE_GAP: u32 = 32;
const DEFAULT_CHAT_WIDTH: u32 = 768;
const MIN_CHAT_WIDTH: u32 = 480;
const MAX_CHAT_WIDTH: u32 = 1200;
const DEFAULT_THEME: &str = "zinc";
const DEFAULT_COLOR_MODE: &str = "dark";
const THEMES: &[&str] = &[
    "zinc",
    "nord",
    "catppuccin",
    "solarized",
    "dracula",
    "gruvbox",
    "tokyo",
    "rosepine",
    "github",
    "onedark",
    "moderndark",
];
const THEME_CSS_FILE_NAME: &str = "ce-ade.css";
const MAX_THEME_CSS_BYTES: u64 = 256 * 1024;
const THEME_CSS_TEMPLATE: &str = "\
/*
ce-ade loads this file on top of the selected theme.
Uncomment a block, edit the colors, and save.
This file is read when ce-ade starts and when its window is focused.

Rules on html[data-theme][data-mode] override the built-in palette.
Shade numbers are roles: 950 is the page, 900 is a raised surface, 800 is hover,
700 is a border, 500 is muted text, and 100 is primary text.
sky is the main accent, violet is the AI accent, emerald is success,
amber is a warning, and red is an error. 600 is the solid button color.
*/

/*
html[data-theme][data-mode=\"dark\"] {
  --app-zinc-950: #09090b;
  --app-zinc-900: #18181b;
  --app-zinc-800: #27272a;
  --app-zinc-700: #3f3f46;
  --app-zinc-500: #71717a;
  --app-zinc-300: #d4d4d8;
  --app-zinc-100: #f4f4f5;
  --app-sky-400: #38bdf8;
  --app-sky-500: #0ea5e9;
  --app-sky-600: #0284c7;
  --app-violet-300: #c4b5fd;
  --app-violet-600: #7c3aed;
  --app-emerald-400: #34d399;
  --app-emerald-600: #059669;
  --app-amber-300: #fcd34d;
  --app-red-400: #f87171;
  --app-red-600: #dc2626;
}
*/

/*
html[data-theme][data-mode=\"light\"] {
  --app-zinc-950: #fafafa;
  --app-zinc-900: #f4f4f5;
  --app-zinc-800: #e4e4e7;
  --app-zinc-700: #d4d4d8;
  --app-zinc-500: #71717a;
  --app-zinc-300: #3f3f46;
  --app-zinc-100: #18181b;
  --app-sky-400: #0369a1;
  --app-sky-500: #0284c7;
  --app-sky-600: #0284c7;
  --app-violet-300: #6d28d9;
  --app-violet-600: #7c3aed;
  --app-emerald-400: #059669;
  --app-emerald-600: #059669;
  --app-amber-300: #b45309;
  --app-red-400: #dc2626;
  --app-red-600: #dc2626;
}
*/
";
const COLOR_MODES: &[&str] = &["dark", "light", "system"];
const LINK_TARGETS: &[&str] = &["internal", "default"];
const THINKING_MODES: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TabStyle {
    width: u32,
    show_title: bool,
    text_size: u32,
    padding: u32,
    vertical_padding: u32,
}

impl Default for TabStyle {
    fn default() -> Self {
        Self {
            width: 0,
            show_title: true,
            text_size: 12,
            padding: 12,
            vertical_padding: 0,
        }
    }
}

fn read_tab_style<'de, D: serde::Deserializer<'de>>(d: D) -> Result<TabStyle, D::Error> {
    let value = JsonValue::deserialize(d)?;
    let mut style = TabStyle::default();
    if let Some(width @ 96..=360) = value["width"].as_u64() {
        style.width = width as u32;
    }
    if let Some(size @ 10..=20) = value["textSize"].as_u64() {
        style.text_size = size as u32;
    }
    if let Some(padding @ 0..=20) = value["padding"].as_u64() {
        style.padding = padding as u32;
    }
    if let Some(padding @ 0..=20) = value["verticalPadding"].as_u64() {
        style.vertical_padding = padding as u32;
    }
    style.show_title = value["showTitle"].as_bool().unwrap_or(true);
    Ok(style)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StatusBarAiUsage {
    pub display: String,
    pub metric: String,
}

impl Default for StatusBarAiUsage {
    fn default() -> Self {
        Self {
            display: "popover".into(),
            metric: "used".into(),
        }
    }
}

impl StatusBarAiUsage {
    fn normalized(self) -> Self {
        Self {
            display: if self.display == "all" { "all" } else { "popover" }.into(),
            metric: if self.metric == "remaining" { "remaining" } else { "used" }.into(),
        }
    }
}

fn read_status_bar_ai_usage<'de, D: serde::Deserializer<'de>>(d: D) -> Result<StatusBarAiUsage, D::Error> {
    let value = JsonValue::deserialize(d)?;
    let mut cfg = StatusBarAiUsage::default();
    if value["display"].as_str() == Some("all") {
        cfg.display = "all".into();
    }
    if value["metric"].as_str() == Some("remaining") {
        cfg.metric = "remaining".into();
    }
    Ok(cfg)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub settings_folder: String,
    pub settings_file: String,
    pub default_settings_folder: String,
    pub shared: bool,
    pub warning: Option<String>,
    pub projects: Vec<Project>,
    pub machine_guid: String,
    /// Named groups that organize projects in the sidebar. A group is not a folder on disk.
    pub project_groups: Vec<ProjectGroup>,
    pub editor: EditorSettings,
    pub code_runner: CodeRunnerSettings,
    pub agents: AgentSettings,
    pub removed_repos: Vec<String>,
    pub last_opened_repo: String,
    pub commit_verbosity: String,
    pub selected_prompt: Option<u8>,
    pub font_zoom: u32,
    /// Root font size in pixels before the text-size slider scales it.
    pub base_font_size: u32,
    pub theme: String,
    pub color_mode: String,
    pub toolbar_labels: bool,
    /// `internal` opens links in an editor tab. `default` opens them in the system browser.
    pub link_target: String,
    pub browser_zoom: u32,
    pub devtools_zoom: u32,
    pub chat: ChatSettings,
    pub ai_chat: AiChatSettings,
    pub folder_color_background: bool,
    pub folder_color_background_unique: bool,
    pub folder_font_color: bool,
    pub folder_font_color_unique: bool,
    pub folder_indicator: bool,
    /// Expanding a project in the Projects tree collapses every other project.
    pub single_project_open: bool,
    pub icon_only_tabs: bool,
    pub show_icon_names_on_hover: bool,
    pub tab_style: TabStyle,
    pub backup_time_zone: String,
    /// Default parent folder where new projects are created.
    pub default_projects_folder: String,
    pub keep_awake: crate::daemon::keep_awake::Settings,
    /// Height of a row in the projects tree, in pixels.
    pub projects_row_height: u32,
    /// Horizontal inset of a row in the projects tree, in pixels.
    pub projects_padding: u32,
    pub projects_bottom_padding: u32,
    /// Text size of a row in the projects tree, in pixels.
    pub projects_text_size: u32,
    /// Height of a file row in the explorer sidebar, in pixels.
    pub explorer_row_height: u32,
    /// Horizontal inset of a file row in the explorer sidebar, in pixels.
    pub explorer_padding: u32,
    /// Text size of a file row in the explorer sidebar, in pixels.
    pub explorer_text_size: u32,
    /// Height of a search result row, in pixels.
    pub search_row_height: u32,
    /// Space between items in a search result row, in pixels.
    pub search_spacing: u32,
    /// Text size of a search result row, in pixels.
    pub search_text_size: u32,
    pub skills_row_height: u32,
    pub skills_header_size: u32,
    pub skills_description_size: u32,
    /// Text size of the integrated terminal, in pixels.
    pub terminal_font_size: u32,
    /// Terminal line height as a percent of the font size. 100 is normal spacing.
    pub terminal_line_height: u32,
    /// Text size of the bar along the bottom of the window, in pixels.
    pub status_bar_text_size: u32,
    /// Space between groups of items on the status bar, in pixels.
    pub status_bar_group_gap: u32,
    /// Space between task items on the status bar, in pixels.
    pub status_bar_task_gap: u32,
    /// How project tasks appear on the status bar: `all` or `popover`.
    pub status_bar_tasks_view: String,
    pub hidden_status_bar_items: Vec<String>,
    pub status_bar_item_order: Vec<String>,
    pub status_bar_ai_usage: StatusBarAiUsage,
    /// Text size of agent chat messages, in pixels.
    pub chat_text_size: u32,
    /// Agent chat line height as a percent of the font size. 160 is the relaxed spacing.
    pub chat_line_height: u32,
    /// Space between agent chat messages, in pixels.
    pub chat_message_gap: u32,
    /// Width of the agent chat column, in pixels.
    pub chat_width: u32,
    pub model: String,
    pub thinking: String,
    /// Agent that writes commit messages and pull request text. Empty uses the default agent.
    pub commit_agent: String,
    pub prompts: Vec<String>,
    /// Command id to shortcut. Empty removes the shortcut. A missing id uses the built-in shortcut.
    pub keybindings: BTreeMap<String, String>,
}

/// A folder the user added as a project. `lastOpenedAt` is milliseconds since the Unix epoch.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub legacy_id: String,
    pub name: String,
    pub path: String,
    pub paths: Vec<ProjectPath>,
    pub local_path: bool,
    pub pinned: bool,
    pub last_opened_at: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectPath {
    pub machine_guid: String,
    pub path: String,
}

/// A sidebar group. It organizes projects in the app and is not a folder on disk.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
    #[serde(alias = "project_ids")]
    pub project_ids: Vec<String>,
}

#[path = "editor_settings.rs"]
mod editor_settings;
pub use editor_settings::{EditorSettings, LanguageServerConfig, default_language_servers};

/// A named custom agent. `argv` is the executable and its arguments.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomAgent {
    pub name: String,
    pub label: String,
    pub argv: Vec<String>,
}

fn default_true() -> bool {
    true
}

/// A name/value pair for an MCP environment variable or HTTP header.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpPair {
    pub name: String,
    pub value: String,
}

/// An MCP server passed to the agent service when the agent starts or reconnects.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpServer {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<McpPair>,
    pub url: String,
    pub headers: Vec<McpPair>,
}

impl Default for McpServer {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            enabled: true,
            transport: "stdio".to_string(),
            command: String::new(),
            args: Vec::new(),
            env: Vec::new(),
            url: String::new(),
            headers: Vec::new(),
        }
    }
}

/// Sound and Windows notification for one kind of agent outcome.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentAlertRule {
    pub sound: String,
    pub notify: bool,
}

impl Default for AgentAlertRule {
    fn default() -> Self {
        Self {
            sound: String::new(),
            notify: false,
        }
    }
}

fn default_done_alert() -> AgentAlertRule {
    AgentAlertRule {
        sound: "chime".to_string(),
        notify: true,
    }
}

fn default_attention_alert() -> AgentAlertRule {
    AgentAlertRule {
        sound: "bell".to_string(),
        notify: true,
    }
}

fn default_approval_alert() -> AgentAlertRule {
    AgentAlertRule {
        sound: "bell".to_string(),
        notify: true,
    }
}

fn default_failure_alert() -> AgentAlertRule {
    AgentAlertRule {
        sound: "alert".to_string(),
        notify: true,
    }
}

fn default_cancelled_alert() -> AgentAlertRule {
    AgentAlertRule {
        sound: "none".to_string(),
        notify: false,
    }
}

/// What the app does when an agent needs approval or a turn ends.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentAlerts {
    #[serde(default = "default_true")]
    pub when_background: bool,
    #[serde(default = "default_done_alert")]
    pub done: AgentAlertRule,
    #[serde(default = "default_approval_alert")]
    pub approval: AgentAlertRule,
    #[serde(default = "default_attention_alert")]
    pub attention: AgentAlertRule,
    #[serde(default = "default_failure_alert")]
    pub failure: AgentAlertRule,
    #[serde(default = "default_cancelled_alert")]
    pub cancelled: AgentAlertRule,
}

impl Default for AgentAlerts {
    fn default() -> Self {
        Self {
            when_background: true,
            done: default_done_alert(),
            approval: default_approval_alert(),
            attention: default_attention_alert(),
            failure: default_failure_alert(),
            cancelled: default_cancelled_alert(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSettings {
    pub send_key: String,
    #[serde(default = "default_true")]
    pub auto_lists: bool,
    pub spell_check: bool,
}

impl Default for ChatSettings {
    fn default() -> Self {
        Self {
            send_key: "enter".to_string(),
            auto_lists: true,
            spell_check: false,
        }
    }
}

/// One finished-turn alert. `sound` is a built-in sound id, or `none`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiChatAlertRule {
    pub sound: String,
    pub notify: bool,
}

impl AiChatAlertRule {
    fn new(sound: &str, notify: bool) -> Self {
        Self {
            sound: sound.to_string(),
            notify,
        }
    }
}

impl Default for AiChatAlertRule {
    fn default() -> Self {
        Self::new("none", false)
    }
}

/// When a read-only AI Chat reply finishes, fails, or is cancelled.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiChatAlerts {
    pub when_background: bool,
    pub done: AiChatAlertRule,
    pub failure: AiChatAlertRule,
    pub cancelled: AiChatAlertRule,
}

impl Default for AiChatAlerts {
    fn default() -> Self {
        Self {
            when_background: true,
            done: AiChatAlertRule::new("chime", true),
            failure: AiChatAlertRule::new("alert", true),
            cancelled: AiChatAlertRule::new("none", false),
        }
    }
}

/// Read-only AI Chat. Keys stay in the credential manager, not in this file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiChatSettings {
    #[serde(deserialize_with = "read_ai_chat_presets")]
    pub presets: Vec<AiChatPreset>,
    #[serde(deserialize_with = "read_fast")]
    pub fast: bool,
    /// `vercel`, `openrouter`, `cloudflare`, `requesty`, or `litellm`.
    pub provider: String,
    /// Provider id to model id. A missing provider uses the first listed model.
    pub models: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "read_model_ignore")]
    pub model_ignore: String,
    /// Provider id to model ids hidden from the AI Chat picker. Missing from an older file, so those files show every model.
    #[serde(default)]
    pub hidden_models: BTreeMap<String, Vec<String>>,
    /// Reasoning effort. Empty leaves the provider default. Missing from an older file.
    #[serde(default)]
    pub thinking: String,
    pub cloudflare_account_id: String,
    /// `global` or `eu`.
    pub requesty_region: String,
    pub litellm_base_url: String,
    pub alerts: AiChatAlerts,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AiChatPreset {
    pub name: String,
    pub provider: String,
    pub model: String,
    #[serde(default)]
    pub thinking: String,
}

fn read_ai_chat_presets<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<AiChatPreset>, D::Error> {
    let JsonValue::Array(rows) = JsonValue::deserialize(d)? else {
        return Ok(Vec::new());
    };
    // Preserve retired providers and levels so the picker can explain and repair stale presets.
    Ok(rows.into_iter().filter_map(|row| {
        let mut preset: AiChatPreset = serde_json::from_value(row).ok()?;
        preset.name = preset.name.trim().to_owned();
        preset.model = preset.model.trim().to_owned();
        (!preset.name.is_empty() && !preset.model.is_empty()).then_some(preset)
    }).collect())
}

fn read_model_ignore<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(JsonValue::deserialize(d)?.as_str().unwrap_or_default().to_owned())
}

fn read_fast<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(d)?.as_bool().unwrap_or(false))
}

fn read_model_fast<'de, D: serde::Deserializer<'de>>(d: D) -> Result<BTreeMap<String, BTreeMap<String, bool>>, D::Error> {
    let raw = serde_json::Value::deserialize(d)?;
    let mut result = BTreeMap::new();
    for (agent, entries) in raw.as_object().into_iter().flatten() {
        let models: BTreeMap<_, _> = entries.as_object().into_iter().flatten()
            .filter_map(|(id, v)| Some((id.trim().to_string(), v.as_bool()?)))
            .filter(|(id, _)| !id.is_empty() && id.len() <= 200)
            .take(200).collect();
        if is_agent_name(agent.trim()) && !models.is_empty() {
            result.insert(agent.trim().to_string(), models);
        }
    }
    Ok(result)
}

impl Default for AiChatSettings {
    fn default() -> Self {
        Self {
            provider: "vercel".to_string(),
            presets: Vec::new(),
            models: BTreeMap::new(),
            model_ignore: String::new(),
            hidden_models: BTreeMap::new(),
            fast: false,
            thinking: String::new(),
            cloudflare_account_id: String::new(),
            requesty_region: "global".to_string(),
            litellm_base_url: DEFAULT_LITELLM_BASE.to_string(),
            alerts: AiChatAlerts::default(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AgentPreset {
    pub name: String,
    pub provider: String,
    pub model: String,
    pub thinking: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "read_preset_mode")]
    pub mode: Option<String>,
}

fn read_preset_mode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(JsonValue::deserialize(d)?
        .as_str()
        .map(str::trim)
        .filter(|id| crate::agents::modes::valid_mode_id(id))
        .map(str::to_owned))
}

fn read_agent_presets<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<AgentPreset>, D::Error> {
    let JsonValue::Array(rows) = JsonValue::deserialize(d)? else {
        return Ok(Vec::new());
    };
    Ok(rows.into_iter().filter_map(|row| {
        let mut preset: AgentPreset = serde_json::from_value(row).ok()?;
        preset.name = preset.name.trim().to_owned();
        preset.model = preset.model.trim().to_owned();
        if preset.name.is_empty() || !is_agent_name(&preset.provider) || preset.model.is_empty() {
            return None;
        }
        if preset.mode.as_deref() == Some("plan") { preset.mode = Some("ask".into()); }
        preset.thinking = preset.thinking.filter(|level| THINKING_MODES.contains(&level.as_str()));
        Some(preset)
    }).collect())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentSettings {
    pub default_agent: String,
    pub permission_mode: String,
    pub policy_json: String,
    /// Tool names and command heads denied even when the permission mode would allow them.
    /// Missing from an older file, so those files get the defaults. An empty list means the user turned them off.
    #[serde(default = "default_always_ask")]
    pub always_ask: Vec<String>,
    /// Zero means no `--timeout`.
    pub timeout_secs: u32,
    pub codex_idle_secs: u32,
    pub cache_chat_pages: bool,
    pub suggest_worktree_names: bool,
    pub worktree_name_model: String,
    /// What a chat does while another one edits the same project.
    #[serde(deserialize_with = "read_parallel_chats")]
    pub parallel_chats: ParallelChats,
    /// Default gateway model for Ask AI on an agent approval. Empty until the user picks one.
    #[serde(default)]
    pub approval_ask_model: String,
    /// Default thinking level for Ask AI. Empty leaves thinking to the model.
    #[serde(default)]
    pub approval_ask_thinking: String,
    /// Agent name to model id. Missing agents use the adapter default.
    pub models: BTreeMap<String, String>,
    /// Agent name to reasoning effort. Missing agents use the adapter default.
    pub thinking: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "read_model_ignore")]
    pub model_ignore: String,
    /// Agent name to model ids left out of the composer model picker.
    pub hidden_models: BTreeMap<String, Vec<String>>,
    /// Agent name to model id to default reasoning effort. Wins over `thinking` for that model.
    #[serde(deserialize_with = "read_model_fast")]
    pub model_fast: BTreeMap<String, BTreeMap<String, bool>>,
    pub model_thinking: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default, deserialize_with = "read_agent_presets")]
    pub presets: Vec<AgentPreset>,
    /// Agents offered in the editor and scanned for chats. `None` means every agent, so an older file stays unchanged.
    pub enabled_agents: Option<Vec<String>>,
    /// Agent names in menu order. Empty means the built-in order, so an older file stays unchanged.
    pub agent_order: Vec<String>,
    /// Continue a chat on the next enabled provider when the current one runs out of usage.
    #[serde(default)]
    pub auto_continue: bool,
    pub custom_agents: Vec<CustomAgent>,
    /// MCP servers sent to the agent. The built-in browser server is added when a session starts.
    pub mcp_servers: Vec<McpServer>,
    /// Sounds and Windows notifications for finished, waiting, failed, and cancelled turns.
    pub alerts: AgentAlerts,
    /// Expose the built-in computer use MCP server (`ce-ade-computer`) to agents.
    #[serde(default = "default_true")]
    pub computer_use: bool,
    #[serde(default, deserialize_with = "crate::codemode::deserialize_mode")]
    pub code_mode: crate::codemode::Mode,
    /// What runs new Codex and Claude chats. A saved chat stays on the one it started with.
    #[serde(default, deserialize_with = "read_runtime")]
    pub chat_runtime: AgentRuntime,
    /// Leaves running turns to the daemon when ce-ade closes. Off stops them with the window.
    #[serde(default = "default_true")]
    pub keep_running: bool,
    #[serde(default = "default_true", deserialize_with = "graph_preference")]
    pub code_graph: bool,
    /// Commands and tools the user allowed for every project.
    #[serde(default)]
    pub permission_allow: Vec<PermissionRule>,
    /// Saved work-mode overlays and custom modes. Empty means the built-in catalog.
    #[serde(default)]
    pub work_modes: Vec<crate::agents::modes::ModeDefinition>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentRuntime {
    /// ce-ade's own agent service ("ce-ade" in the UI).
    #[default]
    Daemon,
}

// A retired or unknown value from another version must not make the whole settings file unreadable.
fn read_runtime<'de, D: serde::Deserializer<'de>>(input: D) -> Result<AgentRuntime, D::Error> {
    let _ = serde_json::Value::deserialize(input)?;
    Ok(AgentRuntime::Daemon)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParallelChats {
    /// Edit the project folder together.
    #[default]
    Share,
    /// A new chat gets its own worktree.
    Worktree,
    /// One chat edits at a time.
    Wait,
}

fn read_parallel_chats<'de, D: serde::Deserializer<'de>>(input: D) -> Result<ParallelChats, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(input)?).unwrap_or_default())
}

#[test]
fn parallel_chats_share_the_project_unless_changed() {
    for raw in ["{}", r#"{"parallelChats":"next"}"#, r#"{"parallelChats":null}"#] {
        assert_eq!(serde_json::from_str::<AgentSettings>(raw).unwrap().parallel_chats, ParallelChats::Share);
    }
    for value in ["share", "worktree", "wait"] {
        let saved: AgentSettings = serde_json::from_value(serde_json::json!({"parallelChats": value})).unwrap();
        assert_eq!(serde_json::to_value(saved).unwrap()["parallelChats"], value);
    }
}

/// One remembered agent permission. `key` is the match used on later requests.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PermissionRule {
    pub key: String,
    pub label: String,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            default_agent: DEFAULT_AGENT.to_string(),
            permission_mode: "read-project-strict".to_string(),
            policy_json: String::new(),
            always_ask: default_always_ask(),
            timeout_secs: 0,
            codex_idle_secs: 30,
            cache_chat_pages: false,
            suggest_worktree_names: false,
            worktree_name_model: String::new(),
            parallel_chats: ParallelChats::Share,
            approval_ask_model: String::new(),
            approval_ask_thinking: String::new(),
            models: BTreeMap::new(),
            thinking: BTreeMap::new(),
            model_ignore: String::new(),
            hidden_models: BTreeMap::new(),
            model_fast: BTreeMap::new(),
            model_thinking: BTreeMap::new(),
            presets: Vec::new(),
            enabled_agents: None,
            agent_order: Vec::new(),
            auto_continue: false,
            custom_agents: Vec::new(),
            mcp_servers: Vec::new(),
            alerts: AgentAlerts::default(),
            computer_use: true,
            code_mode: Default::default(),
            chat_runtime: AgentRuntime::Daemon,
            keep_running: true,
            code_graph: true,
            permission_allow: Vec::new(),
            work_modes: Vec::new(),
        }
    }
}

/// Commands that run the file open in the editor.
/// Keep the default maps in sync with `frontend/src/lib/code-runner.ts`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CodeRunnerSettings {
    #[serde(default = "default_executor_map")]
    pub executor_map: BTreeMap<String, String>,
    #[serde(default = "default_executor_map_by_extension")]
    pub executor_map_by_file_extension: BTreeMap<String, String>,
}

impl Default for CodeRunnerSettings {
    fn default() -> Self {
        Self {
            executor_map: default_executor_map(),
            executor_map_by_file_extension: default_executor_map_by_extension(),
        }
    }
}

fn command_pairs(items: &[(&str, &str)]) -> BTreeMap<String, String> {
    items
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect()
}

fn default_executor_map() -> BTreeMap<String, String> {
    command_pairs(&[
        ("javascript", "node"),
        (
            "java",
            "cd $dir && javac $fileName && java $fileNameWithoutExt",
        ),
        (
            "c",
            "cd $dir && gcc $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        ("zig", "zig run"),
        (
            "cpp",
            "cd $dir && g++ $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        (
            "objective-c",
            "cd $dir && gcc -framework Cocoa $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        ("php", "php"),
        ("python", "python -u"),
        ("perl", "perl"),
        ("perl6", "perl6"),
        ("ruby", "ruby"),
        ("go", "go run"),
        ("lua", "lua"),
        ("groovy", "groovy"),
        ("powershell", "powershell -ExecutionPolicy ByPass -File"),
        ("bat", "cmd /c"),
        ("shellscript", "bash"),
        ("fsharp", "fsi"),
        ("csharp", "scriptcs"),
        ("vbscript", "cscript //Nologo"),
        ("typescript", "tsx"),
        ("coffeescript", "coffee"),
        ("scala", "scala"),
        ("swift", "swift"),
        ("julia", "julia"),
        ("crystal", "crystal"),
        ("ocaml", "ocaml"),
        ("r", "Rscript"),
        ("applescript", "osascript"),
        ("clojure", "lein exec"),
        (
            "haxe",
            "haxe --cwd $dirWithoutTrailingSlash --run $fileNameWithoutExt",
        ),
        (
            "rust",
            "cd $dir && rustc $fileName && $dir$fileNameWithoutExt",
        ),
        ("racket", "racket"),
        ("scheme", "csi -script"),
        ("ahk", "autohotkey"),
        ("autoit", "autoit3"),
        ("dart", "dart"),
        (
            "pascal",
            "cd $dir && fpc $fileName && $dir$fileNameWithoutExt",
        ),
        ("d", "cd $dir && dmd $fileName && $dir$fileNameWithoutExt"),
        ("haskell", "runghc"),
        ("nim", "nim compile --verbosity:0 --hints:off --run"),
        ("lisp", "sbcl --script"),
        ("kit", "kitc --run"),
        ("v", "v run"),
        ("sass", "sass --style expanded"),
        ("scss", "scss --style expanded"),
        ("less", "cd $dir && lessc $fileName $fileNameWithoutExt.css"),
        (
            "FortranFreeForm",
            "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        (
            "fortran-modern",
            "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        (
            "fortran_fixed-form",
            "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        (
            "fortran",
            "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        ("sml", "cd $dir && sml $fileName"),
        ("mojo", "mojo run"),
        ("erlang", "escript"),
        ("spwn", "spwn build"),
        (
            "pkl",
            "cd $dir && pkl eval -f yaml $fileName -o $fileNameWithoutExt.yaml",
        ),
        ("gleam", "gleam run -m $fileNameWithoutExt"),
    ])
}

fn default_executor_map_by_extension() -> BTreeMap<String, String> {
    command_pairs(&[
        (
            ".vb",
            "cd $dir && vbc /nologo $fileName && $dir$fileNameWithoutExt",
        ),
        (".vbs", "cscript //Nologo"),
        (".scala", "scala"),
        (".jl", "julia"),
        (".cr", "crystal"),
        (".ml", "ocaml"),
        (".zig", "zig run"),
        (".exs", "elixir"),
        (
            ".hx",
            "haxe --cwd $dirWithoutTrailingSlash --run $fileNameWithoutExt",
        ),
        (".rkt", "racket"),
        (".scm", "csi -script"),
        (".ahk", "autohotkey"),
        (".au3", "autoit3"),
        (
            ".kt",
            "cd $dir && kotlinc $fileName -include-runtime -d $fileNameWithoutExt.jar && java -jar $fileNameWithoutExt.jar",
        ),
        (".kts", "kotlinc -script"),
        (".dart", "dart"),
        (
            ".pas",
            "cd $dir && fpc $fileName && $dir$fileNameWithoutExt",
        ),
        (".pp", "cd $dir && fpc $fileName && $dir$fileNameWithoutExt"),
        (".d", "cd $dir && dmd $fileName && $dir$fileNameWithoutExt"),
        (".hs", "runhaskell"),
        (".nim", "nim compile --verbosity:0 --hints:off --run"),
        (".csproj", "dotnet run --project"),
        (".fsproj", "dotnet run --project"),
        (".lisp", "sbcl --script"),
        (".kit", "kitc --run"),
        (".v", "v run"),
        (".vsh", "v run"),
        (".sass", "sass --style expanded"),
        (
            ".cu",
            "cd $dir && nvcc $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
        ),
        (".ring", "ring"),
        (".sml", "cd $dir && sml $fileName"),
        (".mojo", "mojo run"),
        (".erl", "escript"),
        (".spwn", "spwn build"),
        (
            ".pkl",
            "cd $dir && pkl eval -f yaml $fileName -o $fileNameWithoutExt.yaml",
        ),
        (".gleam", "gleam run -m $fileNameWithoutExt"),
    ])
}

const MAX_CODE_RUNNER_COMMANDS: usize = 200;
const MAX_CODE_RUNNER_COMMAND: usize = 4000;

fn normalize_code_runner(runner: &mut CodeRunnerSettings) {
    runner.executor_map = clean_command_map(std::mem::take(&mut runner.executor_map), false);
    runner.executor_map_by_file_extension = clean_command_map(
        std::mem::take(&mut runner.executor_map_by_file_extension),
        true,
    );
}

fn clean_command_map(map: BTreeMap<String, String>, extension: bool) -> BTreeMap<String, String> {
    let mut next = BTreeMap::new();
    for (key, value) in map {
        if next.len() >= MAX_CODE_RUNNER_COMMANDS {
            break;
        }
        let Some(name) = (if extension {
            clean_extension_key(&key)
        } else {
            clean_language_key(&key)
        }) else {
            continue;
        };
        next.insert(name, clean_run_command(&value));
    }
    next
}

fn clean_language_key(value: &str) -> Option<String> {
    let key = value.trim();
    let mut chars = key.chars();
    let first = chars.next()?;
    if key.len() > 64 || !first.is_ascii_alphabetic() {
        return None;
    }
    if chars.any(|ch| !(ch.is_ascii_alphanumeric() || matches!(ch, '_' | '+' | '.' | '-'))) {
        return None;
    }
    Some(key.to_string())
}

fn clean_extension_key(value: &str) -> Option<String> {
    let key = value.trim().to_ascii_lowercase();
    let rest = key.strip_prefix('.')?;
    if rest.is_empty() || rest.len() > 20 {
        return None;
    }
    if rest
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '+' | '-'))
    {
        Some(key)
    } else {
        None
    }
}

fn clean_run_command(value: &str) -> String {
    value
        .chars()
        .filter(|ch| *ch != '\0' && *ch != '\n' && *ch != '\r')
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_CODE_RUNNER_COMMAND)
        .collect()
}

/// `None` means every agent. A saved list is the only set the agent service should be asked about.
pub fn agent_enabled(agents: &AgentSettings, name: &str) -> bool {
    let Some(enabled) = agents.enabled_agents.as_deref() else {
        return true;
    };
    let name = name.trim();
    !name.is_empty() && enabled.iter().any(|item| item.eq_ignore_ascii_case(name))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsPatch {
    pub theme: Option<String>,
    pub color_mode: Option<String>,
    pub font_zoom: Option<u32>,
    pub commit_verbosity: Option<String>,
    pub selected_prompt: Option<u8>,
    pub clear_selected_prompt: bool,
    pub projects: Option<Vec<Project>>,
    #[serde(alias = "project_groups")]
    pub project_groups: Option<Vec<ProjectGroup>>,
    pub editor: Option<EditorSettings>,
    pub code_runner: Option<CodeRunnerSettings>,
    pub agents: Option<AgentSettings>,
    pub agent_baseline: Option<AgentSettings>,
    pub removed_repos: Option<Vec<String>>,
    pub last_opened_repo: Option<String>,
    pub keybindings: Option<BTreeMap<String, String>>,
    pub single_project_open: Option<bool>,
    pub projects_bottom_padding: Option<u32>,
    pub icon_only_tabs: Option<bool>,
    pub show_icon_names_on_hover: Option<bool>,
    pub tab_style: Option<TabStyle>,
    pub status_bar_tasks_view: Option<String>,
    pub hidden_status_bar_items: Option<Vec<String>>,
    pub status_bar_item_order: Option<Vec<String>>,
    pub status_bar_ai_usage: Option<StatusBarAiUsage>,
    pub backup_time_zone: Option<String>,
    pub default_projects_folder: Option<String>,
    pub keep_awake: Option<crate::daemon::keep_awake::Settings>,
    pub link_target: Option<String>,
    pub browser_zoom: Option<u32>,
    pub devtools_zoom: Option<u32>,
    pub chat: Option<ChatSettings>,
    pub ai_chat: Option<AiChatSettings>,
}

impl Default for AppSettingsPatch {
    fn default() -> Self {
        Self {
            theme: None,
            color_mode: None,
            font_zoom: None,
            commit_verbosity: None,
            selected_prompt: None,
            clear_selected_prompt: false,
            projects: None,
            project_groups: None,
            editor: None,
            code_runner: None,
            agents: None,
            agent_baseline: None,
            removed_repos: None,
            last_opened_repo: None,
            keybindings: None,
            single_project_open: None,
            projects_bottom_padding: None,
            icon_only_tabs: None,
            show_icon_names_on_hover: None,
            tab_style: None,
            status_bar_tasks_view: None,
            hidden_status_bar_items: None,
            status_bar_item_order: None,
            status_bar_ai_usage: None,
            backup_time_zone: None,
            default_projects_folder: None,
            keep_awake: None,
            link_target: None,
            browser_zoom: None,
            devtools_zoom: None,
            chat: None,
            ai_chat: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PortableFile {
    projects: Vec<Project>,
    #[serde(alias = "project_groups")]
    project_groups: Vec<ProjectGroup>,
    editor: EditorSettings,
    code_runner: CodeRunnerSettings,
    agents: AgentSettings,
    removed_repos: Vec<String>,
    last_opened_repo: String,
    commit_verbosity: String,
    selected_prompt: Option<u8>,
    font_zoom: u32,
    base_font_size: u32,
    theme: String,
    color_mode: String,
    toolbar_labels: bool,
    #[serde(default = "default_link_target")]
    link_target: String,
    #[serde(deserialize_with = "read_browser_zoom")]
    browser_zoom: u32,
    #[serde(deserialize_with = "read_devtools_zoom")]
    devtools_zoom: u32,
    chat: ChatSettings,
    ai_chat: AiChatSettings,
    folder_color_background: bool,
    folder_color_background_unique: bool,
    folder_font_color: bool,
    folder_font_color_unique: bool,
    folder_indicator: bool,
    single_project_open: bool,
    icon_only_tabs: bool,
    show_icon_names_on_hover: bool,
    #[serde(deserialize_with = "read_tab_style")]
    tab_style: TabStyle,
    #[serde(deserialize_with = "crate::settings_backup::read_zone")]
    backup_time_zone: String,
    default_projects_folder: String,
    #[serde(deserialize_with = "crate::daemon::keep_awake::read")]
    keep_awake: crate::daemon::keep_awake::Settings,
    projects_row_height: u32,
    projects_padding: u32,
    #[serde(deserialize_with = "read_project_bottom_padding")]
    projects_bottom_padding: u32,
    projects_text_size: u32,
    explorer_row_height: u32,
    explorer_padding: u32,
    explorer_text_size: u32,
    search_row_height: u32,
    search_spacing: u32,
    search_text_size: u32,
    skills_row_height: u32,
    skills_header_size: u32,
    skills_description_size: u32,
    terminal_font_size: u32,
    terminal_line_height: u32,
    status_bar_text_size: u32,
    status_bar_group_gap: u32,
    #[serde(deserialize_with = "read_status_bar_task_gap")]
    status_bar_task_gap: u32,
    #[serde(deserialize_with = "read_status_bar_tasks_view")]
    status_bar_tasks_view: String,
    #[serde(deserialize_with = "read_status_bar_items")]
    hidden_status_bar_items: Vec<String>,
    #[serde(deserialize_with = "read_status_bar_items")]
    status_bar_item_order: Vec<String>,
    #[serde(deserialize_with = "read_status_bar_ai_usage")]
    status_bar_ai_usage: StatusBarAiUsage,
    chat_text_size: u32,
    chat_line_height: u32,
    chat_message_gap: u32,
    chat_width: u32,
    model: String,
    thinking: String,
    commit_agent: String,
    prompts: Vec<String>,
    keybindings: BTreeMap<String, String>,
}

impl Default for PortableFile {
    fn default() -> Self {
        Self {
            projects: Vec::new(),
            project_groups: Vec::new(),
            editor: EditorSettings::default(),
            code_runner: CodeRunnerSettings::default(),
            agents: AgentSettings::default(),
            removed_repos: Vec::new(),
            last_opened_repo: String::new(),
            commit_verbosity: DEFAULT_VERBOSITY.to_string(),
            selected_prompt: None,
            font_zoom: DEFAULT_ZOOM,
            base_font_size: DEFAULT_BASE_FONT,
            theme: DEFAULT_THEME.to_string(),
            color_mode: DEFAULT_COLOR_MODE.to_string(),
            toolbar_labels: false,
            link_target: default_link_target(),
            browser_zoom: DEFAULT_BROWSER_ZOOM,
            devtools_zoom: DEFAULT_DEVTOOLS_ZOOM,
            chat: ChatSettings::default(),
            ai_chat: AiChatSettings::default(),
            folder_color_background: false,
            folder_color_background_unique: false,
            folder_font_color: false,
            folder_font_color_unique: false,
            folder_indicator: false,
            single_project_open: false,
            icon_only_tabs: false,
            show_icon_names_on_hover: false,
            tab_style: TabStyle::default(),
            backup_time_zone: "UTC".into(),
            default_projects_folder: String::new(),
            keep_awake: Default::default(),
            projects_row_height: DEFAULT_PROJECTS_ROW_HEIGHT,
            projects_padding: DEFAULT_PROJECTS_PADDING,
            projects_bottom_padding: DEFAULT_PROJECTS_BOTTOM_PADDING,
            projects_text_size: DEFAULT_PROJECTS_TEXT_SIZE,
            explorer_row_height: DEFAULT_EXPLORER_ROW_HEIGHT,
            explorer_padding: DEFAULT_EXPLORER_PADDING,
            explorer_text_size: DEFAULT_EXPLORER_TEXT_SIZE,
            search_row_height: DEFAULT_SEARCH_ROW_HEIGHT,
            search_spacing: DEFAULT_SEARCH_SPACING,
            search_text_size: DEFAULT_SEARCH_TEXT_SIZE,
            skills_row_height: DEFAULT_SKILLS_ROW_HEIGHT,
            skills_header_size: DEFAULT_SKILLS_HEADER_SIZE,
            skills_description_size: DEFAULT_SKILLS_DESCRIPTION_SIZE,
            terminal_font_size: DEFAULT_TERMINAL_FONT_SIZE,
            terminal_line_height: DEFAULT_TERMINAL_LINE_HEIGHT,
            status_bar_text_size: DEFAULT_STATUS_BAR_TEXT_SIZE,
            status_bar_group_gap: 0,
            status_bar_task_gap: 0,
            status_bar_tasks_view: "all".into(),
            hidden_status_bar_items: Vec::new(),
            status_bar_item_order: Vec::new(),
            status_bar_ai_usage: StatusBarAiUsage::default(),
            chat_text_size: DEFAULT_CHAT_TEXT_SIZE,
            chat_line_height: DEFAULT_CHAT_LINE_HEIGHT,
            chat_message_gap: DEFAULT_CHAT_MESSAGE_GAP,
            chat_width: DEFAULT_CHAT_WIDTH,
            model: String::new(),
            thinking: DEFAULT_THINKING.to_string(),
            commit_agent: String::new(),
            prompts: vec![String::new(); 3],
            keybindings: BTreeMap::new(),
        }
    }
}

struct Loaded {
    folder: String,
    shared: bool,
    warning: Option<String>,
    file: PortableFile,
}

#[derive(Debug, PartialEq, Eq)]
enum FolderPlan {
    Adopt,
    Write,
}

pub fn app_settings(app: &AppHandle) -> Result<AppSettings, String> {
    with_settings_lock(|| {
        let migration = crate::app_storage::migrate(app,"","");
        let mut loaded = load_locked(app)?;
        if let Err(error)=migration {loaded.warning.get_or_insert(error);}
        crate::agents::configure_performance(&loaded.file.agents);
        crate::agents::remote::configure_keep_awake(loaded.file.keep_awake);
        Ok(view_of(&loaded))
    })
}

pub fn preview_app_settings(settings_folder: String) -> Result<AppSettings, String> {
    with_settings_lock(|| preview_folder(&settings_folder))
}

pub fn save_app_settings(
    app: &AppHandle,
    settings_folder: String,
    font_zoom: u32,
    base_font_size: u32,
    theme: String,
    color_mode: String,
    toolbar_labels: bool,
    folder_color_background: bool,
    folder_color_background_unique: bool,
    folder_font_color: bool,
    folder_font_color_unique: bool,
    folder_indicator: bool,
    projects_row_height: u32,
    projects_padding: u32,
    projects_bottom_padding: u32,
    projects_text_size: u32,
    explorer_row_height: u32,
    explorer_padding: u32,
    explorer_text_size: u32,
    search_row_height: u32,
    search_spacing: u32,
    search_text_size: u32,
    skills_row_height: u32,
    skills_header_size: u32,
    skills_description_size: u32,
    terminal_font_size: u32,
    terminal_line_height: u32,
    status_bar_text_size: u32,
    status_bar_group_gap: u32,
    status_bar_task_gap: u32,
    chat_text_size: u32,
    chat_line_height: u32,
    chat_message_gap: u32,
    chat_width: u32,
    selected_prompt: Option<u8>,
    prompts: Vec<String>,
) -> Result<AppSettings, String> {
    with_settings_lock(|| {
        let loaded = load_locked(app)?;
        let mut next_folder = normalize_folder(&settings_folder);
        if next_folder.is_empty() {
            next_folder = ensure_default_folder()?;
        } else if !is_default_folder(&next_folder) {
            validate_folder(&next_folder)?;
        } else {
            ensure_default_folder()?;
        }
        if loaded.warning.is_some()
            && same_folder(&loaded.folder, &next_folder)
            && settings_path(&next_folder).is_file()
        {
            return Err(loaded.warning.clone().unwrap_or_else(|| {
                "Couldn't read the settings file, so it was left unchanged.".into()
            }));
        }

        let zoom = clamp_zoom(font_zoom);
        let base_font = clamp_explorer(
            base_font_size,
            MIN_BASE_FONT,
            MAX_BASE_FONT,
            DEFAULT_BASE_FONT,
        );
        let theme = normalize_theme(&theme);
        let color_mode = normalize_color_mode(&color_mode);
        let prompt = normalize_prompt(selected_prompt);
        let prompts = normalize_prompts(prompts);
        let destination_exists = settings_path(&next_folder).is_file();
        let plan = folder_plan(&loaded.folder, &next_folder, destination_exists);

        if !same_folder(&loaded.folder,&next_folder) && !crate::app_storage::migrate(app,"","")?.message.is_empty(){return Err("Resolve the storage conflict before switching App Config.".into())}
        crate::app_storage::switch(&loaded.folder,&next_folder,destination_exists)?;
        match plan {
            FolderPlan::Adopt => {
                let path = settings_path(&next_folder);
                add_missing_defaults(&path)?;
                let file = read_active_file(&path)?.normalize();
                write_pointer(app, &next_folder)?;
                cache_settings_file(&next_folder, Some(&cached_settings_path()), &file);
                crate::agents::configure_performance(&file.agents);
                crate::agents::remote::configure_keep_awake(file.keep_awake);
                Ok(view_of(&Loaded {
                    folder: next_folder,
                    shared: true,
                    warning: None,
                    file,
                }))
            }
            FolderPlan::Write => {
                let mut file = loaded.file;
                file.font_zoom = zoom;
                file.base_font_size = base_font;
                file.theme = theme;
                file.color_mode = color_mode;
                file.toolbar_labels = toolbar_labels;
                file.folder_color_background = folder_color_background;
                file.folder_color_background_unique = folder_color_background_unique;
                file.folder_font_color = folder_font_color;
                file.folder_font_color_unique = folder_font_color_unique;
                file.folder_indicator = folder_indicator;
                file.projects_row_height = projects_row_height;
                file.projects_padding = projects_padding;
                file.projects_bottom_padding = projects_bottom_padding;
                file.projects_text_size = projects_text_size;
                file.explorer_row_height = explorer_row_height;
                file.explorer_padding = explorer_padding;
                file.explorer_text_size = explorer_text_size;
                file.search_row_height = search_row_height;
                file.search_spacing = search_spacing;
                file.search_text_size = search_text_size;
                file.skills_row_height = skills_row_height;
                file.skills_header_size = skills_header_size;
                file.skills_description_size = skills_description_size;
                file.terminal_font_size = terminal_font_size;
                file.terminal_line_height = terminal_line_height;
                file.status_bar_text_size = status_bar_text_size;
                file.status_bar_group_gap = status_bar_group_gap;
                file.status_bar_task_gap = status_bar_task_gap;
                file.chat_text_size = chat_text_size;
                file.chat_line_height = chat_line_height;
                file.chat_message_gap = chat_message_gap;
                file.chat_width = chat_width;
                file.selected_prompt = prompt;
                file.prompts = prompts;
                file.normalize_in_place();
                let path = settings_path(&next_folder);
                if !same_folder(&loaded.folder,&next_folder) {
                    write_config(&path, &file, true)?;
                } else {
                    write_portable_file(&path, &file)?;
                }

                write_pointer(app, &next_folder)?;
                cache_settings_file(&next_folder, Some(&cached_settings_path()), &file);
                crate::agents::configure_performance(&file.agents);
                crate::agents::remote::configure_keep_awake(file.keep_awake);
                Ok(view_of(&Loaded {
                    folder: next_folder,
                    shared: true,
                    warning: None,
                    file,
                }))
            }
        }
    })
}

// Apply just the changes from this window to the latest file under the settings lock.
fn merge_agent_edit(current: &AgentSettings, base: &AgentSettings, edit: &AgentSettings) -> Result<AgentSettings, String> {
    fn merge(current: &mut JsonValue, base: &JsonValue, edit: &JsonValue) {
        if base == edit {
            return;
        }
        if let (Some(before), Some(after)) = (base.as_object(), edit.as_object()) {
            if !current.is_object() {
                *current = json!({});
            }
            for key in before.keys().filter(|key| !after.contains_key(*key)) {
                current.as_object_mut().unwrap().remove(key);
            }
            for (key, value) in after {
                if before.get(key) != Some(value) {
                    merge(&mut current[key], &base[key], value);
                }
            }
        } else {
            *current = edit.clone();
        }
    }
    let mut value = json!(current);
    merge(&mut value, &json!(base), &json!(edit));
    serde_json::from_value(value).map_err(|e| format!("Couldn't merge agent preferences: {e}"))
}

fn graph_preference<'de,D:serde::Deserializer<'de>>(d:D)->Result<bool,D::Error>{
    Ok(serde_json::Value::deserialize(d)?.as_bool().unwrap_or(true))
}

#[tauri::command]
pub async fn set_code_graph(app: AppHandle, service:tauri::State<'_,crate::code_graph::Service>, enabled:bool)->Result<(),String>{
    with_settings_lock(||{
        let (path,mut file)=writable_file(&app)?;
        file.agents.code_graph=enabled;
        write_portable_file(&path,&file)?;
        if let Some(dir)=path.parent(){cache_settings_file(&dir.to_string_lossy(),Some(&cached_settings_path()),&file);}
        service.enable(&app,enabled);
        Ok(())
    })
}

#[tauri::command]
pub async fn set_code_mode(app: AppHandle, mode: crate::codemode::Mode) -> Result<(), String> {
    crate::codemode::change_mode(mode, || with_settings_lock(|| {
        let (path, mut file) = writable_file(&app)?;
        file.agents.code_mode = mode;
        write_portable_file(&path, &file)?;
        if let Some(dir) = path.parent() {
            cache_settings_file(&dir.to_string_lossy(), Some(&cached_settings_path()), &file);
        }
        Ok(())
    }))
}

pub fn keep_agents_running(app: &AppHandle) -> bool {
    app_settings(app).map_or(true, |settings| settings.agents.keep_running)
}

#[test]
fn agents_keep_running_unless_turned_off() {
    assert!(serde_json::from_str::<AgentSettings>("{}").unwrap().keep_running);
    assert!(!serde_json::from_str::<AgentSettings>(r#"{"keepRunning":false}"#).unwrap().keep_running);
    let daemon: AgentSettings = serde_json::from_str(r#"{"chatRuntime":"daemon"}"#).unwrap();
    assert_eq!(daemon.chat_runtime, AgentRuntime::Daemon);
    assert_eq!(serde_json::to_value(daemon).unwrap()["chatRuntime"], "daemon");
}

#[test]
fn agent_runtime_defaults_to_daemon() {
    for raw in ["{}", r#"{"chatRuntime":"acpx"}"#, r#"{"chatRuntime":"paseo"}"#, r#"{"chatRuntime":"next"}"#, r#"{"chatRuntime":null}"#, r#"{"chatRuntime":3}"#] {
        assert_eq!(serde_json::from_str::<AgentSettings>(raw).unwrap().chat_runtime, AgentRuntime::Daemon);
    }
    let saved: AgentSettings = serde_json::from_str(r#"{"chatRuntime":"paseo"}"#).unwrap();
    assert_eq!(serde_json::to_value(saved).unwrap()["chatRuntime"], "daemon");
}

#[test]
fn code_mode_compatibility() {
    for raw in ["{}", r#"{"codeGraph":null}"#, r#"{"codeGraph":"invalid"}"#] {
        assert!(serde_json::from_str::<AgentSettings>(raw).unwrap().code_graph);
    }
    let off:AgentSettings=serde_json::from_str(r#"{"codeGraph":false}"#).unwrap();
    assert_eq!(serde_json::to_value(off).unwrap()["codeGraph"],false);
    for raw in ["{}", r#"{"codeMode":"on"}"#, r#"{"codeMode":42}"#, r#"{"codeMode":null}"#] {
        let settings: AgentSettings = serde_json::from_str(raw).unwrap();
        assert_eq!(settings.code_mode, crate::codemode::Mode::Off);
    }
    for mode in ["off", "readOnly", "full"] {
        let settings: AgentSettings = serde_json::from_value(serde_json::json!({"codeMode":mode,"computerUse":false})).unwrap();
        let saved = serde_json::to_value(settings).unwrap();
        assert_eq!(saved["codeMode"], mode);
        assert_eq!(saved["computerUse"], false);
    }
}

pub fn patch_app_settings(app: &AppHandle, patch: AppSettingsPatch) -> Result<(), String> {
    with_settings_lock(|| {
        let (path, mut file) = writable_file(app)?;
        if let Some(projects) = patch.projects {
            file.projects = merge_project_paths(projects, &file.projects, &current_machine_guid());
        }
        if let Some(groups) = patch.project_groups {
            file.project_groups = groups;
        }
        if let Some(editor) = patch.editor {
            file.editor = editor;
        }
        if let Some(code_runner) = patch.code_runner {
            file.code_runner = code_runner;
        }
        if let Some(agents) = patch.agents {
            let mode = file.agents.code_mode;
            let graph = file.agents.code_graph;
            let runtime = file.agents.chat_runtime;
            file.agents = match patch.agent_baseline {
                Some(base) => merge_agent_edit(&file.agents, &base, &agents)?,
                None => agents,
            };
            file.agents.code_mode = mode;
            file.agents.code_graph = graph;
            file.agents.chat_runtime = runtime;
        }
        if let Some(paths) = patch.removed_repos {
            file.removed_repos = clean_paths(paths);
        }
        if let Some(path) = patch.last_opened_repo {
            file.last_opened_repo = path.trim().to_string();
        }
        if let Some(theme) = patch.theme {
            file.theme = normalize_theme(&theme);
        }
        if let Some(mode) = patch.color_mode {
            file.color_mode = normalize_color_mode(&mode);
        }
        if let Some(zoom) = patch.font_zoom {
            file.font_zoom = clamp_zoom(zoom);
        }
        if let Some(verbosity) = patch.commit_verbosity {
            file.commit_verbosity = normalize_verbosity(&verbosity);
        }
        if patch.clear_selected_prompt {
            file.selected_prompt = None;
        } else if let Some(prompt) = patch.selected_prompt {
            file.selected_prompt = normalize_prompt(Some(prompt));
        }
        if let Some(keybindings) = patch.keybindings {
            file.keybindings = keybindings;
        }
        if let Some(single) = patch.single_project_open {
            file.single_project_open = single;
        }
        if let Some(padding) = patch.projects_bottom_padding {
            file.projects_bottom_padding = padding;
        }
        if let Some(enabled) = patch.icon_only_tabs {
            file.icon_only_tabs = enabled;
        }
        if let Some(enabled) = patch.show_icon_names_on_hover {
            file.show_icon_names_on_hover = enabled;
        }
        if let Some(style) = patch.tab_style {
            file.tab_style = style;
        }
        if let Some(view) = patch.status_bar_tasks_view {
            file.status_bar_tasks_view = normalize_status_bar_tasks_view(&view);
        }
        if let Some(items) = patch.hidden_status_bar_items {
            file.hidden_status_bar_items = items;
        }
        if let Some(order) = patch.status_bar_item_order {
            file.status_bar_item_order = order;
        }
        if let Some(ai_usage) = patch.status_bar_ai_usage {
            file.status_bar_ai_usage = ai_usage.normalized();
        }
        if let Some(zone) = patch.backup_time_zone {
            jiff::tz::TimeZone::get(&zone).map_err(|_| "Choose a valid backup time zone.")?;
            file.backup_time_zone = zone;
        }
        if let Some(settings) = patch.keep_awake {
            file.keep_awake = settings;
        }
        if let Some(folder) = patch.default_projects_folder {
            file.default_projects_folder = folder.trim().to_string();
        }
        if let Some(target) = patch.link_target {
            file.link_target = target;
        }
        if let Some(zoom) = patch.browser_zoom {
            file.browser_zoom = normalize_browser_zoom(zoom, DEFAULT_BROWSER_ZOOM);
        }
        if let Some(zoom) = patch.devtools_zoom {
            file.devtools_zoom = normalize_browser_zoom(zoom, DEFAULT_DEVTOOLS_ZOOM);
        }
        if let Some(chat) = patch.chat {
            file.chat = chat;
        }
        if let Some(ai_chat) = patch.ai_chat {
            file.ai_chat = ai_chat;
        }
        file.normalize_in_place();
        write_portable_file(&path, &file)?;
        crate::agents::configure_performance(&file.agents);
        crate::agents::remote::configure_keep_awake(file.keep_awake);
        if let Some(dir) = path.parent() {
            cache_settings_file(&dir.to_string_lossy(), Some(&cached_settings_path()), &file);
        }
        Ok(())
    })
}

/// The settings file and its contents, ready to change and write back.
/// The default folder gets a fresh `ce-ade.json` when it has none yet.
fn writable_file(app: &AppHandle) -> Result<(PathBuf, PortableFile), String> {
    let folder = settings_folder(app)?;
    let path = settings_path(&folder);
    if !path.is_file() {
        if is_default_folder(&folder) {
            return Ok((path, PortableFile::default()));
        }
        return Err(format!("Settings file not found: {}", path.display()));
    }
    Ok((path.clone(), read_active_file(&path)?.normalize()))
}

pub fn write_shared_ai(app: &AppHandle, agent: &str, prompts: &[String]) -> Result<bool, String> {
    with_settings_lock(|| {
        let (path, mut file) =
            writable_file(app).map_err(|error| format!("Couldn't save AI settings. {error}"))?;
        file.commit_agent = normalize_commit_agent(agent);
        file.prompts = normalize_prompts(prompts.to_vec());
        write_portable_file(&path, &file)?;
        if let Some(dir) = path.parent() {
            cache_settings_file(&dir.to_string_lossy(), Some(&cached_settings_path()), &file);
        }

        Ok(true)
    })
}

pub fn shared_string(app: &AppHandle, name: &str) -> Option<Option<String>> {
    with_settings_lock(|| {
        let file = load_locked(app)?.file;
        let value = match name {
            "model" => file.model,
            "thinking" => file.thinking,
            "commitAgent" => file.commit_agent,
            "prompt1" => file.prompts.first().cloned().unwrap_or_default(),
            "prompt2" => file.prompts.get(1).cloned().unwrap_or_default(),
            "prompt3" => file.prompts.get(2).cloned().unwrap_or_default(),
            _ => return Ok(None),
        };
        let value = value.trim().to_string();
        if value.is_empty() {
            Ok(Some(None))
        } else {
            Ok(Some(Some(value)))
        }
    })
    .ok()
    .flatten()
}

pub(crate) fn with_settings_lock<T>(body: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _file = crate::app_storage::storage_lock()?;
    body()
}

fn preview_folder(settings_folder: &str) -> Result<AppSettings, String> {
    let folder = normalize_folder(settings_folder);
    if folder.is_empty() {
        return Err("Choose a folder.".into());
    }
    validate_folder(&folder)?;
    let path = settings_path(&folder);
    if !path.is_file() {
        return Ok(view_of(&Loaded {
            folder,
            shared: false,
            warning: None,
            file: PortableFile::default(),
        }));
    }
    match read_portable_file(&path) {
        Ok(file) => Ok(view_of(&Loaded {
            folder,
            shared: true,
            warning: None,
            file: file.normalize(),
        })),
        Err(error) => Ok(view_of(&Loaded {
            folder,
            shared: false,
            warning: Some(error),
            file: PortableFile::default(),
        })),
    }
}

fn load_locked(app: &AppHandle) -> Result<Loaded, String> {
    let folder = settings_folder(app)?;
    load_folder_with_cache(&folder, Some(&cached_settings_path()))
}

fn cached_settings_path() -> PathBuf {
    state_folder().join("settings-cache.json")
}

fn cached_theme_css_path() -> PathBuf {
    state_folder().join("theme-cache.css")
}

fn cache_settings_file(folder: &str, cache_path: Option<&Path>, file: &PortableFile) {
    if is_default_folder(folder) {
        return;
    }
    let Some(cache) = cache_path else {
        return;
    };
    if let Some(parent) = cache.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let mut safe = file.clone();
    safe.agents.mcp_servers.clear();
    let _ = write_portable_file(cache, &safe);
}

fn cache_theme_css_file(folder: &str, cache_path: Option<&Path>, css: &str) {
    if is_default_folder(folder) {
        return;
    }
    let Some(cache) = cache_path else {
        return;
    };
    if let Some(parent) = cache.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let _ = fs::write(cache, css);
}

fn load_folder_with_cache(folder: &str, cache_path: Option<&Path>) -> Result<Loaded, String> {
    let loaded = load_folder(folder)?;
    if !is_default_folder(folder) {
        if loaded.shared && loaded.warning.is_none() {
            cache_settings_file(folder, cache_path, &loaded.file);
        } else if !settings_path(folder).is_file() {
            if let Some(cache) = cache_path.filter(|path| path.is_file()) {
                if let Ok(cached) = read_portable_file(cache) {
                    return Ok(Loaded {
                        folder: folder.to_string(),
                        shared: false,
                        warning: Some(
                            "Shared settings folder is unavailable. Using cached settings until it reconnects."
                                .into(),
                        ),
                        file: cached.normalize(),
                    });
                }
            }
        }
    }
    Ok(loaded)
}

fn read_theme_css_with_cache(folder: &str, cache_path: Option<&Path>) -> Result<String, String> {
    if !is_default_folder(folder) && !Path::new(folder).is_dir() {
        if let Some(cache) = cache_path {
            return Ok(fs::read_to_string(cache).unwrap_or_default());
        }
    }
    let css = read_theme_css_file(folder)?;
    cache_theme_css_file(folder, cache_path, &css);
    Ok(css)
}

/// Reads `ce-ade.json` from `folder`. The default folder gets a new file with
/// defaults on first launch. A missing or unreadable file elsewhere loads defaults
/// with a warning and is left untouched.
fn load_folder(folder: &str) -> Result<Loaded, String> {
    let path = settings_path(folder);
    if !path.is_file() {
        if is_default_folder(folder) {
            let file = PortableFile::default();
            write_config(&path, &file,true)?;

            return Ok(Loaded {
                folder: folder.to_string(),
                shared: true,
                warning: None,
                file,
            });
        }
        return Ok(Loaded {
            warning: Some(format!("Settings file not found: {}", path.display())),
            folder: folder.to_string(),
            shared: false,
            file: PortableFile::default(),
        });
    }

    match read_active_file(&path) {
        Ok(file) => Ok(Loaded {
            folder: folder.to_string(),
            shared: true,
            warning: None,
            file: file.normalize(),
        }),
        Err(error) => Ok(Loaded {
            folder: folder.to_string(),
            shared: false,
            warning: Some(error),
            file: PortableFile::default(),
        }),
    }
}

fn view_of(loaded: &Loaded) -> AppSettings {
    let file = &loaded.file;
    let machine_guid = current_machine_guid();
    let projects = file.projects.iter().cloned().map(|mut project| {
        let local = project.paths.iter().find(|entry| entry.machine_guid.eq_ignore_ascii_case(&machine_guid))
            .or_else(|| project.paths.iter().find(|entry| entry.machine_guid.is_empty() && Path::new(&entry.path).is_dir()));
        project.local_path = local.is_some();
        project.path = local.or_else(|| project.paths.first()).map(|entry| entry.path.clone()).unwrap_or_default();
        project
    }).collect();
    AppSettings {
        settings_file: settings_path(&loaded.folder).display().to_string(),
        settings_folder: loaded.folder.clone(),
        default_settings_folder: config_default().display().to_string(),
        shared: loaded.shared,
        warning: loaded.warning.clone(),
        projects,
        machine_guid,
        project_groups: file.project_groups.clone(),
        editor: file.editor.clone(),
        code_runner: file.code_runner.clone(),
        agents: file.agents.clone(),
        removed_repos: file.removed_repos.clone(),
        last_opened_repo: file.last_opened_repo.clone(),
        commit_verbosity: file.commit_verbosity.clone(),
        selected_prompt: file.selected_prompt,
        font_zoom: file.font_zoom,
        base_font_size: file.base_font_size,
        theme: file.theme.clone(),
        color_mode: file.color_mode.clone(),
        toolbar_labels: file.toolbar_labels,
        link_target: file.link_target.clone(),
        browser_zoom: file.browser_zoom,
        devtools_zoom: file.devtools_zoom,
        chat: file.chat.clone(),
        ai_chat: file.ai_chat.clone(),
        folder_color_background: file.folder_color_background,
        folder_color_background_unique: file.folder_color_background_unique,
        folder_font_color: file.folder_font_color,
        folder_font_color_unique: file.folder_font_color_unique,
        folder_indicator: file.folder_indicator,
        single_project_open: file.single_project_open,
        icon_only_tabs: file.icon_only_tabs,
        show_icon_names_on_hover: file.show_icon_names_on_hover,
        tab_style: file.tab_style.clone(),
        backup_time_zone: file.backup_time_zone.clone(),
        default_projects_folder: file.default_projects_folder.clone(),
        keep_awake: file.keep_awake,
        projects_row_height: file.projects_row_height,
        projects_padding: file.projects_padding,
        projects_bottom_padding: file.projects_bottom_padding,
        projects_text_size: file.projects_text_size,
        explorer_row_height: file.explorer_row_height,
        explorer_padding: file.explorer_padding,
        explorer_text_size: file.explorer_text_size,
        search_row_height: file.search_row_height,
        search_spacing: file.search_spacing,
        search_text_size: file.search_text_size,
        skills_row_height: file.skills_row_height,
        skills_header_size: file.skills_header_size,
        skills_description_size: file.skills_description_size,
        terminal_font_size: file.terminal_font_size,
        terminal_line_height: file.terminal_line_height,
        status_bar_text_size: file.status_bar_text_size,
        status_bar_group_gap: file.status_bar_group_gap,
        status_bar_task_gap: file.status_bar_task_gap,
        status_bar_tasks_view: file.status_bar_tasks_view.clone(),
        hidden_status_bar_items: file.hidden_status_bar_items.clone(),
        status_bar_item_order: file.status_bar_item_order.clone(),
        status_bar_ai_usage: file.status_bar_ai_usage.clone(),
        chat_text_size: file.chat_text_size,
        chat_line_height: file.chat_line_height,
        chat_message_gap: file.chat_message_gap,
        chat_width: file.chat_width,
        model: file.model.clone(),
        thinking: file.thinking.clone(),
        commit_agent: file.commit_agent.clone(),
        prompts: file.prompts.clone(),
        keybindings: file.keybindings.clone(),
    }
}

pub(crate) fn legacy_folder() -> PathBuf {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(format!(".{}", profile()))
}

pub fn default_settings_folder() -> PathBuf { app_data_root() }

pub(crate) fn app_data_root() -> PathBuf {
    #[cfg(windows)]
    {
        let base = if cfg!(test) { None } else { std::env::var_os("LOCALAPPDATA").map(PathBuf::from) };
        base.unwrap_or_else(|| legacy_folder().parent().unwrap().join("AppData/Local")).join(profile())
    }
    #[cfg(not(windows))]
    legacy_folder()
}

pub(crate) fn config_default() -> PathBuf {
    if cfg!(windows) { app_data_root().join("config") } else { app_data_root() }
}

fn ensure_default_folder() -> Result<String, String> {
    let folder = config_default();
    fs::create_dir_all(&folder)
        .map_err(|error| format!("Couldn't create {}: {error}", folder.display()))?;
    Ok(normalize_folder(&folder.display().to_string()))
}

fn is_default_folder(folder: &str) -> bool {
    same_folder(folder, &config_default().display().to_string())
}

/// The default folder is not stored, so moving the home folder keeps working.
fn write_pointer(app: &AppHandle, folder: &str) -> Result<(), String> {
    let store = app
        .store(POINTER_STORE)
        .map_err(|error| error.to_string())?;
    let old = store.get(POINTER_KEY);
    if is_default_folder(folder) && !legacy_folder().is_dir() {
        store.delete(POINTER_KEY);
    } else {
        store.set(POINTER_KEY, folder);
    }
    if let Err(error)=store.save(){
        if let Some(value)=old {store.set(POINTER_KEY,value);} else {store.delete(POINTER_KEY);}
        return Err(error.to_string());
    }
    Ok(())
}

/// Respect pre-AppData installations until the user resets the selector.
pub(crate) fn settings_folder(app: &AppHandle) -> Result<String, String> {
    let store = app
        .store(POINTER_STORE)
        .map_err(|error| error.to_string())?;
    let chosen = store
        .get(POINTER_KEY)
        .and_then(|value| value.as_str().map(normalize_folder))
        .unwrap_or_default();
    if chosen.is_empty() && legacy_folder().join(SETTINGS_FILE_NAME).is_file() {
        return Ok(legacy_folder().display().to_string());
    }
    if chosen.is_empty() || is_default_folder(&chosen) {
        return ensure_default_folder();
    }
    Ok(chosen)
}

/// Open tabs, the tasks bridge, and the browser bridge.
///
/// Debug builds start with an independent profile, including the first launch.
pub fn state_folder() -> PathBuf {
    default_settings_folder().join(state_folder_name())
}

fn state_folder_name() -> &'static str {
    if cfg!(debug_assertions) {
        DEV_STATE_FOLDER_NAME
    } else {
        STATE_FOLDER_NAME
    }
}

fn workspace_state_path() -> PathBuf {
    state_folder().join(WORKSPACE_STATE_FILE)
}

/// Open tabs, pane sizes, and the last project. It stays on this computer even when
/// `ce-ade.json` lives in a shared folder.
pub fn read_workspace_state() -> Result<JsonValue, String> {
    read_state_file(&workspace_state_path())
}

/// Saved tabs and drafts of the installed app and of the debug build. Both list the same chats.
/// Fails when one exists but cannot be read, so nobody takes that for "no tabs".
pub(crate) fn saved_workspaces() -> Result<Vec<JsonValue>, String> {
    let mut found = Vec::new();
    let paths = if crate::dev_pair::role().is_some() {
        vec![workspace_state_path()]
    } else {
        workspace_state_paths(&app_data_root()).to_vec()
    };
    for path in paths {
        match fs::read(&path) {
            Ok(bytes) => found.push(serde_json::from_slice(&bytes).map_err(|e| format!("Could not read {}: {e}", path.display()))?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not read {}: {error}", path.display())),
        }
    }
    Ok(found)
}

/// Each build keeps its state in a data folder of its own, next to the other's.
fn workspace_state_paths(root: &Path) -> [PathBuf; 2] {
    let dot = if root.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.')) { "." } else { "" };
    [("ce-ade", STATE_FOLDER_NAME), ("ce-ade-dev", DEV_STATE_FOLDER_NAME)]
        .map(|(profile, state)| root.with_file_name(format!("{dot}{profile}")).join(state).join(WORKSPACE_STATE_FILE))
}

pub fn write_workspace_state(value: JsonValue) -> Result<(), String> {
    write_state_file(&workspace_state_path(), &value)
}

fn read_state_file(path: &Path) -> Result<JsonValue, String> {
    let Ok(bytes) = fs::read(path) else {
        return Ok(json!({}));
    };
    match serde_json::from_slice::<JsonValue>(&bytes) {
        Ok(value) if value.is_object() => Ok(value),
        _ => Ok(json!({})),
    }
}

fn write_state_file(path: &Path, value: &JsonValue) -> Result<(), String> {
    if !value.is_object() {
        return Err("Workspace state must be a JSON object.".into());
    }
    let payload =
        serde_json::to_vec(value).map_err(|error| format!("Couldn't save state: {error}"))?;
    if payload.len() > MAX_WORKSPACE_STATE_BYTES {
        return Err("Workspace state is larger than 4 MB, so it was not saved.".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Couldn't create {}: {error}", parent.display()))?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, &payload)
        .map_err(|error| format!("Couldn't save {}: {error}", path.display()))?;
    if fs::rename(&temporary, path).is_ok() {
        return Ok(());
    }
    let wrote = fs::write(path, &payload);
    let _ = fs::remove_file(&temporary);
    wrote.map_err(|error| format!("Couldn't save {}: {error}", path.display()))
}

fn settings_path(folder: &str) -> PathBuf {
    Path::new(folder).join(SETTINGS_FILE_NAME)
}

pub fn theme_css(app: &AppHandle) -> Result<String, String> {
    with_settings_lock(|| {
        let folder = settings_folder(app)?;
        read_theme_css_with_cache(&folder, Some(&cached_theme_css_path()))
    })
}

fn theme_css_path(folder: &str) -> PathBuf {
    Path::new(folder).join(THEME_CSS_FILE_NAME)
}

pub(crate) fn ensure_theme_css_file(folder: &str) -> Result<(), String> {
    if folder.is_empty() || !Path::new(folder).is_dir() {
        return Ok(());
    }
    let path = theme_css_path(folder);
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => file
            .write_all(THEME_CSS_TEMPLATE.as_bytes())
            .map_err(|error| {
                let _ = fs::remove_file(&path);
                format!("Couldn't create {}: {error}", path.display())
            }),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(format!("Couldn't create {}: {error}", path.display())),
    }
}

fn read_theme_css_file(folder: &str) -> Result<String, String> {
    if folder.is_empty() {
        return Ok(String::new());
    }
    ensure_theme_css_file(folder)?;
    let path = theme_css_path(folder);
    if !path.is_file() {
        return Ok(String::new());
    }
    let metadata = fs::metadata(&path)
        .map_err(|error| format!("Couldn't read {}: {error}", path.display()))?;
    if metadata.len() > MAX_THEME_CSS_BYTES {
        return Err(format!(
            "{} is larger than 256 KB, so it was not loaded.",
            path.display()
        ));
    }
    let bytes =
        fs::read(&path).map_err(|error| format!("Couldn't read {}: {error}", path.display()))?;
    if bytes.contains(&0) {
        return Err(format!("{} is not a text stylesheet.", path.display()));
    }
    let text =
        String::from_utf8(bytes).map_err(|_| format!("{} is not valid UTF-8.", path.display()))?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

// The chat reader already owns the storage lock. Avoid re-entering settings migration.
pub(crate) fn portable_projects(root: &Path) -> Vec<Project> {
    fs::read(root.join(SETTINGS_FILE_NAME)).ok()
        .and_then(|bytes| serde_json::from_slice::<PortableFile>(&bytes).ok())
        .map(|file| file.projects).unwrap_or_default()
}

fn read_portable_file(path: &Path) -> Result<PortableFile, String> {
    read_with_legacy_groups(path, || None)
}

fn read_active_file(path: &Path) -> Result<PortableFile, String> {
    read_with_legacy_groups(path, || read_workspace_state().ok()?.get("projectGroups").cloned())
}

// Only old files can inherit workspace groups. The next save writes an explicit list.
fn read_with_legacy_groups(path: &Path, legacy: impl FnOnce() -> Option<JsonValue>) -> Result<PortableFile, String> {
    let bytes =
        fs::read(path).map_err(|error| format!("Couldn't read {}: {error}", path.display()))?;
    let mut value: JsonValue = serde_json::from_slice(&bytes)
        .map_err(|error| format!("{} is not valid ce-ade settings: {error}", path.display()))?;
    if let Some(object) = value.as_object_mut()
        && !object.contains_key("projectGroups")
        && !object.contains_key("project_groups")
        && let Some(groups) = legacy()
    {
        object.insert("projectGroups".to_owned(), groups);
    }
    crate::local_config::hydrate(path, &mut value)?;
    prepare_workbench_json(&mut value);
    serde_json::from_value(value)
        .map_err(|error| format!("{} is not valid ce-ade settings: {error}", path.display()))
}

/// Projects, editor, and agent values that don't fit their shape are dropped
/// so the rest of the file still loads with defaults in their place.
fn prepare_workbench_json(value: &mut JsonValue) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    if let Some(projects) = object.get("projects").cloned() {
        match projects.as_array() {
            Some(items) => {
                let kept = items
                    .iter()
                    .filter(|item| serde_json::from_value::<Project>((*item).clone()).is_ok())
                    .cloned()
                    .collect::<Vec<_>>();
                object.insert("projects".to_string(), JsonValue::Array(kept));
            }
            None => {
                object.remove("projects");
            }
        }
    }
    if !object.contains_key("projectGroups") {
        if let Some(groups) = object.remove("project_groups") {
            object.insert("projectGroups".to_string(), groups);
        }
    }
    if let Some(groups) = object.get("projectGroups").cloned() {
        match groups.as_array() {
            Some(items) => {
                let kept = items
                    .iter()
                    .filter(|item| serde_json::from_value::<ProjectGroup>((*item).clone()).is_ok())
                    .cloned()
                    .collect::<Vec<_>>();
                object.insert("projectGroups".to_string(), JsonValue::Array(kept));
            }
            None => {
                object.remove("projectGroups");
            }
        }
    }
    if let Some(editor) = object.get_mut("editor").and_then(JsonValue::as_object_mut) {
        editor.remove("completionProjects");
        if !editor.get("completionEnabled").is_some_and(JsonValue::is_boolean) {
            editor.remove("completionEnabled");
        }
        for key in [
            "completionModel",
            "completionAlwaysIgnore",
            "wrapGlobs",
            "noWrapGlobs",
        ] {
            if !editor.get(key).is_some_and(JsonValue::is_string) {
                editor.remove(key);
            }
        }
        if !editor.get("completionMultiline").is_some_and(JsonValue::is_boolean) {
            editor.remove("completionMultiline");
        }
        for key in ["completionDelay", "completionTokens"] {
            if !editor.get(key).and_then(JsonValue::as_u64).is_some_and(|n| n <= u32::MAX as u64) {
                editor.remove(key);
            }
        }
        if let Some(JsonValue::Array(levels)) = editor.get_mut("foldLevels") {
            levels.retain(|level| level.as_u64().is_some_and(|n| n <= 7));
        } else {
            editor.remove("foldLevels");
        }
        if !editor.get("foldSubLevels").is_some_and(JsonValue::is_boolean) {
            editor.remove("foldSubLevels");
        }
        if !editor
            .get("autoRenameTagLanguages")
            .is_some_and(JsonValue::is_string)
        {
            editor.remove("autoRenameTagLanguages");
        }
        if !editor.get("autoCloseTag").is_some_and(JsonValue::is_boolean) {
            editor.remove("autoCloseTag");
        }
        if !editor.get("autoRenameTag").is_some_and(JsonValue::is_boolean) {
            editor.remove("autoRenameTag");
        }
        match editor.get("languageServers").and_then(JsonValue::as_array) {
            Some(items) => {
                let kept = items
                    .iter()
                    .filter(|item| {
                        serde_json::from_value::<LanguageServerConfig>((*item).clone()).is_ok()
                    })
                    .cloned()
                    .collect::<Vec<_>>();
                editor.insert("languageServers".to_string(), JsonValue::Array(kept));
            }
            None => {
                editor.remove("languageServers");
            }
        }
    }
    if object
        .get("editor")
        .is_some_and(|item| serde_json::from_value::<EditorSettings>(item.clone()).is_err())
    {
        object.remove("editor");
    }
    if let Some(agents) = object.get_mut("agents").and_then(JsonValue::as_object_mut) {
        match agents.get("alwaysAsk").cloned() {
            Some(JsonValue::Array(items)) => {
                let kept = items
                    .into_iter()
                    .filter(|item| item.as_str().is_some())
                    .collect();
                agents.insert("alwaysAsk".to_string(), JsonValue::Array(kept));
            }
            Some(_) => {
                agents.remove("alwaysAsk");
            }
            None => {}
        }
        match agents.get("permissionAllow").cloned() {
            Some(JsonValue::Array(items)) => {
                let kept = items
                    .into_iter()
                    .filter(|item| serde_json::from_value::<PermissionRule>(item.clone()).is_ok())
                    .collect();
                agents.insert("permissionAllow".to_string(), JsonValue::Array(kept));
            }
            Some(_) => {
                agents.remove("permissionAllow");
            }
            None => {}
        }
    }
    if object
        .get("agents")
        .is_some_and(|item| serde_json::from_value::<AgentSettings>(item.clone()).is_err())
    {
        object.remove("agents");
    }
    if let Some(runner) = object
        .get_mut("codeRunner")
        .and_then(JsonValue::as_object_mut)
    {
        for name in ["executorMap", "executorMapByFileExtension"] {
            match runner.get(name).cloned() {
                Some(value) => match value.as_object() {
                    Some(map) => {
                        let mut kept = serde_json::Map::new();
                        for (key, item) in map {
                            if let Some(text) = item.as_str() {
                                kept.insert(key.clone(), JsonValue::String(text.to_string()));
                            }
                        }
                        runner.insert(name.to_string(), JsonValue::Object(kept));
                    }
                    None => {
                        runner.remove(name);
                    }
                },
                None => {}
            }
        }
    }
    if object
        .get("codeRunner")
        .is_some_and(|item| serde_json::from_value::<CodeRunnerSettings>(item.clone()).is_err())
    {
        object.remove("codeRunner");
    }
    if let Some(keys) = object.get("keybindings").cloned() {
        match keys.as_object() {
            Some(map) => {
                let mut kept = serde_json::Map::new();
                for (key, value) in map {
                    let key = key.trim();
                    if key.is_empty() {
                        continue;
                    }
                    if let Some(text) = value.as_str() {
                        kept.insert(key.to_string(), JsonValue::String(text.to_string()));
                    }
                }
                object.insert("keybindings".to_string(), JsonValue::Object(kept));
            }
            None => {
                object.remove("keybindings");
            }
        }
    }
}

fn write_portable_file(path: &Path, file: &PortableFile) -> Result<(), String> {
    write_config(path, file, false)
}

fn write_config(path:&Path,file:&PortableFile, separate:bool)->Result<(),String>{
    let mut value = serde_json::to_value(file)
        .map_err(|error| format!("Couldn't save settings: {error}"))?;
    if let Some(projects) = value.get_mut("projects").and_then(JsonValue::as_array_mut) {
        for project in projects {
            if let Some(object) = project.as_object_mut() {
                if object.get("paths").and_then(JsonValue::as_array).is_some_and(Vec::is_empty) {
                    if let Some(path) = object.get("path").and_then(JsonValue::as_str).filter(|path| !path.trim().is_empty()) {
                        object.insert("paths".into(), json!([{ "machineGuid": "", "path": path }]));
                    }
                }
                object.remove("path");
                object.remove("localPath");
            }
        }
    }
    if path.file_name().is_some_and(|name| name == SETTINGS_FILE_NAME)
        && (separate || crate::local_config::active(path) || crate::local_config::versioned(path)?)
    {
        return crate::local_config::commit(path, &mut value);
    }
    let mut payload = serde_json::to_vec_pretty(&value)
        .map_err(|error| format!("Couldn't save settings: {error}"))?;
    payload.push(b'\n');
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, &payload)
        .map_err(|error| format!("Couldn't save {}: {error}", path.display()))?;
    if fs::rename(&temporary, path).is_ok() {
        return Ok(());
    }
    let wrote = fs::write(path, &payload);
    let _ = fs::remove_file(&temporary);
    wrote.map_err(|error| format!("Couldn't save {}: {error}", path.display()))
}

fn validate_folder(folder: &str) -> Result<(), String> {
    let path = Path::new(folder);
    if path.is_dir() {
        return Ok(());
    }
    if path.exists() {
        return Err(format!("{folder} is not a folder."));
    }
    Err(format!("Folder does not exist: {folder}"))
}

fn clean_paths(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
        .collect()
}

impl PortableFile {
    fn normalize(mut self) -> Self {
        self.normalize_in_place();
        self
    }

    fn normalize_in_place(&mut self) {
        self.projects = normalize_projects(std::mem::take(&mut self.projects));
        self.project_groups =
            normalize_project_groups(std::mem::take(&mut self.project_groups), &self.projects);
        normalize_editor_settings(&mut self.editor);
        normalize_code_runner(&mut self.code_runner);
        normalize_agent_settings(&mut self.agents);
        self.removed_repos = clean_paths(std::mem::take(&mut self.removed_repos));
        self.last_opened_repo = self.last_opened_repo.trim().to_string();
        self.commit_verbosity = normalize_verbosity(&self.commit_verbosity);
        self.selected_prompt = normalize_prompt(self.selected_prompt);
        self.font_zoom = clamp_zoom(self.font_zoom);
        self.base_font_size = clamp_explorer(
            self.base_font_size,
            MIN_BASE_FONT,
            MAX_BASE_FONT,
            DEFAULT_BASE_FONT,
        );
        self.projects_row_height = clamp_explorer(
            self.projects_row_height,
            MIN_PROJECTS_ROW_HEIGHT,
            MAX_PROJECTS_ROW_HEIGHT,
            DEFAULT_PROJECTS_ROW_HEIGHT,
        );
        self.projects_padding = self.projects_padding.min(MAX_PROJECTS_PADDING);
        self.projects_bottom_padding = self.projects_bottom_padding.min(MAX_PROJECTS_BOTTOM_PADDING);
        self.projects_text_size = clamp_explorer(
            self.projects_text_size,
            MIN_PROJECTS_TEXT_SIZE,
            MAX_PROJECTS_TEXT_SIZE,
            DEFAULT_PROJECTS_TEXT_SIZE,
        );
        self.explorer_row_height = clamp_explorer(
            self.explorer_row_height,
            MIN_EXPLORER_ROW_HEIGHT,
            MAX_EXPLORER_ROW_HEIGHT,
            DEFAULT_EXPLORER_ROW_HEIGHT,
        );
        self.explorer_padding = self.explorer_padding.min(MAX_EXPLORER_PADDING);
        self.explorer_text_size = clamp_explorer(
            self.explorer_text_size,
            MIN_EXPLORER_TEXT_SIZE,
            MAX_EXPLORER_TEXT_SIZE,
            DEFAULT_EXPLORER_TEXT_SIZE,
        );
        self.search_row_height = clamp_explorer(
            self.search_row_height,
            MIN_SEARCH_ROW_HEIGHT,
            MAX_SEARCH_ROW_HEIGHT,
            DEFAULT_SEARCH_ROW_HEIGHT,
        );
        self.search_spacing = self.search_spacing.min(MAX_SEARCH_SPACING);
        self.search_text_size = clamp_explorer(
            self.search_text_size,
            MIN_SEARCH_TEXT_SIZE,
            MAX_SEARCH_TEXT_SIZE,
            DEFAULT_SEARCH_TEXT_SIZE,
        );
        self.skills_row_height =
            clamp_explorer(self.skills_row_height, 24, 80, DEFAULT_SKILLS_ROW_HEIGHT);
        self.skills_header_size =
            clamp_explorer(self.skills_header_size, 8, 24, DEFAULT_SKILLS_HEADER_SIZE);
        self.skills_description_size =
            clamp_explorer(self.skills_description_size, 8, 24, DEFAULT_SKILLS_DESCRIPTION_SIZE);
        self.terminal_font_size = clamp_explorer(
            self.terminal_font_size,
            MIN_TERMINAL_FONT_SIZE,
            MAX_TERMINAL_FONT_SIZE,
            DEFAULT_TERMINAL_FONT_SIZE,
        );
        self.terminal_line_height = clamp_step(
            self.terminal_line_height,
            MIN_TERMINAL_LINE_HEIGHT,
            MAX_TERMINAL_LINE_HEIGHT,
            DEFAULT_TERMINAL_LINE_HEIGHT,
            TERMINAL_LINE_HEIGHT_STEP,
        );
        self.status_bar_text_size = clamp_explorer(
            self.status_bar_text_size,
            MIN_STATUS_BAR_TEXT_SIZE,
            MAX_STATUS_BAR_TEXT_SIZE,
            DEFAULT_STATUS_BAR_TEXT_SIZE,
        );
        self.status_bar_group_gap = self.status_bar_group_gap.min(MAX_STATUS_BAR_GAP);
        self.status_bar_task_gap = self.status_bar_task_gap.min(MAX_STATUS_BAR_GAP);
        self.status_bar_tasks_view = normalize_status_bar_tasks_view(&self.status_bar_tasks_view);
        self.chat_text_size = clamp_explorer(
            self.chat_text_size,
            MIN_CHAT_TEXT_SIZE,
            MAX_CHAT_TEXT_SIZE,
            DEFAULT_CHAT_TEXT_SIZE,
        );
        self.chat_line_height = clamp_step(
            self.chat_line_height,
            MIN_CHAT_LINE_HEIGHT,
            MAX_CHAT_LINE_HEIGHT,
            DEFAULT_CHAT_LINE_HEIGHT,
            CHAT_LINE_HEIGHT_STEP,
        );
        self.chat_message_gap = clamp_explorer(
            self.chat_message_gap,
            MIN_CHAT_MESSAGE_GAP,
            MAX_CHAT_MESSAGE_GAP,
            DEFAULT_CHAT_MESSAGE_GAP,
        );
        self.chat_width = clamp_explorer(
            self.chat_width,
            MIN_CHAT_WIDTH,
            MAX_CHAT_WIDTH,
            DEFAULT_CHAT_WIDTH,
        );
        self.theme = normalize_theme(&self.theme);
        self.color_mode = normalize_color_mode(&self.color_mode);
        self.link_target = normalize_link_target(&self.link_target);
        self.chat.send_key = pick(&self.chat.send_key, CHAT_SEND_KEYS, "enter");
        normalize_ai_chat(&mut self.ai_chat);
        if self.folder_color_background && self.folder_font_color {
            self.folder_font_color = false;
        }
        self.model = self.model.trim().to_string();
        self.thinking = normalize_thinking(&self.thinking);
        self.commit_agent = normalize_commit_agent(&self.commit_agent);
        if is_retired_agent(&self.commit_agent, &self.agents.custom_agents) {
            self.commit_agent.clear(); // Empty follows the default agent.
        }
        self.prompts = normalize_prompts(std::mem::take(&mut self.prompts));
        self.keybindings = normalize_keybindings(std::mem::take(&mut self.keybindings));
    }
}

fn read_status_bar_items<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(value.as_array().into_iter().flatten()
        .filter_map(|item| item.as_str().map(str::to_owned))
        .collect())
}

fn read_status_bar_task_gap<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_u64().unwrap_or_default().min(u64::from(MAX_STATUS_BAR_GAP)) as u32)
}

fn normalize_status_bar_tasks_view(value: &str) -> String {
    if value == "popover" { "popover" } else { "all" }.into()
}

fn read_status_bar_tasks_view<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().map(normalize_status_bar_tasks_view).unwrap_or_else(|| "all".into()))
}

fn read_project_bottom_padding<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_u64()
        .unwrap_or(u64::from(DEFAULT_PROJECTS_BOTTOM_PADDING))
        .min(u64::from(MAX_PROJECTS_BOTTOM_PADDING)) as u32)
}

const MAX_KEYBINDINGS: usize = 200;

/// Drops a shortcut that cannot be used. An empty value stays, and means the command has no shortcut.
fn normalize_keybindings(map: BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut next = BTreeMap::new();
    for (key, value) in map {
        if next.len() >= MAX_KEYBINDINGS {
            break;
        }
        let id = key.trim();
        if id.is_empty()
            || id.len() > 80
            || id.chars().any(|ch| ch.is_control() || ch.is_whitespace())
        {
            continue;
        }
        let value = value.trim();
        if value.is_empty() {
            next.insert(id.to_string(), String::new());
            continue;
        }
        if value.len() > 80 {
            continue;
        }
        if let Some(binding) = canonical_binding(value) {
            next.insert(id.to_string(), binding);
        }
    }
    next
}

fn canonical_binding(value: &str) -> Option<String> {
    let parts: Vec<&str> = value.split_whitespace().collect();
    if parts.is_empty() || parts.len() > 2 {
        return None;
    }
    let mut rendered = Vec::new();
    for (index, part) in parts.iter().enumerate() {
        rendered.push(canonical_part(part, index == 0)?);
    }
    Some(rendered.join(" "))
}

fn canonical_part(part: &str, require_modifier: bool) -> Option<String> {
    let tokens: Vec<&str> = part.split('+').filter(|token| !token.is_empty()).collect();
    if tokens.is_empty() {
        return None;
    }
    let key = canonical_key(tokens[tokens.len() - 1])?;
    if is_modifier(&key) {
        return None;
    }
    let modifiers = &tokens[..tokens.len() - 1];
    let mut ordered = Vec::new();
    for name in ["Mod", "Ctrl", "Alt", "Shift"] {
        let count = modifiers
            .iter()
            .filter(|token| token.eq_ignore_ascii_case(name))
            .count();
        if count > 1 {
            return None;
        }
        if count == 1 {
            ordered.push(name);
        }
    }
    if ordered.len() != modifiers.len() {
        return None;
    }
    if require_modifier {
        let function = key.starts_with('F')
            && key[1..]
                .parse::<u8>()
                .ok()
                .is_some_and(|number| (1..=12).contains(&number));
        let modified = ordered
            .iter()
            .any(|item| *item == "Mod" || *item == "Ctrl" || *item == "Alt");
        if !function && !modified {
            return None;
        }
    }
    let mut result = ordered.join("+");
    if !result.is_empty() {
        result.push('+');
    }
    result.push_str(&key);
    Some(result)
}

fn canonical_key(token: &str) -> Option<String> {
    const SPECIAL: &[&str] = &[
        "Tab",
        "Enter",
        "Escape",
        "Space",
        "Delete",
        "Backspace",
        "PageUp",
        "PageDown",
        "Home",
        "End",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Backquote",
        "Backslash",
        "Comma",
        "Period",
        "Slash",
        "Equal",
        "Minus",
    ];
    for name in ["Mod", "Ctrl", "Alt", "Shift"] {
        if token.eq_ignore_ascii_case(name) {
            return Some(name.to_string());
        }
    }
    for name in SPECIAL {
        if token.eq_ignore_ascii_case(name) {
            return Some((*name).to_string());
        }
    }
    if token.len() == 1 {
        let ch = token.chars().next()?;
        if ch.is_ascii_alphanumeric() {
            return Some(ch.to_ascii_uppercase().to_string());
        }
    }
    if (2..=3).contains(&token.len()) && token.as_bytes()[0].eq_ignore_ascii_case(&b'F') {
        if let Ok(number) = token[1..].parse::<u8>() {
            if (1..=12).contains(&number) {
                return Some(format!("F{number}"));
            }
        }
    }
    None
}

fn is_modifier(key: &str) -> bool {
    matches!(key, "Mod" | "Ctrl" | "Alt" | "Shift")
}

/// Trims paths, drops duplicates (case-insensitive), and fills a missing id or name.
fn normalize_projects(projects: Vec<Project>) -> Vec<Project> {
    let mut kept: Vec<Project> = Vec::new();
    for project in projects {
        if kept.len() >= MAX_PROJECTS {
            break;
        }
        let mut paths: Vec<ProjectPath> = Vec::new();
        for entry in project.paths {
            let path = normalize_folder(&entry.path);
            let machine_guid = entry.machine_guid.trim().to_string();
            if path.is_empty() || paths.iter().any(|saved| saved.machine_guid.eq_ignore_ascii_case(&machine_guid)) {
                continue;
            }
            paths.push(ProjectPath { machine_guid, path });
        }
        let legacy_path = normalize_folder(&project.path);
        if paths.is_empty() && !legacy_path.is_empty() {
            paths.push(ProjectPath { machine_guid: String::new(), path: legacy_path });
        }
        let path = paths.first().map(|entry| entry.path.clone()).unwrap_or_default();
        if path.is_empty() && project.id.trim().is_empty() { continue; }
        if kept.iter().any(|saved| (saved.id == project.id && !project.id.is_empty()) || saved.paths.iter().any(|entry| paths.iter().any(|candidate| entry.machine_guid.eq_ignore_ascii_case(&candidate.machine_guid) && same_folder(&entry.path, &candidate.path)))) {
            continue;
        }
        let id = project.id.trim();
        let id = if id.is_empty() || kept.iter().any(|saved| saved.id == id) {
            project_id(&path)
        } else {
            id.to_string()
        };
        let name = project.name.trim();
        let name = if name.is_empty() {
            folder_name(&path)
        } else {
            name.chars().take(120).collect()
        };
        kept.push(Project {
            id,
            legacy_id: project.legacy_id,
            name,
            path,
            paths,
            local_path: false,
            pinned: project.pinned,
            last_opened_at: project.last_opened_at,
        });
    }
    kept
}

fn merge_project_paths(mut projects: Vec<Project>, saved: &[Project], machine_guid: &str) -> Vec<Project> {
    for project in &mut projects {
        let previous = saved.iter().find(|entry| entry.id == project.id).or_else(|| {
            // During first use the store replaces a legacy ID with the repository UUID.
            // Keep remote paths that were refreshed since this window loaded its settings.
            uuid::Uuid::parse_str(&project.id).ok()?;
            saved.iter().find(|entry| {
                uuid::Uuid::parse_str(&entry.id).is_err() && (entry.id == project.legacy_id || entry.paths.iter().any(|old| {
                    old.machine_guid.eq_ignore_ascii_case(machine_guid) && project.paths.iter().any(|new| {
                        new.machine_guid.eq_ignore_ascii_case(machine_guid) && same_folder(&new.path, &old.path)
                    })
                }))
            })
        });
        if let Some(previous) = previous {
            if project.legacy_id.is_empty() {
                project.legacy_id.clone_from(&previous.legacy_id);
            }
            for path in &previous.paths {
                if let Some(entry) = project.paths.iter_mut().find(|entry| entry.machine_guid.eq_ignore_ascii_case(&path.machine_guid)) {
                    if !path.machine_guid.eq_ignore_ascii_case(machine_guid) {
                        *entry = path.clone();
                    }
                } else {
                    project.paths.push(path.clone());
                }
            }
        }
    }
    projects
}

#[cfg(windows)]
pub(crate) fn current_machine_guid() -> String {
    use winreg::RegKey;
    use winreg::enums::HKEY_LOCAL_MACHINE;

    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Cryptography")
        .and_then(|key| key.get_value::<String, _>("MachineGuid"))
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

#[cfg(not(windows))]
pub(crate) fn current_machine_guid() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .map(|name| format!("host:{}", name.trim().to_lowercase()))
        .unwrap_or_default()
}

/// Drops blank or duplicate groups, trims names, and keeps each project in the first group that lists it.
fn normalize_project_groups(groups: Vec<ProjectGroup>, projects: &[Project]) -> Vec<ProjectGroup> {
    let mut kept = Vec::new();
    let mut seen_groups = HashSet::new();
    let mut seen_projects = HashSet::new();
    for group in groups {
        if kept.len() >= MAX_PROJECT_GROUPS {
            break;
        }
        let id = group.id.trim();
        if id.is_empty() || !seen_groups.insert(id.to_string()) {
            continue;
        }
        let name = group.name.trim();
        let name: String = if name.is_empty() {
            "Group".to_string()
        } else {
            name.chars().take(MAX_GROUP_NAME).collect()
        };
        let mut project_ids = Vec::new();
        for project_id in group.project_ids {
            let project_id = project_id.trim();
            if project_id.is_empty()
                || !projects.iter().any(|project| project.id == project_id)
                || !seen_projects.insert(project_id.to_string())
            {
                continue;
            }
            project_ids.push(project_id.to_string());
        }
        kept.push(ProjectGroup {
            id: id.to_string(),
            name,
            project_ids,
        });
    }
    kept
}

fn project_id(path: &str) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.to_lowercase().hash(&mut hasher);
    format!("project-{:016x}", hasher.finish())
}

fn folder_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string())
}

fn pick(value: &str, allowed: &[&str], fallback: &str) -> String {
    let value = value.trim();
    if allowed.contains(&value) {
        value.to_string()
    } else {
        fallback.to_string()
    }
}

fn normalize_editor_settings(editor: &mut EditorSettings) {
    editor.completion_delay = editor.completion_delay.clamp(100, 3000);
    editor.completion_tokens = editor.completion_tokens.clamp(16, 1024);
    let defaults = EditorSettings::default();
    editor.font_family = editor.font_family.trim().chars().take(200).collect();
    editor.font_size = if editor.font_size == 0 {
        defaults.font_size
    } else {
        editor.font_size.clamp(8, 40)
    };
    if editor.line_height != 0 {
        editor.line_height = editor.line_height.clamp(10, 80);
    }
    editor.tab_size = if editor.tab_size == 0 {
        defaults.tab_size
    } else {
        editor.tab_size.clamp(1, 16)
    };
    editor.line_numbers = pick(
        &editor.line_numbers,
        LINE_NUMBER_MODES,
        &defaults.line_numbers,
    );
    editor.render_whitespace = pick(
        &editor.render_whitespace,
        WHITESPACE_MODES,
        &defaults.render_whitespace,
    );
    editor.cursor_style = pick(&editor.cursor_style, CURSOR_STYLES, &defaults.cursor_style);
    editor.auto_save = pick(&editor.auto_save, AUTO_SAVE_MODES, &defaults.auto_save);
    editor.auto_save_delay = editor.auto_save_delay.clamp(200, 60_000);
    normalize_language_servers(&mut editor.language_servers);
}

fn normalize_language_servers(servers: &mut Vec<LanguageServerConfig>) {
    let mut kept: Vec<LanguageServerConfig> = Vec::new();
    for mut server in std::mem::take(servers) {
        server.id = server.id.trim().to_string();
        server.label = server.label.trim().chars().take(80).collect();
        server.command = server
            .command
            .into_iter()
            .map(|part| part.trim().to_string())
            .filter(|part| !part.is_empty())
            .collect();
        server.languages = server
            .languages
            .into_iter()
            .map(|language| language.trim().to_string())
            .filter(|language| !language.is_empty())
            .collect();
        if server.id.is_empty()
            || server.command.is_empty()
            || kept.iter().any(|item| item.id == server.id)
        {
            continue;
        }
        if server.label.is_empty() {
            server.label = server.id.clone();
        }
        kept.push(server);
    }
    for default in default_language_servers() {
        if let Some(saved) = kept.iter_mut().find(|item| item.id == default.id) {
            // Older SQL presets omitted the required serve subcommand.
            if let Some(dialect) = default.id.strip_prefix("sqlfluff-")
                && saved.command == ["sqlfluff-lsp", "--dialect", dialect]
            {
                saved.command = default.command;
            }
        } else {
            kept.push(default);
        }
    }
    *servers = kept;
}

pub(crate) fn normalize_commit_agent(value: &str) -> String {
    let value = value.trim();
    if is_agent_name(value) {
        value.to_string()
    } else {
        String::new()
    }
}

fn is_agent_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

/// Tool names denied unless the user clicks Allow and retry.
/// An older settings file omits `alwaysAsk` and gets this list. An empty list stays empty.
/// Keep in sync with `DEFAULT_ALWAYS_ASK` in `frontend/src/lib/agent-security.ts`.
pub(crate) fn default_always_ask() -> Vec<String> {
    ["doppler", "op", "vault", "sops", "sudo"]
        .into_iter()
        .map(str::to_string)
        .collect()
}

const MAX_ALWAYS_ASK: usize = 40;

pub(crate) fn normalize_always_ask(patterns: Vec<String>) -> Vec<String> {
    let mut kept = Vec::new();
    for pattern in patterns {
        let pattern = pattern.trim().to_ascii_lowercase();
        if !is_security_token(&pattern) || kept.iter().any(|item| item == &pattern) {
            continue;
        }
        kept.push(pattern);
        if kept.len() >= MAX_ALWAYS_ASK {
            break;
        }
    }
    kept
}

fn is_security_token(value: &str) -> bool {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    value.len() <= 64
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | '+')
        })
}

pub(crate) fn normalize_permission_mode(value: &str) -> String {
    let trimmed = value.trim();
    match trimmed {
        "deny-all" => "read-project-strict".to_string(),
        "read-anywhere-edit-project" => "edit-project-ask".to_string(),
        "approve-reads" => "read-project-strict".to_string(),
        "approve-all" => "full-access".to_string(),
        _ if PERMISSION_MODES.contains(&trimmed) => trimmed.to_string(),
        _ => "read-project-strict".to_string(),
    }
}

/// Built-in agents ce-ade no longer offers. A custom agent can still use the name.
const RETIRED_AGENTS: &[&str] = &["gemini", "cursor", "openclaw"];

fn is_retired_agent(name: &str, custom: &[CustomAgent]) -> bool {
    let same = |other: &str| other.trim().eq_ignore_ascii_case(name.trim());
    RETIRED_AGENTS.iter().any(|retired| same(retired)) && !custom.iter().any(|agent| same(&agent.name))
}

/// Drops saved choices that point at a retired agent, so old files fall back to one that runs.
fn drop_retired_agents(agents: &mut AgentSettings) {
    let custom = &agents.custom_agents;
    let keep = |name: &str| !is_retired_agent(name, custom);
    if let Some(names) = agents.enabled_agents.as_mut() {
        let had_agents = !names.is_empty();
        names.retain(|name| keep(name));
        if had_agents && names.is_empty() {
            names.push(DEFAULT_AGENT.to_string());
        }
    }
    agents.agent_order.retain(|name| keep(name));
    if !keep(&agents.default_agent) {
        agents.default_agent = agents.enabled_agents.as_ref()
            .and_then(|names| names.first().cloned())
            .unwrap_or_else(|| DEFAULT_AGENT.to_string());
    }
}

fn normalize_agent_settings(agents: &mut AgentSettings) {
    drop_retired_agents(agents);
    let default_agent = agents.default_agent.trim();
    agents.default_agent = if is_agent_name(default_agent) {
        default_agent.to_string()
    } else {
        DEFAULT_AGENT.to_string()
    };
    agents.permission_mode = normalize_permission_mode(&agents.permission_mode);
    agents.approval_ask_model = agents.approval_ask_model.trim().chars().take(200).collect();
    agents.approval_ask_thinking = agents.approval_ask_thinking.trim().to_string();
    if !agents.approval_ask_thinking.is_empty() && !THINKING_MODES.contains(&agents.approval_ask_thinking.as_str()) {
        agents.approval_ask_thinking.clear();
    }
    agents.policy_json = agents.policy_json.trim().to_string();
    if agents.policy_json.len() > 64 * 1024 {
        agents.policy_json.clear();
    }
    agents.always_ask = normalize_always_ask(std::mem::take(&mut agents.always_ask));
    agents.timeout_secs = agents.timeout_secs.min(24 * 60 * 60);
    agents.codex_idle_secs = agents.codex_idle_secs.clamp(10, 600);
    agents.models = std::mem::take(&mut agents.models)
        .into_iter()
        .map(|(name, model)| (name.trim().to_string(), model.trim().to_string()))
        .filter(|(name, model)| is_agent_name(name) && !model.is_empty() && model.len() <= 200)
        .collect();
    agents.thinking = std::mem::take(&mut agents.thinking)
        .into_iter()
        .map(|(name, level)| (name.trim().to_string(), level.trim().to_string()))
        .filter(|(name, level)| is_agent_name(name) && THINKING_MODES.contains(&level.as_str()))
        .collect();
    agents.hidden_models = std::mem::take(&mut agents.hidden_models)
        .into_iter()
        .map(|(name, ids)| {
            let mut kept: Vec<String> = Vec::new();
            for id in ids {
                let id = id.trim().to_string();
                if !id.is_empty() && id.len() <= 200 && !kept.contains(&id) && kept.len() < 200 {
                    kept.push(id);
                }
            }
            (name.trim().to_string(), kept)
        })
        .filter(|(name, ids)| is_agent_name(name) && !ids.is_empty())
        .collect();
    agents.model_thinking = std::mem::take(&mut agents.model_thinking)
        .into_iter()
        .map(|(name, levels)| {
            let levels: BTreeMap<String, String> = levels
                .into_iter()
                .map(|(id, level)| (id.trim().to_string(), level.trim().to_string()))
                .filter(|(id, level)| {
                    !id.is_empty() && id.len() <= 200 && THINKING_MODES.contains(&level.as_str())
                })
                .take(200)
                .collect();
            (name.trim().to_string(), levels)
        })
        .filter(|(name, levels)| is_agent_name(name) && !levels.is_empty())
        .collect();
    if let Some(names) = agents.enabled_agents.take() {
        let mut kept_agents = Vec::new();
        for name in names {
            let name = name.trim().to_ascii_lowercase();
            if is_agent_name(&name) && !kept_agents.contains(&name) {
                kept_agents.push(name);
            }
            if kept_agents.len() >= 40 {
                break;
            }
        }
        agents.enabled_agents = Some(kept_agents);
    }
    let mut order = Vec::new();
    for name in std::mem::take(&mut agents.agent_order) {
        let name = name.trim().to_ascii_lowercase();
        if is_agent_name(&name) && !order.contains(&name) {
            order.push(name);
        }
        if order.len() >= 40 {
            break;
        }
    }
    agents.agent_order = order;
    let mut kept: Vec<CustomAgent> = Vec::new();
    for agent in std::mem::take(&mut agents.custom_agents) {
        if kept.len() >= 20 {
            break;
        }
        let name = agent.name.trim().to_string();
        let argv: Vec<String> = agent
            .argv
            .into_iter()
            .map(|part| part.trim().to_string())
            .filter(|part| !part.is_empty() && !part.contains(['\n', '\r', '\0']))
            .take(64)
            .collect();
        if !is_agent_name(&name) || argv.is_empty() || kept.iter().any(|saved| saved.name == name) {
            continue;
        }
        let label = agent.label.trim();
        kept.push(CustomAgent {
            label: if label.is_empty() {
                name.clone()
            } else {
                label.chars().take(80).collect()
            },
            name,
            argv,
        });
    }
    agents.custom_agents = kept;
    agents.mcp_servers = normalize_mcp_servers(std::mem::take(&mut agents.mcp_servers));
    normalize_agent_alerts(&mut agents.alerts);
    agents.permission_allow = normalize_permission_allow(std::mem::take(&mut agents.permission_allow));
}

const MAX_PERMISSION_ALLOW: usize = 200;

fn normalize_permission_allow(rules: Vec<PermissionRule>) -> Vec<PermissionRule> {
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
        if kept.len() >= MAX_PERMISSION_ALLOW {
            break;
        }
    }
    kept
}

/// Selected repository and global allow rules used when an agent asks for permission.
pub(crate) fn permission_memory(app: &AppHandle) -> (String, Vec<PermissionRule>) {
    match app_settings(app) {
        Ok(settings) => (settings.last_opened_repo, settings.agents.permission_allow),
        Err(_) => (String::new(), Vec::new()),
    }
}

/// Remembers one allow rule for every project without changing other agent settings.
pub(crate) fn add_permission_allow(app: &AppHandle, rule: PermissionRule) -> Result<(), String> {
    with_settings_lock(|| {
        let (path, mut file) = writable_file(app)?;
        file.agents.permission_allow.retain(|item| item.key != rule.key);
        file.agents.permission_allow.push(rule);
        file.normalize_in_place();
        write_portable_file(&path, &file)?;
        if let Some(parent) = path.parent() {
            cache_settings_file(&parent.to_string_lossy(), Some(&cached_settings_path()), &file);
        }
        Ok(())
    })
}

const AGENT_SOUNDS: &[&str] = &[
    "none", "chime", "bell", "pop", "ding", "soft", "knock", "alert",
];

fn normalize_agent_alerts(alerts: &mut AgentAlerts) {
    let defaults = AgentAlerts::default();
    alerts.done.sound = pick(&alerts.done.sound, AGENT_SOUNDS, &defaults.done.sound);
    alerts.approval.sound = pick(&alerts.approval.sound, AGENT_SOUNDS, &defaults.approval.sound);
    alerts.attention.sound = pick(
        &alerts.attention.sound,
        AGENT_SOUNDS,
        &defaults.attention.sound,
    );
    alerts.failure.sound = pick(&alerts.failure.sound, AGENT_SOUNDS, &defaults.failure.sound);
    alerts.cancelled.sound = pick(
        &alerts.cancelled.sound,
        AGENT_SOUNDS,
        &defaults.cancelled.sound,
    );
}

const MAX_MCP_SERVERS: usize = 40;

pub(crate) fn normalize_mcp_servers(servers: Vec<McpServer>) -> Vec<McpServer> {
    let mut kept = Vec::new();
    let mut names = std::collections::HashSet::new();
    let mut ids = std::collections::HashSet::new();
    for server in servers {
        if kept.len() >= MAX_MCP_SERVERS {
            break;
        }
        let name = server.name.trim().to_string();
        let name_key = name.to_ascii_lowercase();
        if !is_mcp_name(&name) || !names.insert(name_key.clone()) {
            continue;
        }
        let command = clean_token(&server.command, 1024);
        let url = clean_token(&server.url, 2000);
        let args = server
            .args
            .iter()
            .map(|arg| clean_token(arg, 1024))
            .filter(|arg| !arg.is_empty())
            .take(64)
            .collect::<Vec<_>>();
        let env = normalize_mcp_pairs(&server.env, true);
        let headers = normalize_mcp_pairs(&server.headers, false);
        let transport = match server.transport.trim().to_ascii_lowercase().as_str() {
            "http" => "http",
            "sse" => "sse",
            "stdio" => "stdio",
            _ if command.is_empty() && is_http_url(&url) => "http",
            _ => "stdio",
        };
        let active_ok = match transport {
            "http" | "sse" => is_http_url(&url),
            _ => is_mcp_command(&command),
        };
        if !active_ok {
            names.remove(&name_key);
            continue;
        }
        kept.push(McpServer {
            id: unique_mcp_id(&server.id, &name, &mut ids),
            name,
            enabled: server.enabled,
            transport: transport.to_string(),
            command: if is_mcp_command(&command) {
                command.clone()
            } else {
                String::new()
            },
            args: if is_mcp_command(&command) {
                args
            } else {
                Vec::new()
            },
            env,
            url: if is_http_url(&url) {
                url
            } else {
                String::new()
            },
            headers,
        });
    }
    kept
}

fn unique_mcp_id(
    preferred: &str,
    name: &str,
    used: &mut std::collections::HashSet<String>,
) -> String {
    let preferred = clean_token(preferred, 40);
    if is_mcp_id(&preferred) && used.insert(preferred.clone()) {
        return preferred;
    }
    let from_name: String = name
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(32)
        .collect();
    let base = if from_name.is_empty() {
        "mcp".to_string()
    } else {
        format!("mcp-{from_name}")
    };
    if used.insert(base.clone()) {
        return base;
    }
    let mut index = 2;
    loop {
        let id = format!("{base}-{index}");
        index += 1;
        if used.insert(id.clone()) {
            return id;
        }
    }
}

fn is_mcp_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn is_mcp_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && name.len() <= 64
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
}

fn is_mcp_command(command: &str) -> bool {
    !command.is_empty() && command.len() <= 1024 && !command.chars().any(char::is_control)
}

fn is_http_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && url.len() <= 2000
        && !url.chars().any(char::is_control)
}

fn clean_token(value: &str, max: usize) -> String {
    value.trim().chars().take(max).collect()
}

fn normalize_mcp_pairs(pairs: &[McpPair], env: bool) -> Vec<McpPair> {
    let mut kept = Vec::new();
    let mut names = std::collections::HashSet::new();
    for pair in pairs {
        if kept.len() >= 40 {
            break;
        }
        let name = pair.name.trim().to_string();
        let value: String = pair
            .value
            .chars()
            .filter(|ch| !ch.is_control())
            .take(8192)
            .collect();
        let name_ok = if env {
            is_env_name(&name)
        } else {
            is_header_name(&name)
        };
        if !name_ok || !names.insert(name.to_ascii_lowercase()) {
            continue;
        }
        kept.push(McpPair { name, value });
    }
    kept
}

fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && name.len() <= 128
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn normalize_theme(value: &str) -> String {
    let value = value.trim();
    if THEMES.contains(&value) {
        value.to_string()
    } else {
        DEFAULT_THEME.to_string()
    }
}

fn normalize_color_mode(value: &str) -> String {
    let value = value.trim();
    if COLOR_MODES.contains(&value) {
        value.to_string()
    } else {
        DEFAULT_COLOR_MODE.to_string()
    }
}

const DEFAULT_BROWSER_ZOOM: u32 = 80;
const DEFAULT_DEVTOOLS_ZOOM: u32 = 90;

fn normalize_browser_zoom(zoom: u32, fallback: u32) -> u32 {
    if (50..=200).contains(&zoom) && zoom % 10 == 0 {
        zoom
    } else {
        fallback
    }
}

fn read_browser_zoom<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    read_zoom(deserializer, DEFAULT_BROWSER_ZOOM)
}

fn read_devtools_zoom<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    read_zoom(deserializer, DEFAULT_DEVTOOLS_ZOOM)
}

fn read_zoom<'de, D: serde::Deserializer<'de>>(deserializer: D, fallback: u32) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_u64().and_then(|n| u32::try_from(n).ok())
        .map(|zoom| normalize_browser_zoom(zoom, fallback)).unwrap_or(fallback))
}

fn default_link_target() -> String {
    "internal".to_string()
}

/// Unknown or retired values open links in the editor. A missing key uses the same default.
fn normalize_ai_chat(settings: &mut AiChatSettings) {
    settings.provider = pick(&settings.provider, AI_CHAT_PROVIDERS, "vercel");
    // Other gateways stay in the file for later, but AI Chat uses Vercel for now.
    settings.provider = "vercel".to_string();
    settings.requesty_region = pick(&settings.requesty_region, AI_CHAT_REGIONS, "global");
    settings.cloudflare_account_id = settings.cloudflare_account_id.trim().to_string();
    let base = settings.litellm_base_url.trim().trim_end_matches('/').to_string();
    settings.litellm_base_url = if base.is_empty() {
        DEFAULT_LITELLM_BASE.to_string()
    } else {
        base
    };
    settings.models.retain(|provider, model| {
        AI_CHAT_PROVIDERS.contains(&provider.as_str()) && {
            *model = model.trim().to_string();
            !model.is_empty()
        }
    });
    settings.thinking = normalize_ai_chat_thinking(&settings.thinking);
    settings.hidden_models = std::mem::take(&mut settings.hidden_models)
        .into_iter()
        .map(|(provider, ids)| {
            let mut kept: Vec<String> = Vec::new();
            for id in ids {
                let id = id.trim().to_string();
                if !id.is_empty() && id.len() <= 300 && !kept.contains(&id) && kept.len() < 400 {
                    kept.push(id);
                }
            }
            (provider.trim().to_string(), kept)
        })
        .filter(|(provider, ids)| AI_CHAT_PROVIDERS.contains(&provider.as_str()) && !ids.is_empty())
        .collect();
    normalize_ai_chat_alert(&mut settings.alerts.done, "chime", true);
    normalize_ai_chat_alert(&mut settings.alerts.failure, "alert", true);
    normalize_ai_chat_alert(&mut settings.alerts.cancelled, "none", false);
}

fn normalize_ai_chat_thinking(value: &str) -> String {
    match value.trim() {
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" => value.trim().to_string(),
        _ => String::new(),
    }
}

fn normalize_ai_chat_alert(rule: &mut AiChatAlertRule, sound: &str, _notify: bool) {
    if !AI_CHAT_SOUNDS.contains(&rule.sound.as_str()) {
        rule.sound = sound.to_string();
    }
}

fn normalize_link_target(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    if LINK_TARGETS.contains(&value.as_str()) {
        value
    } else {
        default_link_target()
    }
}

fn normalize_verbosity(value: &str) -> String {
    if value.trim() == "descriptive" {
        "descriptive".to_string()
    } else {
        DEFAULT_VERBOSITY.to_string()
    }
}

fn normalize_thinking(value: &str) -> String {
    let value = value.trim();
    if THINKING_MODES.contains(&value) {
        value.to_string()
    } else {
        DEFAULT_THINKING.to_string()
    }
}

fn normalize_prompt(value: Option<u8>) -> Option<u8> {
    match value {
        Some(1) | Some(2) | Some(3) => value,
        _ => None,
    }
}

fn normalize_prompts(prompts: Vec<String>) -> Vec<String> {
    let mut prompts: Vec<String> = prompts
        .into_iter()
        .take(3)
        .map(|prompt| prompt.trim().to_string())
        .collect();
    prompts.resize(3, String::new());
    prompts
}

fn clamp_step(value: u32, min: u32, max: u32, fallback: u32, step: u32) -> u32 {
    if value == 0 || step == 0 {
        return fallback;
    }
    let stepped = value.saturating_add(step / 2) / step * step;
    stepped.clamp(min, max)
}

fn clamp_explorer(value: u32, min: u32, max: u32, fallback: u32) -> u32 {
    if value == 0 {
        fallback
    } else {
        value.clamp(min, max)
    }
}

fn clamp_zoom(value: u32) -> u32 {
    if value == 0 {
        return DEFAULT_ZOOM;
    }
    let stepped = value.saturating_add(ZOOM_STEP / 2) / ZOOM_STEP * ZOOM_STEP;
    stepped.clamp(MIN_ZOOM, MAX_ZOOM)
}

fn normalize_folder(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let stripped = trimmed.trim_end_matches(['/', '\\']);
    if stripped.is_empty() {
        return trimmed.to_string();
    }
    let bytes = stripped.as_bytes();
    if bytes.len() == 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return format!("{stripped}\\");
    }
    stripped.to_string()
}

fn same_folder(left: &str, right: &str) -> bool {
    normalize_folder(left).eq_ignore_ascii_case(&normalize_folder(right))
}

fn folder_plan(previous: &str, next: &str, destination_exists: bool) -> FolderPlan {
    if !same_folder(previous, next) && destination_exists {
        return FolderPlan::Adopt;
    }
    FolderPlan::Write
}

#[cfg(test)]
mod tests {
    use super::{
        DEFAULT_ZOOM, FolderPlan, PortableFile, clamp_zoom, folder_plan,
        normalize_folder, same_folder, write_portable_file,
    };

    #[test]
    fn zoom_stays_on_the_ten_percent_steps() {
        assert_eq!(clamp_zoom(0), DEFAULT_ZOOM);
        assert_eq!(clamp_zoom(50), 60);
        assert_eq!(clamp_zoom(60), 60);
        assert_eq!(clamp_zoom(80), 80);
        assert_eq!(clamp_zoom(84), 80);
        assert_eq!(clamp_zoom(85), 90);
        assert_eq!(clamp_zoom(100), 100);
        assert_eq!(clamp_zoom(160), 160);
        assert_eq!(clamp_zoom(1000), 160);
    }

    #[test]
    fn folder_paths_ignore_case_and_a_trailing_slash() {
        assert!(same_folder(r"C:\Settings", r"c:\settings\"));
        assert!(same_folder(r"\\server\share\app", r"\\server\share\app\"));
        assert!(same_folder(r"C:\", r"C:"));
        assert!(!same_folder(r"C:\Settings", r"C:\Settings2"));
        assert_eq!(normalize_folder("  "), "");
    }

    #[test]
    fn preview_reads_an_existing_settings_file() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-preview-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"projects":[{"path":"C:\\Repos\\app"}],"fontZoom":130,"theme":"nord","colorMode":"light"}"#,
        )
        .unwrap();

        let preview = super::preview_folder(&directory.to_string_lossy()).unwrap();
        assert!(preview.shared);
        assert_eq!(preview.font_zoom, 130);
        assert_eq!(preview.theme, "nord");
        assert_eq!(preview.color_mode, "light");
        assert_eq!(preview.projects.len(), 1);
        assert_eq!(preview.projects[0].name, "app");
        assert_eq!(preview.last_opened_repo, "");
        assert!(preview.keybindings.is_empty());

        let missing = directory.join("missing-folder");
        assert!(super::preview_folder(&missing.to_string_lossy()).is_err());

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn an_existing_file_in_a_new_folder_is_adopted() {
        assert_eq!(
            folder_plan(r"C:\Settings\", r"C:\Settings", true),
            FolderPlan::Write
        );
        assert_eq!(
            folder_plan(r"C:\Old", r"D:\Shared", true),
            FolderPlan::Adopt
        );
        assert_eq!(
            folder_plan(r"C:\Old", r"D:\Shared", false),
            FolderPlan::Write
        );
    }

    #[test]
    fn code_runner_defaults_fill_an_old_file_and_custom_commands_stay() {
        let loaded = serde_json::from_str::<PortableFile>(r#"{"fontZoom":100}"#)
            .unwrap()
            .normalize();
        assert_eq!(loaded.code_runner.executor_map["javascript"], "node");
        assert_eq!(loaded.code_runner.executor_map["typescript"], "tsx");
        assert_eq!(
            loaded.code_runner.executor_map_by_file_extension[".gleam"],
            "gleam run -m $fileNameWithoutExt"
        );

        let mut custom = loaded;
        custom
            .code_runner
            .executor_map
            .insert("javascript".into(), "deno".into());
        custom.code_runner.executor_map.remove("typescript");
        custom
            .code_runner
            .executor_map
            .insert("Bad Key".into(), "nope".into());
        custom
            .code_runner
            .executor_map
            .insert("zig".into(), "   ".into());
        let normalized = custom.normalize();
        assert_eq!(normalized.code_runner.executor_map["javascript"], "deno");
        assert!(
            !normalized
                .code_runner
                .executor_map
                .contains_key("typescript")
        );
        assert!(
            !normalized
                .code_runner
                .executor_map
                .keys()
                .any(|key| key == "Bad Key")
        );
        assert_eq!(
            normalized
                .code_runner
                .executor_map
                .get("zig")
                .map(String::as_str),
            Some("")
        );
        assert_eq!(
            normalized.code_runner.executor_map_by_file_extension[".kt"],
            "cd $dir && kotlinc $fileName -include-runtime -d $fileNameWithoutExt.jar && java -jar $fileNameWithoutExt.jar"
        );
    }

    #[test]
    fn project_groups_default_on_an_old_file_and_drop_unknown_projects() {
        let loaded = serde_json::from_str::<PortableFile>(r#"{"fontZoom":100}"#)
            .unwrap()
            .normalize();
        assert!(loaded.project_groups.is_empty());

        let mut file = PortableFile::default();
        file.projects = vec![super::Project {
            id: "project-a".into(),
            name: "app".into(),
            path: r"C:\Repos\app".into(),
            pinned: false,
            last_opened_at: 1,
            ..Default::default()
        }];
        file.project_groups = vec![
            super::ProjectGroup {
                id: "group-work".into(),
                name: "  Work  ".into(),
                project_ids: vec!["project-a".into(), "missing".into(), "project-a".into()],
            },
            super::ProjectGroup {
                id: "group-work".into(),
                name: "Duplicate".into(),
                project_ids: vec!["project-a".into()],
            },
            super::ProjectGroup {
                id: "  ".into(),
                name: "Blank".into(),
                project_ids: vec![],
            },
        ];
        let normalized = file.normalize();
        assert_eq!(normalized.project_groups.len(), 1);
        assert_eq!(normalized.project_groups[0].id, "group-work");
        assert_eq!(normalized.project_groups[0].name, "Work");
        assert_eq!(
            normalized.project_groups[0].project_ids,
            vec!["project-a".to_string()]
        );
    }

    #[test]
    fn a_bad_project_group_value_does_not_reject_the_file() {
        let mut value = serde_json::json!({
            "fontZoom": 100,
            "projectGroups": "nope"
        });
        super::prepare_workbench_json(&mut value);
        let loaded = serde_json::from_value::<PortableFile>(value)
            .unwrap()
            .normalize();
        assert!(loaded.project_groups.is_empty());

        let mut items = serde_json::json!({
            "projectGroups": [
                {"id": "group-work", "name": "Work", "projectIds": []},
                "bad",
                {"name": 4}
            ]
        });
        super::prepare_workbench_json(&mut items);
        let loaded = serde_json::from_value::<PortableFile>(items)
            .unwrap()
            .normalize();
        assert_eq!(loaded.project_groups.len(), 1);
        assert_eq!(loaded.project_groups[0].name, "Work");
    }

    #[test]
    fn legacy_groups_migrate_once_and_explicit_deletion_wins() {
        let dir = temp_folder("group-migration");
        let path = dir.join("ce-ade.json");
        let legacy = || Some(serde_json::json!([{"id":"g","name":"Work","projectIds":["p"]}]));
        std::fs::write(&path, r#"{"projects":[{"id":"p","name":"P","paths":[{"machineGuid":"a","path":"/a"},{"machineGuid":"b","path":"/b"}]}]}"#).unwrap();
        let mut file = super::read_with_legacy_groups(&path, legacy).unwrap().normalize();
        assert_eq!(file.project_groups[0].project_ids, ["p"]);
        assert_eq!(file.projects[0].paths.len(), 2);
        super::write_portable_file(&path, &file).unwrap();
        assert_eq!(super::read_portable_file(&path).unwrap().project_groups, file.project_groups);
        file.project_groups.clear();
        super::write_portable_file(&path, &file).unwrap();
        assert!(super::read_with_legacy_groups(&path, legacy).unwrap().project_groups.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn agent_patch_preserves_remote_preferences_and_unavailable_providers() {
        let base = super::AgentSettings::default();
        let mut remote = base.clone();
        remote.models.insert("offline".into(), "remote".into());
        remote.timeout_secs = 72;
        let mut edit = base.clone();
        edit.models.insert("codex".into(), "local".into());
        edit.default_agent = "offline".into();
        edit.agent_order = vec!["offline".into(), "codex".into()];
        edit.enabled_agents = Some(edit.agent_order.clone());
        edit.hidden_models.insert("offline".into(), vec!["hidden".into()]);
        edit.thinking.insert("offline".into(), "high".into());
        edit.model_thinking.insert("offline".into(), [("remote".into(), "high".into())].into());
        let mut file = PortableFile::default();
        file.agents = super::merge_agent_edit(&remote, &base, &edit).unwrap();
        let saved: PortableFile = serde_json::from_value(serde_json::json!(file)).unwrap();
        edit.models = file.agents.models.clone();
        edit.timeout_secs = 72;
        assert_eq!(edit.models["offline"], "remote");
        assert_eq!(edit.models["codex"], "local");
        assert_eq!(saved.normalize().agents, edit);
    }

    #[test]
    fn project_groups_survive_a_settings_patch() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-groups-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");
        let mut file = super::PortableFile::default();
        file.projects = vec![super::Project {
            id: "project-a".into(),
            name: "app".into(),
            path: r"C:\Repos\app".into(),
            pinned: false,
            last_opened_at: 1,
            ..Default::default()
        }];
        super::write_portable_file(&path, &file).unwrap();

        let patch: super::AppSettingsPatch = serde_json::from_str(
            r#"{"projectGroups":[{"id":"group-work","name":"Work","projectIds":["project-a"]}]}"#,
        )
        .unwrap();
        let mut loaded = super::read_portable_file(&path).unwrap().normalize();
        if let Some(groups) = patch.project_groups {
            loaded.project_groups = groups;
        }
        loaded.normalize_in_place();
        super::write_portable_file(&path, &loaded).unwrap();

        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.project_groups.len(), 1);
        assert_eq!(again.project_groups[0].id, "group-work");
        assert_eq!(again.project_groups[0].name, "Work");
        assert_eq!(again.project_groups[0].project_ids, vec!["project-a".to_string()]);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn keep_awake_defaults_and_preserves_valid_timers() {
        let old: PortableFile = serde_json::from_str("{}").unwrap();
        assert_eq!(old.keep_awake, Default::default());
        let file: PortableFile = serde_json::from_str(
            r#"{"keepAwake":{"enabled":true,"quietMinutes":0,"delayMinutes":0}}"#,
        ).unwrap();
        let saved = serde_json::to_value(&file).unwrap();
        assert_eq!(saved["keepAwake"], serde_json::json!({
            "enabled": true, "quietMinutes": 15, "delayMinutes": 0
        }));
        let loaded: PortableFile = serde_json::from_value(saved).unwrap();
        assert_eq!(loaded.keep_awake, file.keep_awake);
    }

    #[test]
    fn malformed_status_bar_preferences_keep_other_settings() {
        let loaded: PortableFile = serde_json::from_str(
            r#"{"fontZoom":130,"statusBarItemOrder":["branch",42,"tasks"]}"#,
        ).unwrap();
        assert_eq!(loaded.font_zoom, 130);
        assert_eq!(loaded.status_bar_item_order, ["branch", "tasks"]);
        for (raw, expected) in [
            (r#"{"fontZoom":130,"hiddenStatusBarItems":false}"#, vec![]),
            (r#"{"fontZoom":130,"hiddenStatusBarItems":["zoom",42]}"#, vec!["zoom"]),
        ] {
            let loaded: PortableFile = serde_json::from_str(raw).unwrap();
            assert_eq!(loaded.font_zoom, 130);
            assert_eq!(loaded.hidden_status_bar_items, expected);
        }
    }

    #[test]
    fn partial_settings_round_trip_through_the_file() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-settings-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"projects":[{"path":"\\\\server\\share\\repos\\"}],"fontZoom":130,"folderIgnore":"node_modules","defaultEditor":"cursor","menuEditors":["code"],"openInCommands":[{"id":"custom-11111111-1111-1111-1111-111111111111","label":"WezTerm","command":"wezterm"}]}"#,
        )
        .unwrap();

        let loaded: PortableFile = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.projects[0].path, r"\\server\share\repos");
        assert_eq!(loaded.font_zoom, 130);
        assert_eq!(loaded.base_font_size, 12);
        assert_eq!(loaded.commit_verbosity, "quick");
        assert_eq!(loaded.prompts.len(), 3);
        assert_eq!(loaded.theme, "zinc");
        assert_eq!(loaded.color_mode, "dark");
        assert_eq!(loaded.toolbar_labels, false);
        assert_eq!(loaded.folder_color_background, false);
        assert_eq!(loaded.folder_color_background_unique, false);
        assert_eq!(loaded.folder_font_color, false);
        assert_eq!(loaded.folder_font_color_unique, false);
        assert_eq!(loaded.folder_indicator, false);
        assert_eq!(loaded.projects_row_height, 22);
        assert_eq!(loaded.projects_padding, 8);
        assert_eq!(loaded.projects_text_size, 13);
        assert_eq!(loaded.explorer_row_height, 22);
        assert_eq!(loaded.explorer_padding, 8);
        assert_eq!(loaded.explorer_text_size, 13);
        assert_eq!(loaded.search_row_height, 22);
        assert_eq!(loaded.search_spacing, 4);
        assert_eq!(loaded.search_text_size, 12);
        assert_eq!(loaded.skills_row_height, 44);
        assert_eq!(loaded.skills_header_size, 13);
        assert_eq!(loaded.skills_description_size, 11);
        assert_eq!(loaded.terminal_font_size, 13);
        assert_eq!(loaded.terminal_line_height, 100);
        assert_eq!(loaded.status_bar_text_size, 11);
        assert_eq!(loaded.status_bar_group_gap, 0);
        assert_eq!(loaded.status_bar_task_gap, 0);
        assert_eq!(loaded.status_bar_tasks_view, "all");
        assert!(loaded.hidden_status_bar_items.is_empty());
        assert!(loaded.status_bar_item_order.is_empty());
        assert_eq!(loaded.chat_text_size, 12);
        assert_eq!(loaded.chat_line_height, 160);
        assert_eq!(loaded.chat_message_gap, 12);
        assert_eq!(loaded.chat_width, 768);
        assert_eq!(loaded.last_opened_repo, "");
        assert_eq!(loaded.editor, super::EditorSettings::default());
        assert_eq!(loaded.agents, super::AgentSettings::default());

        let mut next = loaded;
        next.model = "gpt-test".into();
        next.theme = "nord".into();
        next.color_mode = "light".into();
        next.toolbar_labels = true;
        next.folder_color_background = true;
        next.folder_color_background_unique = true;
        next.folder_font_color = true;
        next.folder_font_color_unique = true;
        next.folder_indicator = true;
        next.projects_row_height = 99;
        next.projects_padding = 4;
        next.projects_bottom_padding = 4;
        next.projects_text_size = 0;
        next.explorer_row_height = 99;
        next.explorer_padding = 4;
        next.explorer_text_size = 0;
        next.search_row_height = 99;
        next.search_spacing = 99;
        next.search_text_size = 0;
        next.skills_row_height = 54;
        next.skills_header_size = 99;
        next.skills_description_size = 0;
        next.base_font_size = 99;
        next.terminal_font_size = 99;
        next.terminal_line_height = 0;
        next.status_bar_text_size = 99;
        next.status_bar_group_gap = 99;
        next.status_bar_task_gap = 8;
        next.status_bar_tasks_view = "popover".into();
        next.hidden_status_bar_items = vec!["zoom".into(), "cursor".into()];
        next.status_bar_item_order = vec!["cursor".into(), "zoom".into()];
        next.chat_text_size = 99;
        next.chat_line_height = 50;
        next.chat_message_gap = 99;
        next.chat_width = 2000;
        next.last_opened_repo = r"\\server\share\repos\app".into();
        write_portable_file(&path, &next).unwrap();
        let saved: PortableFile = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(saved.model, "gpt-test");
        assert_eq!(saved.projects[0].path, r"\\server\share\repos");
        assert_eq!(saved.theme, "nord");
        assert_eq!(saved.color_mode, "light");
        assert_eq!(saved.toolbar_labels, true);
        assert_eq!(saved.folder_color_background, true);
        assert_eq!(saved.folder_color_background_unique, true);
        assert_eq!(saved.folder_font_color, false);
        assert_eq!(saved.folder_font_color_unique, true);
        assert_eq!(saved.folder_indicator, true);
        assert_eq!(saved.projects_row_height, 40);
        assert_eq!(saved.projects_padding, 4);
        assert_eq!(saved.projects_bottom_padding, 4);
        assert_eq!(saved.projects_text_size, 13);
        assert_eq!(saved.explorer_row_height, 40);
        assert_eq!(saved.explorer_padding, 4);
        assert_eq!(saved.explorer_text_size, 13);
        assert_eq!(saved.search_row_height, 40);
        assert_eq!(saved.search_spacing, 16);
        assert_eq!(saved.search_text_size, 12);
        assert_eq!(saved.skills_row_height, 54);
        assert_eq!(saved.skills_header_size, 24);
        assert_eq!(saved.skills_description_size, 11);
        assert_eq!(saved.base_font_size, 32);
        assert_eq!(saved.terminal_font_size, 24);
        assert_eq!(saved.terminal_line_height, 100);
        assert_eq!(saved.status_bar_text_size, 18);
        assert_eq!(saved.status_bar_group_gap, 24);
        assert_eq!(saved.status_bar_task_gap, 8);
        assert_eq!(saved.status_bar_tasks_view, "popover");
        assert_eq!(saved.hidden_status_bar_items, ["zoom", "cursor"]);
        assert_eq!(saved.status_bar_item_order, ["cursor", "zoom"]);
        assert_eq!(saved.chat_text_size, 20);
        assert_eq!(saved.chat_line_height, 120);
        assert_eq!(saved.chat_message_gap, 32);
        assert_eq!(saved.chat_width, 1200);
        assert_eq!(saved.last_opened_repo, r"\\server\share\repos\app");
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains("folderIgnore"));
        assert!(!written.contains("defaultEditor"));
        assert!(!written.contains("menuEditors"));
        assert!(!written.contains("openInCommands"));

        let mut invalid = saved;
        invalid.theme = "nope".into();
        invalid.color_mode = "sepia".into();
        invalid.status_bar_tasks_view = "compact".into();
        let normalized = invalid.normalize();
        assert_eq!(normalized.theme, "zinc");
        assert_eq!(normalized.color_mode, "dark");
        assert_eq!(normalized.status_bar_tasks_view, "all");

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn retired_security_keys_do_not_reject_the_file() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-security-settings-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"fontZoom":140,"securityScriptDir":null,"securitySeverity":1,"securityMatchOnly":"yes","securityDisabled":"npm","securityCommands":{}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.font_zoom, 140);
        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.font_zoom, 140);
        let saved = std::fs::read_to_string(&path).unwrap();
        assert!(!saved.contains("security"));

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn retired_open_in_keys_do_not_reject_the_file() {
        let directory = temp_folder("open-in");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"fontZoom":140,"defaultEditor":2,"menuEditors":[1],"openInCommands":{}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.font_zoom, 140);
        write_portable_file(&path, &loaded).unwrap();
        let saved = std::fs::read_to_string(&path).unwrap();
        assert!(!saved.contains("defaultEditor"));
        assert!(!saved.contains("menuEditors"));
        assert!(!saved.contains("openInCommands"));
        let _ = std::fs::remove_dir_all(&directory);
    }

    fn temp_folder(name: &str) -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn project_and_explorer_metrics_stay_independent() {
        let directory = temp_folder("shared-tree");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"projectsRowHeight":22,"projectsPadding":8,"projectsTextSize":12,"explorerRowHeight":28,"explorerPadding":4,"explorerTextSize":13}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.projects_row_height, 22);
        assert_eq!(loaded.explorer_row_height, 28);
        assert_eq!(loaded.projects_padding, 8);
        assert_eq!(loaded.projects_bottom_padding, 20);
        assert_eq!(loaded.explorer_padding, 4);
        assert_eq!(loaded.projects_text_size, 12);
        assert_eq!(loaded.explorer_text_size, 13);

        std::fs::write(
            &path,
            br#"{"projectsRowHeight":30,"projectsBottomPadding":60,"projectsPadding":10,"projectsTextSize":15,"explorerRowHeight":22,"explorerPadding":8,"explorerTextSize":13}"#,
        )
        .unwrap();
        let customized = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(customized.projects_row_height, 30);
        assert_eq!(customized.explorer_row_height, 22);
        assert_eq!(customized.projects_padding, 10);
        assert_eq!(customized.explorer_padding, 8);
        assert_eq!(customized.projects_text_size, 15);
        assert_eq!(customized.explorer_text_size, 13);

        write_portable_file(&path, &customized).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.projects_row_height, customized.projects_row_height);
        assert_eq!(again.explorer_row_height, customized.explorer_row_height);
        assert_eq!(again.projects_padding, customized.projects_padding);
        assert_eq!(again.projects_bottom_padding, 50);
        assert_eq!(again.explorer_padding, customized.explorer_padding);
        assert_eq!(again.projects_text_size, customized.projects_text_size);
        assert_eq!(again.explorer_text_size, customized.explorer_text_size);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn project_bottom_padding_preserves_none_and_defaults_invalid_values_to_medium() {
        let none: super::PortableFile = serde_json::from_str(r#"{"projectsBottomPadding":0}"#).unwrap();
        let invalid: super::PortableFile = serde_json::from_str(r#"{"projectsBottomPadding":null}"#).unwrap();
        assert_eq!(none.normalize().projects_bottom_padding, 0);
        assert_eq!(invalid.normalize().projects_bottom_padding, 20);
    }

    #[test]
    fn an_empty_file_loads_every_default_and_unknown_keys_are_ignored() {
        let directory = temp_folder("empty");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"someFutureKey":{"x":1},"rootPaths":["C:\\old"]}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded, PortableFile::default());

        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again, loaded);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_folder_with_only_a_ce_git_file_is_not_read() {
        let directory = temp_folder("no-ce-ade");
        std::fs::write(directory.join("ce-git.json"), br#"{"theme":"nord"}"#).unwrap();
        let loaded = super::load_folder(&directory.to_string_lossy()).unwrap();
        assert!(loaded.warning.is_some());
        assert_eq!(loaded.file.theme, "zinc");
        assert!(!directory.join("ce-ade.json").exists());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn projects_are_deduplicated_and_named() {
        let projects = super::normalize_projects(vec![
            super::Project {
                path: r"C:\Work\api\".into(),
                ..Default::default()
            },
            super::Project {
                path: r"c:\work\API".into(),
                name: "dupe".into(),
                ..Default::default()
            },
            super::Project {
                path: "   ".into(),
                ..Default::default()
            },
            super::Project {
                id: "keep".into(),
                name: " Web ".into(),
                path: r"D:\web".into(),
                pinned: true,
                last_opened_at: 5,
                ..Default::default()
            },
        ]);
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].path, r"C:\Work\api");
        assert_eq!(projects[0].name, "api");
        assert!(projects[0].id.starts_with("project-"));
        assert_eq!(projects[1].id, "keep");
        assert_eq!(projects[1].name, "Web");
        assert!(projects[1].pinned);
    }

    #[test]
    fn legacy_project_path_is_kept_in_paths() {
        let projects = super::normalize_projects(vec![super::Project {
            id: "project-a".into(),
            path: r"C:\Repos\app".into(),
            ..Default::default()
        }]);
        assert_eq!(projects[0].paths, vec![super::ProjectPath {
            machine_guid: String::new(),
            path: r"C:\Repos\app".into(),
        }]);
    }

    #[test]
    fn updating_one_machine_keeps_other_machine_paths() {
        let saved = vec![super::Project {
            id: "project-a".into(),
            paths: vec![super::ProjectPath { machine_guid: "other".into(), path: r"D:\app-new".into() }],
            ..Default::default()
        }];
        let incoming = vec![super::Project {
            id: "project-a".into(),
            paths: vec![
                super::ProjectPath { machine_guid: "this".into(), path: r"C:\app".into() },
                super::ProjectPath { machine_guid: "other".into(), path: r"D:\app-old".into() },
            ],
            ..Default::default()
        }];
        let merged = super::merge_project_paths(incoming, &saved, "this");
        assert_eq!(merged[0].paths.len(), 2);
        assert_eq!(merged[0].paths[0].machine_guid, "this");
        assert_eq!(merged[0].paths[1].path, r"D:\app-new");
    }

    #[test]
    fn settings_file_writes_only_the_path_array() {
        let directory = temp_folder("project-paths");
        let path = directory.join("ce-ade.json");
        let mut file = PortableFile::default();
        file.projects = vec![super::Project {
            id: "project-a".into(),
            path: r"C:\app".into(),
            paths: vec![super::ProjectPath { machine_guid: "this".into(), path: r"C:\app".into() }],
            ..Default::default()
        }];
        write_portable_file(&path, &file).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(saved["projects"][0].get("path").is_none());
        assert!(saved["projects"][0].get("localPath").is_none());
        assert_eq!(saved["projects"][0]["paths"][0]["machineGuid"], "this");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn bad_editor_and_agent_values_fall_back() {
        let directory = temp_folder("workbench");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"theme":"nord","editor":"big","agents":{"defaultAgent":"bad name","permissionMode":"yolo","timeoutSecs":999999,"customAgents":[{"name":"mine","argv":["node","srv.js"]},{"name":"","argv":["x"]},{"name":"empty","argv":[]}]},"projects":[{"path":"C:\\a"},{"path":7}]}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.theme, "nord");
        assert_eq!(loaded.editor, super::EditorSettings::default());
        assert_eq!(loaded.agents.default_agent, "codex");
        assert_eq!(loaded.agents.permission_mode, "read-project-strict");
        assert_eq!(loaded.agents.always_ask, super::default_always_ask());
        assert_eq!(loaded.agents.timeout_secs, 24 * 60 * 60);
        assert_eq!(loaded.agents.codex_idle_secs, 30);
        assert!(!loaded.agents.cache_chat_pages);
        assert_eq!(loaded.agents.custom_agents.len(), 1);
        assert_eq!(loaded.agents.custom_agents[0].label, "mine");
        assert!(loaded.agents.mcp_servers.is_empty());
        assert_eq!(loaded.projects.len(), 1);

        let mut editor = super::EditorSettings {
            font_size: 200,
            tab_size: 0,
            auto_save: "sometimes".into(),
            line_numbers: "relative".into(),
            ..Default::default()
        };
        super::normalize_editor_settings(&mut editor);
        assert_eq!(editor.font_size, 40);
        assert_eq!(editor.tab_size, 2);
        assert_eq!(editor.auto_save, "off");
        assert_eq!(editor.line_numbers, "relative");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn sql_presets_upgrade_only_old_launch_commands() {
        let mut servers = super::default_language_servers();
        let postgres = servers.iter_mut().find(|s| s.id == "sqlfluff-postgres").unwrap();
        assert_eq!(postgres.command[1], "serve");
        postgres.command.remove(1);
        postgres.enabled = true;
        let mysql = servers.iter_mut().find(|s| s.id == "sqlfluff-mysql").unwrap();
        mysql.command[0] = "custom".into();
        let expected = servers.clone();
        super::normalize_language_servers(&mut servers);
        super::normalize_language_servers(&mut servers);
        let postgres = servers.iter_mut().find(|s| s.id == "sqlfluff-postgres").unwrap();
        assert_eq!(postgres.command.remove(1), "serve");
        assert_eq!(servers, expected);
    }

    #[test]
    fn language_servers_keep_user_entries_and_add_missing_defaults() {
        let directory = temp_folder("lsp");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"editor":{"fontSize":13,"tabSize":4}}"#).unwrap();
        let old = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(old.editor.font_size, 13);
        assert_eq!(old.editor.tab_size, 4);
        assert!(old.editor.language_servers_enabled);
        assert_eq!(
            old.editor.language_servers,
            super::default_language_servers()
        );

        std::fs::write(
            &path,
            br#"{"editor":{"languageServersEnabled":false,"languageServers":[
                {"id":"python","label":"basedpyright","languages":["python"],"command":["basedpyright-langserver"," --stdio "],"enabled":false},
                {"id":"lua","label":"Lua","languages":["lua"],"command":["lua-language-server"]},
                {"id":"","command":["x"]},
                {"id":"empty","command":[]},
                7,
                {"id":"lua","command":["other"]}
            ]}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        let servers = &loaded.editor.language_servers;
        assert!(!loaded.editor.language_servers_enabled);
        assert_eq!(servers[0].id, "python");
        assert_eq!(
            servers[0].command,
            vec!["basedpyright-langserver", "--stdio"]
        );
        assert!(!servers[0].enabled);
        assert_eq!(servers[1].id, "lua");
        assert!(servers[1].enabled);
        assert_eq!(servers[1].command, vec!["lua-language-server"]);
        assert_eq!(
            servers.len(),
            2 + super::default_language_servers().len() - 1
        );
        assert!(servers.iter().any(|server| server.id == "typescript"));

        let mut again = loaded.editor.clone();
        super::normalize_editor_settings(&mut again);
        assert_eq!(again, loaded.editor);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn mcp_servers_keep_valid_entries_and_drop_the_rest() {
        let directory = temp_folder("mcp");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"agents":{"mcpServers":[
                {"id":"local","name":"local","command":"node","args":["a.js"],"env":[{"name":"TOKEN","value":"secret"}]},
                {"name":"remote","transport":"http","url":"https://example.com/mcp","headers":[{"name":"Authorization","value":"Bearer x"}],"enabled":false},
                {"name":"bad","transport":"http","url":"ftp://nope"},
                {"name":"","command":"x"},
                {"name":"local","command":"other"}
            ]}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.mcp_servers.len(), 2);
        assert_eq!(loaded.agents.mcp_servers[0].id, "local");
        assert!(loaded.agents.mcp_servers[0].enabled);
        assert_eq!(loaded.agents.mcp_servers[0].transport, "stdio");
        assert_eq!(loaded.agents.mcp_servers[0].command, "node");
        assert_eq!(loaded.agents.mcp_servers[0].args, vec!["a.js"]);
        assert_eq!(loaded.agents.mcp_servers[0].env[0].name, "TOKEN");
        assert_eq!(loaded.agents.mcp_servers[0].env[0].value, "secret");
        assert!(!loaded.agents.mcp_servers[1].enabled);
        assert_eq!(loaded.agents.mcp_servers[1].transport, "http");
        assert_eq!(loaded.agents.mcp_servers[1].url, "https://example.com/mcp");
        assert_eq!(loaded.agents.mcp_servers[1].headers[0].value, "Bearer x");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn retired_agents_fall_back_unless_a_custom_agent_uses_the_name() {
        let load = |json: &str| serde_json::from_str::<PortableFile>(json).unwrap().normalize();
        let old = load(r#"{"commitAgent":"gemini","agents":{"defaultAgent":"cursor","enabledAgents":["openclaw","claude","gemini"],"agentOrder":["gemini","claude","codex"],"models":{"claude":"opus"}}}"#);
        assert_eq!(old.commit_agent, "");
        assert_eq!(old.agents.default_agent, "claude");
        assert_eq!(old.agents.enabled_agents, Some(vec!["claude".to_string()]));
        assert_eq!(old.agents.agent_order, ["claude", "codex"]);
        assert_eq!(old.agents.models["claude"], "opus");
        let only = load(r#"{"agents":{"defaultAgent":"gemini","enabledAgents":["gemini"]}}"#);
        assert_eq!(only.agents.default_agent, "codex");
        assert_eq!(only.agents.enabled_agents, Some(vec!["codex".to_string()]));
        let none = load(r#"{"agents":{"enabledAgents":[]}}"#);
        assert_eq!(none.agents.enabled_agents, Some(vec![]));
        let custom = load(r#"{"commitAgent":"gemini","agents":{"defaultAgent":"gemini","enabledAgents":["gemini"],"customAgents":[{"name":"gemini","label":"","argv":["gemini","--acp"]}]}}"#);
        assert_eq!(custom.commit_agent, "gemini");
        assert_eq!(custom.agents.default_agent, "gemini");
        assert_eq!(custom.agents.enabled_agents, Some(vec!["gemini".to_string()]));
    }

    #[test]
    fn agent_enabled_treats_a_missing_list_as_every_agent() {
        let mut agents = super::AgentSettings::default();
        assert!(super::agent_enabled(&agents, "gemini"));
        agents.enabled_agents = Some(vec!["codex".into(), "claude".into()]);
        assert!(super::agent_enabled(&agents, "Codex"));
        assert!(!super::agent_enabled(&agents, "gemini"));
        assert!(!super::agent_enabled(&agents, "openclaw"));
        assert!(!super::agent_enabled(&agents, "  "));
    }

    #[test]
    fn missing_agent_alerts_use_defaults_and_unknown_sounds_fall_back() {
        let directory = temp_folder("alerts");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"agents":{"defaultAgent":"codex"}}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.alerts, super::AgentAlerts::default());
        assert_eq!(loaded.agents.alerts.done.sound, "chime");
        assert!(loaded.agents.alerts.done.notify);
        assert!(loaded.agents.alerts.when_background);
        assert!(!loaded.agents.alerts.cancelled.notify);

        std::fs::write(
            &path,
            br#"{"agents":{"alerts":{"whenBackground":false,"done":{"sound":"nope","notify":false},"failure":{"sound":"pop","notify":true}}}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert!(!loaded.agents.alerts.when_background);
        assert_eq!(loaded.agents.alerts.done.sound, "chime");
        assert!(!loaded.agents.alerts.done.notify);
        assert_eq!(loaded.agents.alerts.attention.sound, "bell");
        assert!(loaded.agents.alerts.attention.notify);
        assert_eq!(loaded.agents.alerts.failure.sound, "pop");
        assert!(loaded.agents.alerts.failure.notify);
        assert_eq!(loaded.agents.alerts.cancelled.sound, "none");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn missing_always_ask_uses_the_defaults_and_an_empty_list_stays_empty() {
        let directory = temp_folder("always-ask");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"agents":{"permissionMode":"approve-all"}}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.permission_mode, "full-access");
        assert!(loaded.agents.computer_use);
        assert_eq!(loaded.agents.always_ask, super::default_always_ask());

        std::fs::write(
            &path,
            br#"{"agents":{"permissionMode":"deny-all","alwaysAsk":"doppler"}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.permission_mode, "read-project-strict");
        assert_eq!(loaded.agents.always_ask, super::default_always_ask());

        std::fs::write(&path, br#"{"agents":{"alwaysAsk":[]}}"#).unwrap();
        let cleared = super::read_portable_file(&path).unwrap().normalize();
        assert!(cleared.agents.always_ask.is_empty());

        std::fs::write(
            &path,
            br#"{"agents":{"alwaysAsk":[" Doppler ","op","op","../x","sudo","not a token","",1,"aws"]}}"#,
        )
        .unwrap();
        let cleaned = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(
            cleaned.agents.always_ask,
            vec![
                "doppler".to_string(),
                "op".to_string(),
                "sudo".to_string(),
                "aws".to_string()
            ]
        );
        super::write_portable_file(&path, &cleaned).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents.always_ask, cleaned.agents.always_ask);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn agent_settings_ignore_retired_runtime_and_preserve_preferences() {
        for selection in [serde_json::Value::Null, serde_json::json!("retired"), serde_json::json!("acpx")] {
            let value = serde_json::json!({
                "agents": {
                    "runtime": selection,
                    "defaultAgent": "claude",
                    "models": {"claude": "custom-model"},
                    "permissionMode": "edit-project-ask"
                }
            });
            let loaded = serde_json::from_value::<super::PortableFile>(value).unwrap().normalize();
            let saved = serde_json::to_value(&loaded).unwrap();
            assert!(saved["agents"].get("runtime").is_none());
            assert_eq!(saved["agents"]["defaultAgent"], "claude");
            assert_eq!(saved["agents"]["models"]["claude"], "custom-model");
            assert_eq!(saved["agents"]["permissionMode"], "edit-project-ask");
        }
    }

    #[test]
    fn missing_enabled_agents_keeps_every_agent_and_a_saved_list_round_trips() {
        let directory = temp_folder("enabled-agents");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"agents":{"defaultAgent":"claude"}}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.default_agent, "claude");
        assert_eq!(loaded.agents.enabled_agents, None);

        std::fs::write(
            &path,
            br#"{"agents":{"enabledAgents":["Codex","claude","nope!","claude","","pi"]}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(
            loaded.agents.enabled_agents.as_deref(),
            Some(vec![
                "codex".to_string(),
                "claude".to_string(),
                "pi".to_string()
            ])
            .as_deref()
        );
        super::write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents.enabled_agents, loaded.agents.enabled_agents);
        assert!(again.agents.agent_order.is_empty());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn missing_agent_order_stays_empty_and_a_saved_order_round_trips() {
        let directory = temp_folder("agent-order");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"agents":{"defaultAgent":"claude"}}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert!(loaded.agents.agent_order.is_empty());

        std::fs::write(
            &path,
            br#"{"agents":{"agentOrder":["Pi","claude","nope!","claude","","codex"]}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(
            loaded.agents.agent_order,
            vec!["pi".to_string(), "claude".to_string(), "codex".to_string()]
        );
        super::write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents.agent_order, loaded.agents.agent_order);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn fast_mode_defaults_and_round_trip() {
        let mut file: super::PortableFile = serde_json::from_str("{}").unwrap();
        assert!(!file.ai_chat.fast && file.agents.model_fast.is_empty());
        file.ai_chat.fast = true;
        file.agents.model_fast.insert("codex".into(), [("a".into(), true), ("b".into(), false)].into());
        let mut saved = serde_json::to_value(&file).unwrap();
        saved["agents"]["modelFast"]["codex"]["bad"] = serde_json::json!("yes");
        let loaded: super::PortableFile = serde_json::from_value(saved).unwrap();
        assert!(loaded.ai_chat.fast);
        assert_eq!(file.agents.model_fast, loaded.agents.model_fast);
    }

    #[test]
    fn model_ignore_is_optional_and_independent_for_agents_and_gateway() {
        let mut file: super::PortableFile = serde_json::from_str(
            r#"{"agents":{"modelIgnore":42,"defaultAgent":"pi"},"aiChat":{}}"#,
        ).unwrap();
        assert!(file.agents.model_ignore.is_empty() && file.ai_chat.model_ignore.is_empty());
        assert_eq!(file.agents.default_agent, "pi");
        file.agents.model_ignore = "pi/test-*\n*preview*".into();
        file.ai_chat.model_ignore = "other/*".into();
        let saved = serde_json::to_value(file.normalize()).unwrap();
        assert_eq!(saved["agents"]["modelIgnore"], "pi/test-*\n*preview*");
        assert_eq!(saved["aiChat"]["modelIgnore"], "other/*");
        let loaded: super::PortableFile = serde_json::from_value(saved).unwrap();
        assert_eq!(loaded.agents.model_ignore, "pi/test-*\n*preview*");
        assert_eq!(loaded.ai_chat.model_ignore, "other/*");
    }

    #[test]
    fn missing_model_visibility_and_thinking_stay_empty_and_saved_values_round_trip() {
        let directory = temp_folder("model-prefs");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"agents":{"defaultAgent":"claude","thinking":{"claude":"high"}}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert!(loaded.agents.hidden_models.is_empty());
        assert!(loaded.agents.model_thinking.is_empty());
        assert!(loaded.agents.presets.is_empty());
        assert_eq!(
            loaded.agents.thinking.get("claude").map(String::as_str),
            Some("high")
        );

        std::fs::write(
            &path,
            br#"{"agents":{"presets":[
                {"name":"Review","provider":"codex","model":"gpt-5","thinking":"low"},
                null, {"name":"Draft","provider":"claude","model":"opus","thinking":"retired","mode":"plan"},
                {"name":"Custom","provider":"codex","model":"o3","mode":"my-review"},
                {"name":"Legacy","provider":"codex","model":"o3","mode":false}
            ],"hiddenModels":{"codex":[" gpt-5 ","gpt-5","","o3"],"nope!":["x"],"pi":[]},"modelThinking":{"codex":{"gpt-5":"low","o3":"bogus"," ":"high"},"claude":{"opus":"max"},"nope!":{"x":"low"}}}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(
            loaded.agents.hidden_models.get("codex"),
            Some(&vec!["gpt-5".to_string(), "o3".to_string()])
        );
        assert_eq!(loaded.agents.hidden_models.len(), 1);
        assert_eq!(loaded.agents.presets.len(), 4);
        assert_eq!(loaded.agents.presets[0].mode, None);
        assert_eq!(loaded.agents.presets[1].mode.as_deref(), Some("ask"));
        assert_eq!(loaded.agents.presets[2].mode.as_deref(), Some("my-review"));
        assert_eq!(loaded.agents.presets[3].mode, None);
        assert_eq!(loaded.agents.presets[0].thinking.as_deref(), Some("low"));
        assert_eq!(loaded.agents.presets[1].thinking, None);
        assert_eq!(loaded.agents.model_thinking.len(), 2);
        let codex = loaded.agents.model_thinking.get("codex").unwrap();
        assert_eq!(codex.len(), 1);
        assert_eq!(codex.get("gpt-5").map(String::as_str), Some("low"));
        assert_eq!(
            loaded.agents.model_thinking["claude"]
                .get("opus")
                .map(String::as_str),
            Some("max")
        );
        super::write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents, loaded.agents);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn single_project_open_and_icon_only_tabs_default_off_and_round_trip() {
        let directory = temp_folder("single-project");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"fontZoom":120}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert!(!loaded.single_project_open);
        assert!(!loaded.icon_only_tabs);
        assert!(!loaded.show_icon_names_on_hover);
        assert_eq!(loaded.font_zoom, 120);

        let mut next = loaded;
        next.single_project_open = true;
        next.icon_only_tabs = true;
        next.show_icon_names_on_hover = true;
        assert_eq!(next.tab_style, super::TabStyle::default());
        next.tab_style = super::TabStyle {
            width: 144,
            show_title: false,
            text_size: 14,
            padding: 0,
            vertical_padding: 8,
        };
        write_portable_file(&path, &next).unwrap();
        let saved = std::fs::read_to_string(&path).unwrap();
        assert!(saved.contains("\"singleProjectOpen\": true"));
        assert!(saved.contains("\"iconOnlyTabs\": true"));
        assert!(saved.contains("\"showIconNamesOnHover\": true"));
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert!(again.single_project_open);
        assert!(again.icon_only_tabs);
        assert!(again.show_icon_names_on_hover);
        assert_eq!(again, next);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn retired_tab_sizes_are_ignored_and_existing_tabs_are_preserved() {
        let legacy: super::PortableFile = serde_json::from_str(
            r#"{"tabStyle":{"width":144,"textSize":16,"showTitle":false}}"#,
        ).unwrap();
        assert_eq!(legacy.tab_style, super::TabStyle {
            width: 144, text_size: 16, show_title: false, ..Default::default()
        });
        let saved = serde_json::to_value(&legacy.tab_style).unwrap();
        for key in ["knowledgeFontSize", "knowledgeHeight", "knowledgeMaxWidth"] {
            assert!(saved.get(key).is_none());
        }
        let mixed: super::PortableFile = serde_json::from_str(
            r#"{"tabStyle":{"knowledgeHeight":28,"knowledgeFontSize":"large","knowledgeMaxWidth":401,"padding":6}}"#,
        ).unwrap();
        assert_eq!(mixed.tab_style, super::TabStyle {
            padding: 6, ..Default::default()
        });
    }

    #[test]
    fn status_bar_ai_usage_defaults_migrates_and_round_trips() {
        let legacy: super::PortableFile = serde_json::from_str(r#"{"fontZoom":110}"#).unwrap();
        assert_eq!(legacy.status_bar_ai_usage, super::StatusBarAiUsage::default());
        assert_eq!(legacy.status_bar_ai_usage.display, "popover");
        assert_eq!(legacy.status_bar_ai_usage.metric, "used");

        let invalid: super::PortableFile = serde_json::from_str(
            r#"{"statusBarAiUsage":{"display":"bogus","metric":123}}"#,
        ).unwrap();
        assert_eq!(invalid.status_bar_ai_usage, super::StatusBarAiUsage::default());

        let mut valid: super::PortableFile = serde_json::from_str(
            r#"{"statusBarAiUsage":{"display":"all","metric":"remaining"}}"#,
        ).unwrap();
        assert_eq!(valid.status_bar_ai_usage.display, "all");
        assert_eq!(valid.status_bar_ai_usage.metric, "remaining");

        let patch: super::AppSettingsPatch = serde_json::from_str(
            r#"{"statusBarAiUsage":{"display":"all","metric":"unknown"}}"#,
        ).unwrap();
        valid.status_bar_ai_usage = patch.status_bar_ai_usage.unwrap().normalized();
        assert_eq!(valid.status_bar_ai_usage.display, "all");
        assert_eq!(valid.status_bar_ai_usage.metric, "used");

        let saved = serde_json::to_string(&valid).unwrap();
        let reloaded: super::PortableFile = serde_json::from_str(&saved).unwrap();
        assert_eq!(reloaded.status_bar_ai_usage, valid.status_bar_ai_usage);
    }

    #[test]
    fn appearance_patch_accepts_independent_camel_case_fields() {
        let patch: super::AppSettingsPatch =
            serde_json::from_str(r#"{"colorMode":"system"}"#).unwrap();
        assert!(patch.theme.is_none());
        assert_eq!(patch.color_mode.as_deref(), Some("system"));
        let patch: super::AppSettingsPatch = serde_json::from_str(r#"{"theme":"nord"}"#).unwrap();
        assert_eq!(patch.theme.as_deref(), Some("nord"));
        assert!(patch.color_mode.is_none());
        assert!(patch.projects_bottom_padding.is_none());
        let patch: super::AppSettingsPatch =
            serde_json::from_str(r#"{"projectsBottomPadding":0}"#).unwrap();
        assert_eq!(patch.projects_bottom_padding, Some(0));
        assert!(serde_json::from_str::<super::AppSettingsPatch>(r#"{"projectsBottomPadding":-1}"#).is_err());
        assert!(serde_json::from_str::<super::AppSettingsPatch>(r#"{"theme":false}"#).is_err());
    }

    #[test]
    fn devtools_zoom_is_independent_of_page_zoom() {
        for value in ["null", "false", "0", "85", "220", r#""100""#] {
            let json = format!(r#"{{"browserZoom":110,"devtoolsZoom":{value}}}"#);
            let file: super::PortableFile = serde_json::from_str(&json).unwrap();
            assert_eq!((file.browser_zoom, file.devtools_zoom), (110, 90));
        }
        let mut file: super::PortableFile = serde_json::from_str(r#"{"browserZoom":70}"#).unwrap();
        assert_eq!(file.devtools_zoom, 90);
        let patch: super::AppSettingsPatch = serde_json::from_str(r#"{"devtoolsZoom":130}"#).unwrap();
        assert!(patch.browser_zoom.is_none());
        file.devtools_zoom = patch.devtools_zoom.unwrap();
        let saved = serde_json::to_string(&file).unwrap();
        let loaded: super::PortableFile = serde_json::from_str(&saved).unwrap();
        assert_eq!((loaded.browser_zoom, loaded.devtools_zoom), (70, 130));
    }

    #[test]
    fn browser_zoom_defaults_and_round_trips() {
        let read = |json: &str| serde_json::from_str::<super::PortableFile>(json).unwrap();
        assert_eq!(read("{}").browser_zoom, 80);
        for value in ["null", "false", "0", "85", "220", r#""100""#] {
            assert_eq!(read(&format!(r#"{{"browserZoom":{value}}}"#)).browser_zoom, 80);
        }
        for value in [50, 80, 100, 200] {
            let mut file = read(&format!(r#"{{"browserZoom":{value}}}"#));
            file.link_target = "default".into();
            let saved = read(&serde_json::to_string(&file).unwrap());
            assert_eq!(saved.browser_zoom, value);
            assert_eq!(saved.link_target, "default");
        }
    }

    #[test]
    fn link_target_defaults_internal_and_round_trips() {
        let directory = temp_folder("link-target");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"fontZoom":120}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.link_target, "internal");
        assert_eq!(loaded.font_zoom, 120);

        let mut next = loaded;
        next.link_target = "default".to_string();
        write_portable_file(&path, &next).unwrap();
        let saved = std::fs::read_to_string(&path).unwrap();
        assert!(saved.contains("\"linkTarget\": \"default\""), "{saved}");
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.link_target, "default");
        assert_eq!(again, next);

        std::fs::write(&path, br#"{"linkTarget":"external"}"#).unwrap();
        let fallback = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(fallback.link_target, "internal");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn chat_cache_and_idle_settings_preserve_existing_values() {
        let old: super::AgentSettings = serde_json::from_str(r#"{"timeoutSecs":91,"keepCodexCatalogWarm":true}"#).unwrap();
        assert_eq!((old.timeout_secs, old.codex_idle_secs, old.cache_chat_pages), (91,30,false));
        assert!(!old.suggest_worktree_names && old.worktree_name_model.is_empty());
        assert!(!old.auto_continue);
        assert!(old.approval_ask_model.is_empty() && old.approval_ask_thinking.is_empty());
        let mut configured = super::AgentSettings { suggest_worktree_names: true,
            worktree_name_model: "provider/model".into(), codex_idle_secs: 300, cache_chat_pages: true, ..old };
        super::normalize_agent_settings(&mut configured);
        let saved = serde_json::to_value(&configured).unwrap();
        assert_eq!(saved["codexIdleSecs"],300);
        assert!(saved.get("keepCodexCatalogWarm").is_none());
        assert_eq!(saved["cacheChatPages"],true);
        assert_eq!(saved["suggestWorktreeNames"], true);
        assert_eq!(saved["worktreeNameModel"], "provider/model");
        assert_eq!(saved["timeoutSecs"],91);
        assert_eq!(serde_json::from_value::<super::AgentSettings>(saved).unwrap(),configured);
    }

    #[test]
    fn permission_modes_and_chat_settings_round_trip_and_migrate() {
        for legacy in ["read-project-ask", "approve-reads", "deny-all", "unknown", ""] {
            assert_eq!(super::normalize_permission_mode(legacy), "read-project-strict");
        }
        assert_eq!(super::normalize_permission_mode("read-anywhere-edit-project"), "edit-project-ask");
        let directory = temp_folder("chat-and-perms");
        let path = directory.join("ce-ade.json");
        std::fs::write(
            &path,
            br#"{"agents":{"permissionMode":"edit-project-ask","computerUse":false},"chat":{"sendKey":"ctrl-enter","autoLists":false,"spellCheck":true}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.permission_mode, "edit-project-ask");
        assert!(!loaded.agents.computer_use);
        assert_eq!(loaded.chat.send_key, "ctrl-enter");
        assert!(!loaded.chat.auto_lists);
        assert!(loaded.chat.spell_check);

        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents.permission_mode, "edit-project-ask");
        assert!(!again.agents.computer_use);
        assert_eq!(again.chat, loaded.chat);

        std::fs::write(
            &path,
            br#"{"agents":{"permissionMode":"approve-reads"},"chat":{"sendKey":"meta"}}"#,
        )
        .unwrap();
        let migrated = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(migrated.agents.permission_mode, "read-project-strict");
        assert!(migrated.agents.computer_use);
        assert_eq!(migrated.chat.send_key, "enter");
        assert!(migrated.chat.auto_lists);
        assert!(!migrated.chat.spell_check);
        assert!(migrated.agents.permission_allow.is_empty());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn permission_allow_round_trips_and_defaults_when_missing() {
        let directory = temp_folder("permission-allow");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"agents":{"permissionMode":"read-project-ask"}}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert!(loaded.agents.permission_allow.is_empty());

        std::fs::write(
            &path,
            br#"{"agents":{"permissionAllow":[{"key":"cmd:npm test","label":"npm test"},{"key":"","label":"bad"},"nope"]}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.agents.permission_allow.len(), 1);
        assert_eq!(loaded.agents.permission_allow[0].key, "cmd:npm test");
        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.agents.permission_allow, loaded.agents.permission_allow);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn ai_chat_presets_round_trip_with_stale_and_malformed_entries() {
        let file: super::PortableFile = serde_json::from_str(r#"{"aiChat":{"presets":[
            {"name":"Quick","provider":"vercel","model":"a","thinking":"low"},
            null, {"name":"bad","model":5},
            {"name":"Old","provider":"retired","model":"b","thinking":"legacy"}
        ]}}"#).unwrap();
        let settings = file.normalize().ai_chat;
        assert_eq!(settings.presets.len(), 2);
        assert_eq!(settings.presets[0].thinking, "low");
        assert_eq!(settings.presets[1].thinking, "legacy");
        let saved = serde_json::to_string(&settings).unwrap();
        assert_eq!(serde_json::from_str::<super::AiChatSettings>(&saved).unwrap(), settings);
    }

    #[test]
    fn ai_chat_settings_default_when_an_older_file_omits_them() {
        let directory = temp_folder("ai-chat-settings");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"fontZoom":110}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.ai_chat.provider, "vercel");
        assert_eq!(loaded.ai_chat.requesty_region, "global");
        assert_eq!(loaded.ai_chat.litellm_base_url, super::DEFAULT_LITELLM_BASE);
        assert!(loaded.ai_chat.alerts.when_background);
        assert_eq!(loaded.ai_chat.alerts.done.sound, "chime");
        assert!(loaded.ai_chat.alerts.done.notify);
        assert!(loaded.ai_chat.presets.is_empty());
        assert!(loaded.ai_chat.hidden_models.is_empty());

        let mut next = loaded;
        next.ai_chat.provider = "requesty".to_string();
        next.ai_chat.requesty_region = "eu".to_string();
        next.ai_chat.models.insert("requesty".to_string(), "openai/gpt-4o-mini".to_string());
        next.ai_chat.hidden_models.insert("requesty".to_string(), vec![" openai/gpt-4o ".to_string(), "openai/gpt-4o".to_string(), String::new()]);
        write_portable_file(&path, &next).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.ai_chat.provider, "vercel");
        assert_eq!(again.ai_chat.models.get("requesty").map(String::as_str), Some("openai/gpt-4o-mini"));
        assert_eq!(again.ai_chat.hidden_models.get("requesty").map(Vec::as_slice), Some(["openai/gpt-4o".to_string()].as_slice()));

        std::fs::write(&path, br#"{"aiChat":{"provider":"openai","requestyRegion":"mars","alerts":{"done":{"sound":"horn","notify":true}}}}"#).unwrap();
        let fallback = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(fallback.ai_chat.provider, "vercel");
        assert_eq!(fallback.ai_chat.requesty_region, "global");
        assert_eq!(fallback.ai_chat.alerts.done.sound, "chime");
        assert!(fallback.ai_chat.hidden_models.is_empty());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    #[cfg(debug_assertions)]
    fn debug_storage_stays_in_the_dev_profile() {
        assert!(super::legacy_folder().ends_with(".ce-ade-dev"));
        let home = super::app_data_root();
        assert!(home.ends_with(if cfg!(windows) { "ce-ade-dev" } else { ".ce-ade-dev" }));
        assert!(super::config_default().starts_with(&home));
        assert_eq!(super::workspace_state_path(), home.join("state-dev/workspace-state.json"));
    }

    #[test]
    fn both_builds_find_each_others_workspace() {
        let own = super::app_data_root();
        assert!(super::workspace_state_paths(&own).contains(&super::workspace_state_path()));
        for (root, dot) in [("/data/ce-ade", ""), ("/data/ce-ade-dev", ""), ("/data/.ce-ade", "."), ("/data/.ce-ade-dev", ".")] {
            assert_eq!(super::workspace_state_paths(std::path::Path::new(root)), [
                std::path::PathBuf::from(format!("/data/{dot}ce-ade/state/workspace-state.json")),
                std::path::PathBuf::from(format!("/data/{dot}ce-ade-dev/state-dev/workspace-state.json")),
            ]);
        }
    }

    #[test]
    fn workspace_state_round_trips_and_rejects_non_objects() {
        let directory = temp_folder("state");
        let path = directory.join("state").join("workspace-state.json");
        assert_eq!(
            super::read_state_file(&path).unwrap(),
            serde_json::json!({})
        );
        let value = serde_json::json!({"activeProject":"p1","tabs":["a.ts"]});
        super::write_state_file(&path, &value).unwrap();
        assert_eq!(super::read_state_file(&path).unwrap(), value);
        assert!(super::write_state_file(&path, &serde_json::json!([1])).is_err());
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(
            super::read_state_file(&path).unwrap(),
            serde_json::json!({})
        );
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn known_themes_are_kept_and_unknown_themes_fall_back() {
        for theme in [
            "zinc",
            "nord",
            "catppuccin",
            "solarized",
            "dracula",
            "gruvbox",
            "tokyo",
            "rosepine",
            "github",
            "onedark",
            "moderndark",
        ] {
            let mut file = PortableFile::default();
            file.theme = theme.into();
            assert_eq!(file.normalize().theme, theme);
        }
    }

    #[test]
    fn theme_css_reads_a_stylesheet_from_the_settings_folder() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-theme-css-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().to_string();

        assert_eq!(super::read_theme_css_file("").unwrap(), "");
        let missing = directory.join("missing");
        assert_eq!(
            super::read_theme_css_file(&missing.to_string_lossy()).unwrap(),
            ""
        );
        assert!(!missing.join("ce-ade.css").exists());

        let created = super::read_theme_css_file(&folder).unwrap();
        assert_eq!(created, super::THEME_CSS_TEMPLATE);
        assert_eq!(super::read_theme_css_file(&folder).unwrap(), created);

        let path = directory.join("ce-ade.css");
        std::fs::write(&path, "\u{feff}html { color: red; }").unwrap();
        assert_eq!(
            super::read_theme_css_file(&folder).unwrap(),
            "html { color: red; }"
        );

        std::fs::write(&path, b"html { color: red; }\0").unwrap();
        assert!(
            super::read_theme_css_file(&folder)
                .unwrap_err()
                .contains("not a text stylesheet")
        );

        std::fs::write(&path, vec![b'a'; (256 * 1024) + 1]).unwrap();
        assert!(
            super::read_theme_css_file(&folder)
                .unwrap_err()
                .contains("256 KB")
        );

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn unreachable_shared_settings_uses_cached_settings_and_theme() {
        let directory = temp_folder("offline-cache");
        let shared = directory.join("shared");
        let cache_dir = directory.join("state");
        let settings_cache = cache_dir.join("settings-cache.json");
        let theme_cache = cache_dir.join("theme-cache.css");
        std::fs::create_dir_all(&shared).unwrap();

        let mut initial = PortableFile::default();
        initial.theme = "nord".into();
        initial.editor.tab_size = 4;
        initial.projects = vec![super::Project {
            id: "proj-1".into(),
            legacy_id: String::new(),
            name: "offline-proj".into(),
            path: String::new(),
            paths: vec![super::ProjectPath {
                machine_guid: "guid-1".into(),
                path: directory.to_string_lossy().into_owned(),
            }],
            local_path: false,
            pinned: true,
            last_opened_at: 42,
        }];
        write_portable_file(&super::settings_path(&shared.to_string_lossy()), &initial).unwrap();
        std::fs::write(shared.join("ce-ade.css"), "html { color: cyan; }").unwrap();

        let shared_str = shared.to_string_lossy().into_owned();
        let first = super::load_folder_with_cache(&shared_str, Some(&settings_cache)).unwrap();
        assert!(first.shared);
        assert!(first.warning.is_none());
        assert!(settings_cache.is_file());

        let css = super::read_theme_css_with_cache(&shared_str, Some(&theme_cache)).unwrap();
        assert_eq!(css, "html { color: cyan; }");
        assert!(theme_cache.is_file());

        std::fs::remove_dir_all(&shared).unwrap();

        let offline = super::load_folder_with_cache(&shared_str, Some(&settings_cache)).unwrap();
        assert!(!offline.shared);
        assert!(offline.warning.as_deref().unwrap_or("").contains("cached settings"));
        assert_eq!(offline.file.theme, "nord");
        assert_eq!(offline.file.editor.tab_size, 4);
        assert_eq!(offline.file.projects.len(), 1);
        assert_eq!(offline.file.projects[0].name, "offline-proj");

        let cached_css = super::read_theme_css_with_cache(&shared_str, Some(&theme_cache)).unwrap();
        assert_eq!(cached_css, "html { color: cyan; }");

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn keybindings_round_trip_and_bad_values_fall_back() {
        let directory = temp_folder("keys");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"fontZoom":100,"keybindings":"nope"}"#).unwrap();
        let rejected = super::read_portable_file(&path).unwrap().normalize();
        assert!(rejected.keybindings.is_empty());
        assert_eq!(rejected.font_zoom, 100);

        std::fs::write(
            &path,
            br#"{"keybindings":{"save":"mod+s","close-tab":"","bad":"!!!"," ":"Mod+P","next-tab":123,"command-palette":"Mod+K S","future-command":"F5"}}"#,
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(
            loaded.keybindings.get("save").map(String::as_str),
            Some("Mod+S")
        );
        assert_eq!(
            loaded.keybindings.get("close-tab").map(String::as_str),
            Some("")
        );
        assert!(loaded.keybindings.get("bad").is_none());
        assert!(loaded.keybindings.get(" ").is_none());
        assert!(loaded.keybindings.get("next-tab").is_none());
        assert_eq!(
            loaded
                .keybindings
                .get("command-palette")
                .map(String::as_str),
            Some("Mod+K S")
        );
        assert_eq!(
            loaded.keybindings.get("future-command").map(String::as_str),
            Some("F5")
        );

        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again.keybindings, loaded.keybindings);
        let _ = std::fs::remove_dir_all(&directory);
    }
}

const BROWSER_DEBUG_KEY: &str = "embeddedBrowserDebugging";

fn debugging_enabled(value: Option<serde_json::Value>) -> bool {
    value.and_then(|v| v.as_bool()).unwrap_or(false)
}

#[test]
fn browser_debugging_requires_explicit_local_boolean() {
    let mut local = serde_json::json!({"settingsFolder": "existing", "other": 42});
    assert!(!debugging_enabled(local.get(BROWSER_DEBUG_KEY).cloned()));
    for invalid in [serde_json::json!("true"), serde_json::json!(1), serde_json::Value::Null] {
        assert!(!debugging_enabled(Some(invalid)));
    }
    for enabled in [true, false] {
        local[BROWSER_DEBUG_KEY] = enabled.into();
        let saved = serde_json::to_vec(&local).unwrap();
        let loaded: serde_json::Value = serde_json::from_slice(&saved).unwrap();
        assert_eq!(debugging_enabled(loaded.get(BROWSER_DEBUG_KEY).cloned()), enabled);
        assert_eq!(loaded["settingsFolder"], "existing");
        assert_eq!(loaded["other"], 42);
    }
}

pub(crate) fn browser_debug_preference(
    app: &tauri::AppHandle,
    change: Option<bool>,
) -> Result<bool, String> {
    let store = app.store(POINTER_STORE).map_err(|error| error.to_string())?;
    let previous = store.get(BROWSER_DEBUG_KEY);
    if let Some(value) = change {
        store.set(BROWSER_DEBUG_KEY, serde_json::json!(value));
        if let Err(error) = store.save() {
            if let Some(old) = previous {
                store.set(BROWSER_DEBUG_KEY, old);
            } else {
                store.delete(BROWSER_DEBUG_KEY);
            }
            return Err(error.to_string());
        }
        return Ok(value);
    }
    Ok(debugging_enabled(previous))
}

// Only descend into objects. Arrays, nulls and explicit empty values belong to the user.
fn fill_missing(value: &mut JsonValue, defaults: JsonValue) {
    if let (Some(object), JsonValue::Object(fields)) = (value.as_object_mut(), defaults) {
        for (key, default) in fields {
            if key == "projectGroups" && object.contains_key("project_groups") {
                continue;
            }
            if let Some(existing) = object.get_mut(&key) {
                fill_missing(existing, default);
            } else {
                object.insert(key, default);
            }
        }
    }
}

fn add_missing_defaults(path: &Path) -> Result<(), String> {
    read_portable_file(path)?;
    let original = fs::read(path).map_err(|e| e.to_string())?;
    let mut value: JsonValue = serde_json::from_slice(&original).map_err(|e| e.to_string())?;
    let mut defaults = json!(PortableFile::default());
    crate::local_config::split(&mut defaults);
    let before = value.clone();
    fill_missing(&mut value, defaults);
    if value != before {
        let mut bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        if fs::read(path).map_err(|e| e.to_string())? != original {
            return Err("Settings changed during selection. Choose the folder again.".into());
        }
        crate::fs_edit::atomic_write(path, &bytes)?;
    }
    Ok(())
}

#[test]
fn existing_settings_gain_only_missing_fields() {
    let mut settings = json!({"theme":"custom","editor":{"future":true,"fontSize":0},
        "projects":[],"selectedPrompt":null,"project_groups":[]});
    fill_missing(&mut settings, json!({"theme":"default","editor":{"fontSize":14,"wrap":true},
        "projects":[1],"selectedPrompt":1,"projectGroups":[]}));
    assert_eq!(settings, json!({"theme":"custom","editor":{"future":true,"fontSize":0,"wrap":true},
        "projects":[],"selectedPrompt":null,"project_groups":[]}));
}

pub(crate) fn prepare_config(path:&Path) -> Result<(), String> {
    let config = read_active_file(path)?.normalize();
    // Preserve unrecognized portable fields during the legacy machine-data split.
    let mut existing: JsonValue = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if !existing.is_object() {
        return Err("Invalid App Config".into());
    }
    for key in ["agents", "editor", "aiChat"] {
        if existing.get(key).is_none() {
            existing[key] = json!({});
        } else if !existing[key].is_object() {
            return Err(format!("Invalid {key} settings. The file was left unchanged."));
        }
    }
    // Give old projects their stable IDs before separating machine paths. Never
    // silently drop entries that normalization would discard or deduplicate.
    if let Some(projects) = existing.get_mut("projects") {
        let items = projects.as_array_mut()
            .filter(|items| items.len() == config.projects.len())
            .ok_or("Cannot migrate the project list without losing entries.")?;
        for (item, project) in items.iter_mut().zip(&config.projects) {
            item["id"] = json!(project.id);
        }
    }
    crate::local_config::split(&mut existing);
    if let Some(items) = existing["projects"].as_array_mut() {
        for (item, project) in items.iter_mut().zip(&config.projects) {
            fill_missing(item, json!(project));
        }
    } else {
        existing["projects"] = json!([]);
    }
    fill_missing(&mut existing, json!(&config));
    crate::local_config::commit(path, &mut existing)?;
    if read_active_file(path)?.normalize() != config { return Err("Configuration validation failed".into()); }
    Ok(())
}

#[cfg(test)]
pub(crate) fn validate_config(data:&[u8]) -> Result<(),String> {
    let _:PortableFile=serde_json::from_slice(data).map_err(|_|"Invalid App Config")?;
    let mut v:JsonValue=serde_json::from_slice(data).map_err(|_|"Invalid App Config")?;
    if v["storageVersion"]!=1 || !v["agents"].is_object() || !v["editor"].is_object() || !v["aiChat"].is_object() || crate::local_config::split(&mut v)!=json!({}) {return Err("App Config contains local settings or needs migration".into())}
    Ok(())
}

#[test]
fn split_config_keeps_unlocated_projects_and_groups() {
    let mut value=json!({
        "projects":[{"id":"stable","name":"Portable","paths":[{"path":"C:/private","machineGuid":"machine"}]}],
        "agents":{"permissionAllow":[{"key":"private"}],"mcpServers":[{"env":[{"value":"private"}]}]},
        "editor":{"languageServers":[{"command":["private"]}]},
        "aiChat":{"litellmBaseUrl":"private"}
    });
    crate::local_config::split(&mut value);
    assert!(!value.to_string().contains("private"));
    validate_config(&serde_json::to_vec(&value).unwrap()).unwrap();
    let loaded=serde_json::from_value::<PortableFile>(value).unwrap().normalize();
    assert_eq!(loaded.projects[0].id,"stable");
    assert!(loaded.projects[0].paths.is_empty());
}
