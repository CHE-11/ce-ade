use std::collections::BTreeMap;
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
const DEFAULT_FOLDER_NAME: &str = ".ce-ade";
const STATE_FOLDER_NAME: &str = "state";
const WORKSPACE_STATE_FILE: &str = "workspace-state.json";
const MAX_WORKSPACE_STATE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PROJECTS: usize = 200;
const DEFAULT_AGENT: &str = "codex";
const PERMISSION_MODES: &[&str] = &["approve-reads", "approve-all", "deny-all", "policy"];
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
];
const THEME_CSS_FILE_NAME: &str = "ce-ade.css";
const MAX_THEME_CSS_BYTES: u64 = 256 * 1024;
const MAX_FOLDER_IGNORE_BYTES: usize = 16 * 1024;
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
const THINKING_MODES: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub settings_folder: String,
    pub settings_file: String,
    pub default_settings_folder: String,
    pub shared: bool,
    pub warning: Option<String>,
    pub projects: Vec<Project>,
    pub editor: EditorSettings,
    pub agents: AgentSettings,
    pub removed_repos: Vec<String>,
    pub last_opened_repo: String,
    pub commit_verbosity: String,
    pub selected_prompt: Option<u8>,
    pub font_zoom: u32,
    pub theme: String,
    pub color_mode: String,
    pub toolbar_labels: bool,
    pub folder_color_background: bool,
    pub folder_color_background_unique: bool,
    pub folder_font_color: bool,
    pub folder_font_color_unique: bool,
    pub folder_indicator: bool,
    pub default_editor: String,
    pub menu_editors: Vec<String>,
    pub model: String,
    pub thinking: String,
    pub prompts: Vec<String>,
    pub folder_ignore: String,
    pub security_disabled: Vec<String>,
    pub security_match_only: bool,
    pub security_severity: String,
    pub security_script_dir: String,
    pub security_commands: Vec<SecurityCommand>,
    pub open_in_commands: Vec<OpenInCommand>,
}

/// A named custom Open In entry. `command` is the command line, with `{path}` for the target.
pub type OpenInCommand = SecurityCommand;

/// A folder the user added as a project. `lastOpenedAt` is milliseconds since the Unix epoch.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub pinned: bool,
    pub last_opened_at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditorSettings {
    pub font_family: String,
    pub font_size: u32,
    pub line_height: u32,
    pub ligatures: bool,
    pub tab_size: u32,
    pub insert_spaces: bool,
    pub word_wrap: bool,
    pub minimap: bool,
    pub line_numbers: String,
    pub render_whitespace: String,
    pub sticky_scroll: bool,
    pub bracket_pairs: bool,
    pub cursor_style: String,
    pub smooth_scrolling: bool,
    pub auto_save: String,
    pub auto_save_delay: u32,
    pub format_on_save: bool,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            font_family: String::new(),
            font_size: 13,
            line_height: 0,
            ligatures: true,
            tab_size: 2,
            insert_spaces: true,
            word_wrap: false,
            minimap: false,
            line_numbers: "on".to_string(),
            render_whitespace: "selection".to_string(),
            sticky_scroll: true,
            bracket_pairs: true,
            cursor_style: "line".to_string(),
            smooth_scrolling: true,
            auto_save: "off".to_string(),
            auto_save_delay: 1000,
            format_on_save: false,
        }
    }
}

/// A named acpx agent. `argv` is the executable and its arguments, as acpx `agents.<name>.argv`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomAgent {
    pub name: String,
    pub label: String,
    pub argv: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentSettings {
    pub default_agent: String,
    pub permission_mode: String,
    pub policy_json: String,
    /// Zero means no `--timeout`.
    pub timeout_secs: u32,
    /// Agent name to model id. Missing agents use the adapter default.
    pub models: BTreeMap<String, String>,
    pub custom_agents: Vec<CustomAgent>,
}

impl Default for AgentSettings {
    fn default() -> Self {
        Self {
            default_agent: DEFAULT_AGENT.to_string(),
            permission_mode: "approve-reads".to_string(),
            policy_json: String::new(),
            timeout_secs: 0,
            models: BTreeMap::new(),
            custom_agents: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SecurityCommand {
    pub id: String,
    pub label: String,
    pub command: String,
}

impl Default for SecurityCommand {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            command: String::new(),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsPatch {
    pub font_zoom: Option<u32>,
    pub commit_verbosity: Option<String>,
    pub selected_prompt: Option<u8>,
    pub clear_selected_prompt: bool,
    pub projects: Option<Vec<Project>>,
    pub editor: Option<EditorSettings>,
    pub agents: Option<AgentSettings>,
    pub removed_repos: Option<Vec<String>>,
    pub last_opened_repo: Option<String>,
    pub folder_ignore: Option<String>,
    pub security_disabled: Option<Vec<String>>,
    pub security_match_only: Option<bool>,
    pub security_severity: Option<String>,
    pub security_script_dir: Option<String>,
    pub security_commands: Option<Vec<SecurityCommand>>,
}

impl Default for AppSettingsPatch {
    fn default() -> Self {
        Self {
            font_zoom: None,
            commit_verbosity: None,
            selected_prompt: None,
            clear_selected_prompt: false,
            projects: None,
            editor: None,
            agents: None,
            removed_repos: None,
            last_opened_repo: None,
            folder_ignore: None,
            security_disabled: None,
            security_match_only: None,
            security_severity: None,
            security_script_dir: None,
            security_commands: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PortableFile {
    projects: Vec<Project>,
    editor: EditorSettings,
    agents: AgentSettings,
    removed_repos: Vec<String>,
    last_opened_repo: String,
    commit_verbosity: String,
    selected_prompt: Option<u8>,
    font_zoom: u32,
    theme: String,
    color_mode: String,
    toolbar_labels: bool,
    folder_color_background: bool,
    folder_color_background_unique: bool,
    folder_font_color: bool,
    folder_font_color_unique: bool,
    folder_indicator: bool,
    default_editor: String,
    menu_editors: Vec<String>,
    model: String,
    thinking: String,
    prompts: Vec<String>,
    folder_ignore: String,
    security_disabled: Vec<String>,
    #[serde(default = "default_security_match_only")]
    security_match_only: bool,
    security_severity: String,
    security_script_dir: String,
    security_commands: Vec<SecurityCommand>,
    open_in_commands: Vec<OpenInCommand>,
}

fn default_security_match_only() -> bool {
    true
}

impl Default for PortableFile {
    fn default() -> Self {
        Self {
            projects: Vec::new(),
            editor: EditorSettings::default(),
            agents: AgentSettings::default(),
            removed_repos: Vec::new(),
            last_opened_repo: String::new(),
            commit_verbosity: DEFAULT_VERBOSITY.to_string(),
            selected_prompt: None,
            font_zoom: DEFAULT_ZOOM,
            theme: DEFAULT_THEME.to_string(),
            color_mode: DEFAULT_COLOR_MODE.to_string(),
            toolbar_labels: false,
            folder_color_background: false,
            folder_color_background_unique: false,
            folder_font_color: false,
            folder_font_color_unique: false,
            folder_indicator: false,
            default_editor: crate::editor::DEFAULT_EDITOR.to_string(),
            menu_editors: crate::editor::default_menu_editors(),
            model: String::new(),
            thinking: DEFAULT_THINKING.to_string(),
            prompts: vec![String::new(); 3],
            folder_ignore: String::new(),
            security_disabled: Vec::new(),
            security_match_only: true,
            security_severity: "low".to_string(),
            security_script_dir: String::new(),
            security_commands: Vec::new(),
            open_in_commands: Vec::new(),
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
        let loaded = load_locked(app)?;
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
    theme: String,
    color_mode: String,
    toolbar_labels: bool,
    folder_color_background: bool,
    folder_color_background_unique: bool,
    folder_font_color: bool,
    folder_font_color_unique: bool,
    folder_indicator: bool,
    default_editor: String,
    menu_editors: Vec<String>,
    open_in_commands: Vec<OpenInCommand>,
    selected_prompt: Option<u8>,
    prompts: Vec<String>,
    folder_ignore: String,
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
        let theme = normalize_theme(&theme);
        let color_mode = normalize_color_mode(&color_mode);
        let prompt = normalize_prompt(selected_prompt);
        let prompts = normalize_prompts(prompts);
        let folder_ignore = normalize_folder_ignore(&folder_ignore)?;
        let destination_exists = settings_path(&next_folder).is_file();
        let plan = folder_plan(&loaded.folder, &next_folder, destination_exists);

        match plan {
            FolderPlan::Adopt => {
                let path = settings_path(&next_folder);
                let file = read_portable_file(&path)?.normalize();
                write_pointer(app, &next_folder)?;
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
                file.theme = theme;
                file.color_mode = color_mode;
                file.toolbar_labels = toolbar_labels;
                file.folder_color_background = folder_color_background;
                file.folder_color_background_unique = folder_color_background_unique;
                file.folder_font_color = folder_font_color;
                file.folder_font_color_unique = folder_font_color_unique;
                file.folder_indicator = folder_indicator;
                file.default_editor = default_editor;
                file.menu_editors = menu_editors;
                file.open_in_commands = open_in_commands;
                file.selected_prompt = prompt;
                file.prompts = prompts;
                file.folder_ignore = folder_ignore;
                file.normalize_in_place();
                let path = settings_path(&next_folder);
                write_portable_file(&path, &file)?;
                write_pointer(app, &next_folder)?;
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

pub fn patch_app_settings(app: &AppHandle, mut patch: AppSettingsPatch) -> Result<(), String> {
    with_settings_lock(|| {
        let security_disabled = patch.security_disabled.take();
        let security_match_only = patch.security_match_only.take();
        let security_severity = patch.security_severity.take();
        let security_script_dir = patch.security_script_dir.take();
        let security_commands = patch.security_commands.take();
        let update_security = security_disabled.is_some()
            || security_match_only.is_some()
            || security_severity.is_some()
            || security_script_dir.is_some()
            || security_commands.is_some();
        let (path, mut file) = writable_file(app)?;
        if let Some(projects) = patch.projects {
            file.projects = projects;
        }
        if let Some(editor) = patch.editor {
            file.editor = editor;
        }
        if let Some(agents) = patch.agents {
            file.agents = agents;
        }
        if let Some(paths) = patch.removed_repos {
            file.removed_repos = clean_paths(paths);
        }
        if let Some(path) = patch.last_opened_repo {
            file.last_opened_repo = path.trim().to_string();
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
        if let Some(pattern) = patch.folder_ignore {
            file.folder_ignore = normalize_folder_ignore(&pattern)?;
        }
        if update_security {
            apply_security_patch(
                &mut file,
                security_disabled,
                security_match_only,
                security_severity,
                security_script_dir,
                security_commands,
            );
        }
        file.normalize_in_place();
        write_portable_file(&path, &file)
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
    Ok((path.clone(), read_portable_file(&path)?.normalize()))
}

pub fn write_shared_ai(
    app: &AppHandle,
    model: &str,
    thinking: &str,
    prompts: &[String],
) -> Result<bool, String> {
    with_settings_lock(|| {
        let (path, mut file) = writable_file(app)
            .map_err(|error| format!("Couldn't save AI settings. {error}"))?;
        let model = model.trim();
        if !model.is_empty() {
            file.model = model.to_string();
        }
        file.thinking = normalize_thinking(thinking);
        file.prompts = normalize_prompts(prompts.to_vec());
        write_portable_file(&path, &file)?;
        Ok(true)
    })
}

pub fn shared_string(app: &AppHandle, name: &str) -> Option<Option<String>> {
    with_settings_lock(|| {
        let file = load_locked(app)?.file;
        let value = match name {
            "model" => file.model,
            "thinking" => file.thinking,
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

fn with_settings_lock<T>(body: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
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
    load_folder(&folder)
}

/// Reads `ce-ade.json` from `folder`. The default folder gets a new file with
/// defaults on first launch. A missing or unreadable file elsewhere loads defaults
/// with a warning and is left untouched.
fn load_folder(folder: &str) -> Result<Loaded, String> {
    let path = settings_path(folder);
    if !path.is_file() {
        if is_default_folder(folder) {
            let file = PortableFile::default();
            write_portable_file(&path, &file)?;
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

    match read_portable_file(&path) {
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
    AppSettings {
        settings_file: settings_path(&loaded.folder).display().to_string(),
        settings_folder: loaded.folder.clone(),
        default_settings_folder: default_settings_folder().display().to_string(),
        shared: loaded.shared,
        warning: loaded.warning.clone(),
        projects: file.projects.clone(),
        editor: file.editor.clone(),
        agents: file.agents.clone(),
        removed_repos: file.removed_repos.clone(),
        last_opened_repo: file.last_opened_repo.clone(),
        commit_verbosity: file.commit_verbosity.clone(),
        selected_prompt: file.selected_prompt,
        font_zoom: file.font_zoom,
        theme: file.theme.clone(),
        color_mode: file.color_mode.clone(),
        toolbar_labels: file.toolbar_labels,
        folder_color_background: file.folder_color_background,
        folder_color_background_unique: file.folder_color_background_unique,
        folder_font_color: file.folder_font_color,
        folder_font_color_unique: file.folder_font_color_unique,
        folder_indicator: file.folder_indicator,
        default_editor: file.default_editor.clone(),
        menu_editors: file.menu_editors.clone(),
        model: file.model.clone(),
        thinking: file.thinking.clone(),
        prompts: file.prompts.clone(),
        folder_ignore: file.folder_ignore.clone(),
        security_disabled: file.security_disabled.clone(),
        security_match_only: file.security_match_only,
        security_severity: file.security_severity.clone(),
        security_script_dir: file.security_script_dir.clone(),
        security_commands: file.security_commands.clone(),
        open_in_commands: file.open_in_commands.clone(),
    }
}

/// The command line saved for a custom Open In entry. The webview sends only the id.
pub fn open_in_command(app: &AppHandle, id: &str) -> Result<String, String> {
    with_settings_lock(|| {
        let loaded = load_locked(app)?;
        loaded
            .file
            .open_in_commands
            .iter()
            .find(|command| command.id == id)
            .map(|command| command.command.clone())
            .ok_or_else(|| "That Open In entry isn't saved. Save the settings and try again.".into())
    })
}

pub fn is_open_in_id(id: &str) -> bool {
    is_custom_command_id(id)
}

fn apply_security_patch(
    file: &mut PortableFile,
    disabled: Option<Vec<String>>,
    match_only: Option<bool>,
    severity: Option<String>,
    dir: Option<String>,
    commands: Option<Vec<SecurityCommand>>,
) {
    if let Some(disabled) = disabled {
        file.security_disabled = disabled;
    }
    if let Some(match_only) = match_only {
        file.security_match_only = match_only;
    }
    if let Some(severity) = severity {
        file.security_severity = severity;
    }
    if let Some(dir) = dir {
        file.security_script_dir = dir;
    }
    if let Some(commands) = commands {
        file.security_commands = commands;
    }
}

/// `~/.ce-ade`, where settings, the theme stylesheet, and local state live by default.
pub fn default_settings_folder() -> PathBuf {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(DEFAULT_FOLDER_NAME)
}

fn ensure_default_folder() -> Result<String, String> {
    let folder = default_settings_folder();
    fs::create_dir_all(&folder)
        .map_err(|error| format!("Couldn't create {}: {error}", folder.display()))?;
    Ok(normalize_folder(&folder.display().to_string()))
}

fn is_default_folder(folder: &str) -> bool {
    same_folder(folder, &default_settings_folder().display().to_string())
}

/// The default folder is not stored, so moving the home folder keeps working.
fn write_pointer(app: &AppHandle, folder: &str) -> Result<(), String> {
    let store = app
        .store(POINTER_STORE)
        .map_err(|error| error.to_string())?;
    if is_default_folder(folder) {
        store.delete(POINTER_KEY);
    } else {
        store.set(POINTER_KEY, folder);
    }
    store.save().map_err(|error| error.to_string())
}

/// The folder that holds `ce-ade.json`: the one the user chose, or `~/.ce-ade`.
fn settings_folder(app: &AppHandle) -> Result<String, String> {
    let store = app
        .store(POINTER_STORE)
        .map_err(|error| error.to_string())?;
    let chosen = store
        .get(POINTER_KEY)
        .and_then(|value| value.as_str().map(normalize_folder))
        .unwrap_or_default();
    if chosen.is_empty() || is_default_folder(&chosen) {
        return ensure_default_folder();
    }
    Ok(chosen)
}

fn workspace_state_path() -> PathBuf {
    default_settings_folder()
        .join(STATE_FOLDER_NAME)
        .join(WORKSPACE_STATE_FILE)
}

/// Open tabs, pane sizes, and the last project. It stays on this computer even when
/// `ce-ade.json` lives in a shared folder.
pub fn read_workspace_state() -> Result<JsonValue, String> {
    read_state_file(&workspace_state_path())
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
        read_theme_css_file(&folder)
    })
}

fn theme_css_path(folder: &str) -> PathBuf {
    Path::new(folder).join(THEME_CSS_FILE_NAME)
}

fn ensure_theme_css_file(folder: &str) -> Result<(), String> {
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

fn read_portable_file(path: &Path) -> Result<PortableFile, String> {
    let bytes =
        fs::read(path).map_err(|error| format!("Couldn't read {}: {error}", path.display()))?;
    let mut value: JsonValue = serde_json::from_slice(&bytes)
        .map_err(|error| format!("{} is not valid ce-ade settings: {error}", path.display()))?;
    prepare_security_json(&mut value);
    prepare_open_in_json(&mut value);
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
    if object
        .get("editor")
        .is_some_and(|item| serde_json::from_value::<EditorSettings>(item.clone()).is_err())
    {
        object.remove("editor");
    }
    if object
        .get("agents")
        .is_some_and(|item| serde_json::from_value::<AgentSettings>(item.clone()).is_err())
    {
        object.remove("agents");
    }
}

/// A bad security value is removed so the rest of the file still loads.
fn prepare_security_json(value: &mut JsonValue) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    if object
        .get("securitySeverity")
        .is_some_and(|item| !item.is_string())
    {
        object.remove("securitySeverity");
    }
    if object
        .get("securityMatchOnly")
        .is_some_and(|item| item.as_bool().is_none())
    {
        object.remove("securityMatchOnly");
    }
    let disabled_ok = match object.get("securityDisabled") {
        Some(item) => item
            .as_array()
            .is_some_and(|items| items.iter().all(|entry| entry.is_string())),
        None => true,
    };
    if !disabled_ok {
        object.remove("securityDisabled");
    }
    if object
        .get("securityScriptDir")
        .is_some_and(|item| !item.is_string())
    {
        object.insert(
            "securityScriptDir".to_string(),
            JsonValue::String(String::new()),
        );
    }
    if let Some(commands) = object.get("securityCommands").cloned() {
        match commands.as_array() {
            Some(items) => {
                let kept = items
                    .iter()
                    .filter_map(loose_command_json)
                    .collect::<Vec<_>>();
                object.insert("securityCommands".to_string(), JsonValue::Array(kept));
            }
            None => {
                object.remove("securityCommands");
            }
        }
    }
}

/// Bad Open In values are dropped so the rest of the file still loads.
fn prepare_open_in_json(value: &mut JsonValue) {
    let Some(object) = value.as_object_mut() else {
        return;
    };
    if let Some(commands) = object.get("openInCommands").cloned() {
        match commands.as_array() {
            Some(items) => {
                let kept = items
                    .iter()
                    .filter_map(loose_command_json)
                    .collect::<Vec<_>>();
                object.insert("openInCommands".to_string(), JsonValue::Array(kept));
            }
            None => {
                object.remove("openInCommands");
            }
        }
    }
    let menu_ok = match object.get("menuEditors") {
        Some(item) => item
            .as_array()
            .is_some_and(|items| items.iter().all(|entry| entry.is_string())),
        None => true,
    };
    if !menu_ok {
        object.remove("menuEditors");
    }
    if object
        .get("defaultEditor")
        .is_some_and(|item| !item.is_string())
    {
        object.remove("defaultEditor");
    }
}

fn loose_command_json(item: &JsonValue) -> Option<JsonValue> {
    let object = item.as_object()?;
    Some(json!({
        "id": object.get("id").and_then(|value| value.as_str()).unwrap_or(""),
        "label": object.get("label").and_then(|value| value.as_str()).unwrap_or(""),
        "command": object.get("command").and_then(|value| value.as_str()).unwrap_or(""),
    }))
}

fn write_portable_file(path: &Path, file: &PortableFile) -> Result<(), String> {
    let mut payload = serde_json::to_vec_pretty(file)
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
        normalize_editor_settings(&mut self.editor);
        normalize_agent_settings(&mut self.agents);
        self.removed_repos = clean_paths(std::mem::take(&mut self.removed_repos));
        self.last_opened_repo = self.last_opened_repo.trim().to_string();
        self.commit_verbosity = normalize_verbosity(&self.commit_verbosity);
        self.selected_prompt = normalize_prompt(self.selected_prompt);
        self.font_zoom = clamp_zoom(self.font_zoom);
        self.theme = normalize_theme(&self.theme);
        self.color_mode = normalize_color_mode(&self.color_mode);
        if self.folder_color_background && self.folder_font_color {
            self.folder_font_color = false;
        }
        self.normalize_open_in();
        self.model = self.model.trim().to_string();
        self.thinking = normalize_thinking(&self.thinking);
        self.prompts = normalize_prompts(std::mem::take(&mut self.prompts));
        self.folder_ignore = tidy_folder_ignore(&self.folder_ignore);
        self.security_disabled =
            normalize_security_disabled(std::mem::take(&mut self.security_disabled));
        self.security_severity = normalize_security_severity(&self.security_severity);
        self.security_script_dir = normalize_security_script_dir(&self.security_script_dir);
        self.security_commands =
            normalize_custom_commands(std::mem::take(&mut self.security_commands));
    }

    fn normalize_open_in(&mut self) {
        self.open_in_commands =
            normalize_custom_commands(std::mem::take(&mut self.open_in_commands));
        self.default_editor = normalize_editor(&self.default_editor, &self.open_in_commands);
        self.menu_editors = normalize_menu_editors(
            std::mem::take(&mut self.menu_editors),
            &self.open_in_commands,
        );
    }
}

/// Trims paths, drops duplicates (case-insensitive), and fills a missing id or name.
fn normalize_projects(projects: Vec<Project>) -> Vec<Project> {
    let mut kept: Vec<Project> = Vec::new();
    for project in projects {
        if kept.len() >= MAX_PROJECTS {
            break;
        }
        let path = normalize_folder(&project.path);
        if path.is_empty() || kept.iter().any(|saved| same_folder(&saved.path, &path)) {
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
            name,
            path,
            pinned: project.pinned,
            last_opened_at: project.last_opened_at,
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
    editor.line_numbers = pick(&editor.line_numbers, LINE_NUMBER_MODES, &defaults.line_numbers);
    editor.render_whitespace = pick(
        &editor.render_whitespace,
        WHITESPACE_MODES,
        &defaults.render_whitespace,
    );
    editor.cursor_style = pick(&editor.cursor_style, CURSOR_STYLES, &defaults.cursor_style);
    editor.auto_save = pick(&editor.auto_save, AUTO_SAVE_MODES, &defaults.auto_save);
    editor.auto_save_delay = editor.auto_save_delay.clamp(200, 60_000);
}

fn is_agent_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn normalize_agent_settings(agents: &mut AgentSettings) {
    let default_agent = agents.default_agent.trim();
    agents.default_agent = if is_agent_name(default_agent) {
        default_agent.to_string()
    } else {
        DEFAULT_AGENT.to_string()
    };
    agents.permission_mode = pick(&agents.permission_mode, PERMISSION_MODES, "approve-reads");
    agents.policy_json = agents.policy_json.trim().to_string();
    if agents.policy_json.len() > 64 * 1024 {
        agents.policy_json.clear();
    }
    agents.timeout_secs = agents.timeout_secs.min(24 * 60 * 60);
    agents.models = std::mem::take(&mut agents.models)
        .into_iter()
        .map(|(name, model)| (name.trim().to_string(), model.trim().to_string()))
        .filter(|(name, model)| is_agent_name(name) && !model.is_empty() && model.len() <= 200)
        .collect();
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
}

fn normalize_security_disabled(ids: Vec<String>) -> Vec<String> {
    let mut kept = Vec::new();
    for id in ids {
        let id = id.trim();
        if id.is_empty()
            || !crate::security::known_scanner(id)
            || kept.iter().any(|saved| saved == id)
        {
            continue;
        }
        kept.push(id.to_string());
    }
    kept
}

fn normalize_security_severity(value: &str) -> String {
    match value.trim() {
        "low" | "medium" | "high" | "critical" => value.trim().to_string(),
        _ => "low".to_string(),
    }
}

fn normalize_security_script_dir(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() > 1024 {
        String::new()
    } else {
        trimmed.to_string()
    }
}

fn normalize_custom_commands(commands: Vec<SecurityCommand>) -> Vec<SecurityCommand> {
    const MAX_COMMANDS: usize = 20;
    let mut kept = Vec::new();
    for command in commands {
        if kept.len() >= MAX_COMMANDS {
            break;
        }
        let id = command.id.trim();
        if !is_custom_command_id(id) || kept.iter().any(|saved: &SecurityCommand| saved.id == id) {
            continue;
        }
        let label = command.label.trim();
        let body = command.command.trim();
        if label.is_empty() || label.chars().count() > 80 {
            continue;
        }
        if body.is_empty()
            || body.chars().count() > 2000
            || body
                .chars()
                .any(|character| matches!(character, '\n' | '\r' | '\0'))
        {
            continue;
        }
        kept.push(SecurityCommand {
            id: id.to_string(),
            label: label.to_string(),
            command: body.to_string(),
        });
    }
    kept
}

fn is_custom_command_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("custom-") else {
        return false;
    };
    let parts: Vec<&str> = rest.split('-').collect();
    parts.len() == 5
        && parts[0].len() == 8
        && parts[1].len() == 4
        && parts[2].len() == 4
        && parts[3].len() == 4
        && parts[4].len() == 12
        && parts
            .iter()
            .all(|part| part.chars().all(|character| character.is_ascii_hexdigit()))
}

fn tidy_folder_ignore(value: &str) -> String {
    value.trim().replace("\r\n", "\n").replace('\r', "\n")
}

fn normalize_folder_ignore(value: &str) -> Result<String, String> {
    let normalized = tidy_folder_ignore(value);
    if normalized.len() > MAX_FOLDER_IGNORE_BYTES {
        return Err("Folder patterns are limited to 16 KB.".into());
    }
    Ok(normalized)
}

fn normalize_theme(value: &str) -> String {
    let value = value.trim();
    if THEMES.contains(&value) {
        value.to_string()
    } else {
        DEFAULT_THEME.to_string()
    }
}

fn normalize_editor(value: &str, custom: &[OpenInCommand]) -> String {
    let value = value.trim();
    if crate::editor::is_known_editor(value) || custom.iter().any(|command| command.id == value) {
        value.to_string()
    } else {
        crate::editor::DEFAULT_EDITOR.to_string()
    }
}

/// Built-in entries in their fixed order, then custom entries in the order they were added.
fn normalize_menu_editors(values: Vec<String>, custom: &[OpenInCommand]) -> Vec<String> {
    let chosen: Vec<String> = values
        .into_iter()
        .map(|value| value.trim().to_string())
        .collect();
    let is_chosen = |id: &str| chosen.iter().any(|item| item == id);
    crate::editor::editor_ids()
        .filter(|id| crate::editor::is_menu_choice(id) && is_chosen(id))
        .map(str::to_string)
        .chain(
            custom
                .iter()
                .filter(|command| is_chosen(&command.id))
                .map(|command| command.id.clone()),
        )
        .collect()
}

fn normalize_color_mode(value: &str) -> String {
    let value = value.trim();
    if COLOR_MODES.contains(&value) {
        value.to_string()
    } else {
        DEFAULT_COLOR_MODE.to_string()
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
        DEFAULT_ZOOM, FolderPlan, PortableFile, clamp_zoom, folder_plan, normalize_folder,
        same_folder, write_portable_file,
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
            br#"{"projects":[{"path":"\\\\server\\share\\repos\\"}],"fontZoom":130}"#,
        )
        .unwrap();

        let loaded: PortableFile = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.projects[0].path, r"\\server\share\repos");
        assert_eq!(loaded.font_zoom, 130);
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
        assert_eq!(loaded.default_editor, "default");
        assert_eq!(
            loaded.menu_editors,
            vec![
                "default".to_string(),
                "code".to_string(),
                "cursor".to_string()
            ]
        );
        assert_eq!(loaded.folder_ignore, "");
        assert_eq!(loaded.last_opened_repo, "");
        assert!(loaded.security_match_only);
        assert_eq!(loaded.security_severity, "low");
        assert!(loaded.security_disabled.is_empty());
        assert_eq!(loaded.security_script_dir, "");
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
        next.default_editor = "cursor".into();
        next.menu_editors = vec!["zed".into(), "nope".into(), "code".into(), "zed".into()];
        next.folder_ignore = "node_modules\n(^|[\\\\/])vendor$".into();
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
        assert_eq!(saved.default_editor, "cursor");
        assert_eq!(
            saved.menu_editors,
            vec!["code".to_string(), "zed".to_string()]
        );
        assert_eq!(saved.folder_ignore, "node_modules\n(^|[\\\\/])vendor$");
        assert_eq!(saved.last_opened_repo, r"\\server\share\repos\app");
        assert_eq!(saved.security_script_dir, "");

        let mut invalid = saved;
        invalid.theme = "nope".into();
        invalid.color_mode = "sepia".into();
        let normalized = invalid.normalize();
        assert_eq!(normalized.theme, "zinc");
        assert_eq!(normalized.color_mode, "dark");

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn security_values_fall_back_without_rejecting_the_file() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-security-settings-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, b"{}").unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.security_script_dir, "");
        assert!(loaded.security_match_only);
        assert_eq!(loaded.security_severity, "low");

        std::fs::write(&path, br#"{"securityScriptDir":""}"#).unwrap();
        let cleared = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(cleared.security_script_dir, "");

        std::fs::write(
            &path,
            br#"{"securityScriptDir":"D:\\scripts","securitySeverity":"nope","securityDisabled":["npm-audit","nope"],"securityMatchOnly":false}"#,
        )
        .unwrap();
        let saved = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(saved.security_script_dir, r"D:\scripts");
        assert_eq!(saved.security_severity, "low");
        assert_eq!(saved.security_disabled, vec!["npm-audit".to_string()]);
        assert!(!saved.security_match_only);
        write_portable_file(&path, &saved).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again, saved);

        std::fs::write(
            &path,
            br#"{"securityScriptDir":"D:\\scripts","securityCommands":[{"id":"nope","label":"A","command":"calc"},{"id":"custom-11111111-1111-1111-1111-111111111111","label":"Echo","command":"Write-Output hi"},{"id":"custom-22222222-2222-2222-2222-222222222222","label":"Bad","command":"a\nb"}]}"#,
        )
        .unwrap();
        let commands = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(commands.security_commands.len(), 1);
        assert_eq!(commands.security_commands[0].command, "Write-Output hi");

        std::fs::write(
            &path,
            br#"{"securityScriptDir":null,"securitySeverity":1,"securityMatchOnly":"yes","securityDisabled":"npm","securityCommands":{}}"#,
        )
        .unwrap();
        let loose = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loose.security_script_dir, "");
        assert_eq!(loose.security_severity, "low");
        assert!(loose.security_match_only);
        assert!(loose.security_disabled.is_empty());
        assert!(loose.security_commands.is_empty());

        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn open_in_entries_round_trip_and_old_files_still_load() {
        let directory = std::env::temp_dir().join(format!(
            "ce-ade-open-in-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("ce-ade.json");

        std::fs::write(&path, br#"{"defaultEditor":"cursor","menuEditors":["code"]}"#).unwrap();
        let old = super::read_portable_file(&path).unwrap().normalize();
        assert!(old.open_in_commands.is_empty());
        assert_eq!(old.default_editor, "cursor");
        assert_eq!(old.menu_editors, vec!["code".to_string()]);

        let custom = "custom-11111111-1111-1111-1111-111111111111";
        let missing = "custom-22222222-2222-2222-2222-222222222222";
        std::fs::write(
            &path,
            format!(
                r#"{{"defaultEditor":"{custom}","menuEditors":["{custom}","claude","{missing}","code"],"openInCommands":[{{"id":"{custom}","label":"WezTerm","command":"wezterm start --cwd {{path}}"}},{{"id":"nope","label":"A","command":"b"}}]}}"#
            ),
        )
        .unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded.open_in_commands.len(), 1);
        assert_eq!(loaded.default_editor, custom);
        assert_eq!(
            loaded.menu_editors,
            vec!["code".to_string(), "claude".to_string(), custom.to_string()]
        );
        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again, loaded);

        let mut agent_default = again;
        agent_default.default_editor = "claude".into();
        assert_eq!(agent_default.normalize().default_editor, "default");

        std::fs::write(&path, br#"{"openInCommands":{},"menuEditors":[1],"defaultEditor":2}"#)
            .unwrap();
        let loose = super::read_portable_file(&path).unwrap().normalize();
        assert!(loose.open_in_commands.is_empty());
        assert_eq!(loose.default_editor, "default");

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
    fn an_empty_file_loads_every_default_and_unknown_keys_are_ignored() {
        let directory = temp_folder("empty");
        let path = directory.join("ce-ade.json");
        std::fs::write(&path, br#"{"someFutureKey":{"x":1},"rootPaths":["C:\\old"]}"#).unwrap();
        let loaded = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(loaded, PortableFile::default());

        write_portable_file(&path, &loaded).unwrap();
        let again = super::read_portable_file(&path).unwrap().normalize();
        assert_eq!(again, loaded);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_folder_with_only_a_ce_git_file_is_not_read() {
        let directory = temp_folder("no-ce-git");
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
        assert_eq!(loaded.agents.permission_mode, "approve-reads");
        assert_eq!(loaded.agents.timeout_secs, 24 * 60 * 60);
        assert_eq!(loaded.agents.custom_agents.len(), 1);
        assert_eq!(loaded.agents.custom_agents[0].label, "mine");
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
    fn workspace_state_round_trips_and_rejects_non_objects() {
        let directory = temp_folder("state");
        let path = directory.join("state").join("workspace-state.json");
        assert_eq!(super::read_state_file(&path).unwrap(), serde_json::json!({}));
        let value = serde_json::json!({"activeProject":"p1","tabs":["a.ts"]});
        super::write_state_file(&path, &value).unwrap();
        assert_eq!(super::read_state_file(&path).unwrap(), value);
        assert!(super::write_state_file(&path, &serde_json::json!([1])).is_err());
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(super::read_state_file(&path).unwrap(), serde_json::json!({}));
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
}
