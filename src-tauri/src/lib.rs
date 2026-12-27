mod agent_cli;
mod agent_permissions;
mod agent_plans;
mod agent_questions;
mod code_graph;
mod codemode;
pub use codemode::headless as code_mode_headless;
mod agent_questions_mcp;
mod agent_ignore;
mod ignore_files;
mod agent_models;
mod agent_rules;
mod agents;
mod agent_cache;
mod agent_runtime;
mod ai;
mod ai_chat;
mod decision_models;
mod chat_mode;
mod all_projects;
mod app_settings;
mod settings_backup;
mod app_storage;
mod local_config;
mod agent_transcripts;
mod batch;
mod browser;
mod browser_devtools;
mod browser_viewport;
mod browser_mcp;
mod cli;
mod computer;
mod computer_mcp;
mod daemon;
mod dev_feedback;
mod editor;
mod files;
mod fs_edit;
mod git;
mod imports;
mod index;
mod suggestion_ignore;
mod explorer_ignore;
mod mention_match;
mod lsp;
mod lsp_client;
mod mcp_discover;
mod mcp_stdio;
mod swarm_reader;
mod project_reader;
mod project_ade;
mod project_identity;
#[cfg(all(test, windows))]
mod project_relink_test;
mod skill_market;
mod plugins;
mod skills;
mod task_bridge;
mod tasks_mcp;
mod tasks;
mod terminal;
mod update;
mod usage;
mod provider_usage;
mod validation;
mod vault;
mod watcher;
mod workspace_discovery;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Emitter, Manager};

use dev_feedback::{dev_feedback_probe, dev_feedback_push};

pub use agent_questions::MCP_FLAG as QUESTION_MCP_FLAG;
pub use agent_questions_mcp::serve as serve_question_mcp;
pub use project_reader::{MCP_FLAG as PROJECT_READER_FLAG, serve as serve_project_reader};
pub use swarm_reader::{MCP_FLAG as SWARM_READER_FLAG, serve as serve_swarm_reader};
pub use tasks_mcp::{MCP_FLAG as TASKS_MCP_FLAG, serve as serve_tasks_mcp};
pub use vault::{MCP_FLAG as VAULT_MCP_FLAG, serve as serve_vault_mcp};
pub use browser::MCP_FLAG as BROWSER_MCP_FLAG;
pub use browser_mcp::serve as serve_browser_mcp;
pub use computer::MCP_FLAG as COMPUTER_MCP_FLAG;
pub use computer_mcp::serve as serve_computer_mcp;

/// Runs this process as the daemon or one of its MCP helpers. False for a normal start.
pub fn headless() -> bool {
    if code_mode_headless() {
        return true;
    }
    if daemon_headless() {
        return true;
    }
    let has = |flag: &str| std::env::args().any(|arg| arg == flag);
    if has(SWARM_READER_FLAG) {
        serve_swarm_reader();
        return true;
    }
    if has(PROJECT_READER_FLAG) {
        serve_project_reader();
        return true;
    }
    if has(VAULT_MCP_FLAG) {
        serve_vault_mcp();
        return true;
    }
    if has(TASKS_MCP_FLAG) {
        serve_tasks_mcp();
        return true;
    }
    if has(BROWSER_MCP_FLAG) {
        serve_browser_mcp();
        return true;
    }
    if has(COMPUTER_MCP_FLAG) {
        serve_computer_mcp();
        return true;
    }
    if has(QUESTION_MCP_FLAG) {
        serve_question_mcp();
        return true;
    }
    false
}

/// Runs this process as the agents' daemon, or as one of its helpers. False for a normal start.
fn daemon_headless() -> bool {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    let has = |flag: &str| args.iter().any(|arg| arg == flag);
    #[cfg(debug_assertions)]
    if has(daemon::fake::FLAG) {
        daemon::fake::provider();
        return true;
    }
    #[cfg(debug_assertions)]
    if has(agent_cli::VERSIONS_FLAG) {
        agent_cli::print_versions(agents::PROVIDERS);
        return true;
    }
    if let Some(at) = args.iter().position(|arg| arg == agents::GROK_HOOK_FLAG) {
        agents::grok_hook(args.get(at + 1).map(Path::new));
        return true;
    }
    let launch = has(daemon::launch::LAUNCH_FLAG);
    if !launch && !has(daemon::FLAG) {
        return false;
    }
    let home = args.iter().position(|arg| arg == daemon::HOME_FLAG).and_then(|at| args.get(at + 1)).map(PathBuf::from);
    let Some(home) = home.filter(|home| home.is_absolute()) else { return true };
    let result = if launch { daemon::launch::relay(&home) } else { run_daemon(home.clone()) };
    if let Err(error) = result {
        // Nobody reads this process's output.
        let _ = std::fs::write(home.join("daemon-error.txt"), error);
    }
    true
}

fn run_daemon(home: PathBuf) -> Result<(), String> {
    use std::time::Duration;
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    // The folder of an installed copy is named after the build that it was copied from.
    let build = exe.parent().and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    #[cfg(debug_assertions)]
    if let Ok(idle) = std::env::var("CE_ADE_DAEMON_FAKE") {
        let idle_daemon = Duration::from_millis(idle.parse().unwrap_or(60_000));
        let limits = daemon::server::Limits { idle_agent: Duration::from_secs(60), idle_daemon };
        return daemon::server::serve(home, build, Arc::new(daemon::fake::FakeHost), limits);
    }
    let limits = daemon::server::Limits { idle_agent: Duration::from_secs(15 * 60), idle_daemon: Duration::from_secs(60) };
    let host = Arc::new(agents::host::AppHost::new(&home));
    daemon::server::serve(home, build, host, limits)
}

/// Library tests copy this harness to host `--daemon` and the rewritten MCP helpers.
/// The harness has no `main`, so those flags are handled before tests start.
#[cfg(all(test, windows))]
mod test_daemon_boot {
    #[used]
    #[unsafe(link_section = ".CRT$XCU")]
    static BOOT: unsafe extern "C" fn() = boot;

    unsafe extern "C" fn boot() {
        if crate::headless() {
            std::process::exit(0);
        }
    }
}

use batch::CommitRequest;
use git::{RepoDiff, RepoStatus, TreeNode, refresh_status, repo_diff as read_repo_diff, status_of};

#[tauri::command]
fn git_available() -> bool {
    git::git_available()
}

#[tauri::command]
fn git_settings() -> Result<git::GitSettings, String> {
    git::read_git_settings()
}

#[tauri::command]
fn save_git_settings(
    name: String,
    email: String,
    default_branch: String,
    autocrlf: String,
) -> Result<(), String> {
    git::save_git_settings(name, email, default_branch, autocrlf)
}

#[tauri::command]
async fn git_sign_in(username: String) -> Result<git::GitSettings, String> {
    git::forget_cached_auth();
    tauri::async_runtime::spawn_blocking(move || git::git_sign_in(username))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn git_sign_out(account: String) -> Result<git::GitSettings, String> {
    git::forget_cached_auth();
    git::git_sign_out(account)
}

#[tauri::command]
fn git_cancel_sign_in() {
    git::git_cancel_sign_in();
}

#[tauri::command]
async fn app_settings(app: tauri::AppHandle) -> Result<app_settings::AppSettings, String> {
    blocking(move||app_settings::app_settings(&app)).await
}

#[tauri::command]
async fn save_app_settings(
    app: tauri::AppHandle,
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
) -> Result<app_settings::AppSettings, String> {
    blocking(move|| {
    let previous_folder = app_settings::settings_folder(&app)?;
    let saved = app_settings::save_app_settings(
        &app,
        settings_folder,
        font_zoom,
        base_font_size,
        theme,
        color_mode,
        toolbar_labels,
        folder_color_background,
        folder_color_background_unique,
        folder_font_color,
        folder_font_color_unique,
        folder_indicator,
        projects_row_height,
        projects_padding,
        projects_bottom_padding,
        projects_text_size,
        explorer_row_height,
        explorer_padding,
        explorer_text_size,
        search_row_height,
        search_spacing,
        search_text_size,
        skills_row_height,
        skills_header_size,
        skills_description_size,
        terminal_font_size,
        terminal_line_height,
        status_bar_text_size,
        status_bar_group_gap,
        status_bar_task_gap,
        chat_text_size,
        chat_line_height,
        chat_message_gap,
        chat_width,
        selected_prompt,
        prompts,
    )?;
    if saved.settings_folder != previous_folder {
        ai_chat::unwatch();
        agent_transcripts::unwatch();
        let _ = app.emit("chat-mode-changed", ());
        index::invalidate_all();
        let _ = app.emit("index-ignore-changed", ());
    }
    Ok(saved)
    }).await
}

#[tauri::command]
async fn app_release() -> Result<update::AppRelease, String> {
    update::app_release().await
}

#[tauri::command]
fn app_executable() -> Result<String, String> {
    let path = std::env::current_exe()
        .map_err(|error| format!("Couldn't find this application: {error}"))?;
    Ok(files::display_path(&path).display().to_string())
}

#[tauri::command]
fn theme_css(app: tauri::AppHandle) -> Result<String, String> {
    app_settings::theme_css(&app)
}

#[tauri::command]
fn preview_app_settings(settings_folder: String) -> Result<app_settings::AppSettings, String> {
    app_settings::preview_app_settings(settings_folder)
}

#[tauri::command]
fn patch_app_settings(
    app: tauri::AppHandle,
    patch: app_settings::AppSettingsPatch,
) -> Result<(), String> {
    app_settings::patch_app_settings(&app, patch)?;
    Ok(())
}

#[tauri::command]
async fn workspace_state() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(app_settings::read_workspace_state)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_workspace_state(state: serde_json::Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app_settings::write_workspace_state(state))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn standalone_document(path: String, change: Option<cli::DocumentChange>) -> Result<cli::Document, String> {
    spawn_git(move || cli::document(&path, change)).await?
}

#[tauri::command]
fn take_cli_open(window: tauri::Webview) -> Vec<cli::CliOpen> {
    cli::take(window.label())
}

mod windows;
mod window_identity;
mod window_registry;

fn reveal_main(window: &tauri::Window) -> tauri::Result<()> {
    window.show()?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
fn openai_configured(app: tauri::AppHandle) -> bool {
    ai::openai_configured(&app)
}

#[tauri::command]
fn ai_settings(app: tauri::AppHandle) -> ai::AiSettings {
    ai::ai_settings(&app)
}

#[tauri::command]
fn save_ai_settings(
    app: tauri::AppHandle,
    agent: String,
    prompts: Vec<String>,
) -> Result<(), String> {
    ai::save_ai_settings(&app, agent, prompts)
}

#[tauri::command]
async fn list_agent_models(refresh: bool) -> Result<Vec<agent_models::AgentModelGroup>, String> {
    agent_models::list_agent_models(refresh).await
}

#[tauri::command]
async fn agent_advertised_models(
    app: tauri::AppHandle,
) -> Result<Vec<agents::SessionModelCatalog>, String> {
    blocking(move || load_advertised_models(&app)).await
}

fn load_advertised_models(app: &tauri::AppHandle) -> Result<Vec<agents::SessionModelCatalog>, String> {
    let mut names: Vec<String> = agents::BUILTIN_AGENTS
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    if let Ok(settings) = crate::app_settings::app_settings(app) {
        for agent in settings.agents.custom_agents {
            let name = agent.name.trim();
            if !name.is_empty() && !names.iter().any(|item| item.eq_ignore_ascii_case(name)) {
                names.push(name.to_string());
            }
        }
    }
    Ok(agents::advertised_session_models(&names))
}

#[tauri::command]
async fn probe_agent_models(agent: String) -> Result<agents::SessionModelCatalog, String> {
    tauri::async_runtime::spawn_blocking(move || agents::probe_agent_models(&agent))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn agent_cli_versions(
    refresh: bool,
    offline: Option<bool>,
) -> Result<Vec<agent_cli::AgentCliStatus>, String> {
    agent_cli::agent_cli_versions(refresh, offline).await
}

#[tauri::command]
async fn agent_cli_auth(agent: String) -> Result<agent_cli::AgentCliAuth, String> {
    agent_cli::agent_cli_auth(agent).await
}

#[tauri::command]
async fn update_agent_cli(agent: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent_cli::update_agent_cli(agent))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_openai_models(
    app: tauri::AppHandle,
    key: String,
    include: String,
) -> Result<Vec<ai::OpenAiModel>, String> {
    ai::list_openai_models(app, key, include).await
}

#[tauri::command]
fn ai_chat_status(app: tauri::AppHandle) -> Result<ai_chat::AiChatStatus, String> {
    ai_chat::status(&app)
}

#[tauri::command]
fn save_ai_chat_key(provider: String, key: String) -> Result<(), String> {
    ai_chat::save_key(&provider, &key)
}

#[tauri::command]
fn clear_ai_chat_key(provider: String) -> Result<(), String> {
    ai_chat::clear_key(&provider)
}

#[tauri::command]
async fn ai_chat_models(app: tauri::AppHandle, provider: Option<String>) -> Result<Vec<ai_chat::AiChatModel>, String> {
    ai_chat::list_models(app, provider).await
}

#[tauri::command]
fn ai_chat_gateway_key() -> Result<String, String> {
    ai_chat::gateway_key()
}

#[tauri::command]
async fn ai_chat_gateway_start(
    app: tauri::AppHandle,
    request: ai_chat::GatewayFetchRequest,
) -> Result<ai_chat::GatewayFetchStart, String> {
    ai_chat::gateway_start(app, request).await
}

#[tauri::command]
fn ai_chat_gateway_abort(id: String) -> Result<(), String> {
    ai_chat::gateway_abort(&id);
    Ok(())
}

#[tauri::command]
async fn ai_chat_send(
    window: tauri::Webview,
    app: tauri::AppHandle,
    request: ai_chat::AiChatSend,
) -> Result<ai_chat::AiChatPrepared, String> {
    let folder = request.chat_folder.clone();
    let existing = (!request.conversation_id.is_empty())
        .then(|| windows::chat(&window, &folder, &request.conversation_id)).transpose()?;
    let prepared = ai_chat::send(app, request).await?;
    let write = match existing {
        Some(write) => write,
        None => windows::chat(&window, &folder, &prepared.conversation.id)?,
    };
    write.pin(prepared.turn_id.clone());
    Ok(prepared)
}

#[tauri::command]
async fn ai_chat_complete(window: tauri::Webview, app: tauri::AppHandle, request: ai_chat::AiChatComplete) -> Result<(), String> {
    let _write = windows::finish(&window, &request.turn_id)?;
    tauri::async_runtime::spawn_blocking(move || ai_chat::complete(&app, request))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn ai_chat_cancel(window: tauri::Webview, turn_id: String) -> Result<(), String> {
    windows::verify_chat(window.label(), &turn_id)?;
    ai_chat::cancel(&turn_id)
}

#[tauri::command]
async fn ai_chat_list(app: tauri::AppHandle,chat_folder: Option<String>, project: String) -> Result<Vec<ai_chat::AiChatSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || ai_chat::list(&app, chat_folder.as_deref(), &project))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ai_chat_load(app: tauri::AppHandle,chat_folder: Option<String>, id: String) -> Result<ai_chat::AiChatConversation, String> {
    tauri::async_runtime::spawn_blocking(move || ai_chat::load(&app, chat_folder.as_deref(), &id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ai_chat_save(
    window: tauri::Webview,
    app: tauri::AppHandle,
    chat_folder: Option<String>,
    conversation: ai_chat::AiChatConversation,
) -> Result<ai_chat::AiChatConversation, String> {
    let _write = windows::chat(&window, &chat_folder, &conversation.id)?;
    tauri::async_runtime::spawn_blocking(move || ai_chat::save(&app, chat_folder.as_deref(), conversation))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ai_chat_delete(window: tauri::Webview, app: tauri::AppHandle,chat_folder: Option<String>, id: String) -> Result<(), String> {
    let _write = windows::chat(&window, &chat_folder, &id)?;
    tauri::async_runtime::spawn_blocking(move || ai_chat::delete(&app, chat_folder.as_deref(), &id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ai_chat_rename(
    window: tauri::Webview,
    app: tauri::AppHandle,
    chat_folder: Option<String>,
    id: String,
    title: String,
) -> Result<ai_chat::AiChatConversation, String> {
    let _write = windows::chat(&window, &chat_folder, &id)?;
    tauri::async_runtime::spawn_blocking(move || ai_chat::rename(&app, chat_folder.as_deref(), &id, &title))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn ai_chat_mark_read(app: tauri::AppHandle,chat_folder: Option<String>, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ai_chat::mark_read(&app, chat_folder.as_deref(), &id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn discover_repos(root: String) -> Result<TreeNode, String> {
    // Synchronous commands run on the WebView UI thread. A click while that
    // thread is inside a scan crashes the window, so this stays off-thread.
    spawn_git(move || git::discover(Path::new(&root))).await?
}

#[tauri::command]
async fn repo_statuses(paths: Vec<String>, fetch: Option<bool>) -> Result<Vec<RepoStatus>, String> {
    let fetch = fetch.unwrap_or(false);
    spawn_git(move || repo_statuses_blocking(paths, fetch)).await
}

#[tauri::command]
async fn review_files(path: String) -> Result<Vec<git::review::Entry>,String> {
    spawn_git(move || git::review::list(Path::new(&path))).await?
}

#[tauri::command]
async fn review_pair(repo:String, scope:String, path:String, previous_path:Option<String>, status:String) -> Result<git::review::Pair,String> {
    spawn_git(move || git::review::pair(Path::new(&repo), &scope, &path, previous_path.as_deref(), &status)).await?
}

#[tauri::command]
async fn repo_diff(path: String) -> Result<RepoDiff, String> {
    spawn_git(move || read_repo_diff(Path::new(&path))).await?
}

#[tauri::command]
async fn file_diff(path: String, file: git::FileChange) -> Result<git::FilePatch, String> {
    spawn_git(move || git::file_diff(Path::new(&path), &file)).await?
}

#[tauri::command]
async fn repo_graph(path: String, limit: u32) -> Result<git::RepoGraph, String> {
    spawn_git(move || git::repo_graph(Path::new(&path), limit)).await?
}

#[tauri::command]
async fn file_history(file: String, limit: u32) -> Result<Vec<git::FileCommit>, String> {
    spawn_git(move || git::file_history(Path::new(&file), limit)).await?
}

#[tauri::command]
async fn file_commit_patch(file: String, hash: String, path: String) -> Result<String, String> {
    spawn_git(move || git::file_commit_patch(Path::new(&file), &hash, &path)).await?
}

#[tauri::command]
async fn vault_index_update(app: tauri::AppHandle, root: String, paths: Option<Vec<String>>) -> Result<usize, String> {
    blocking(move || vault::update_index(&app, &root, paths)).await
}

#[tauri::command]
async fn vault_search(app: tauri::AppHandle, root: String, query: String, current: Option<String>, limit: usize) -> Result<Vec<vault::Hit>, String> {
    blocking(move || vault::search(&app, &root, &query, current.as_deref(), limit.clamp(1, 500))).await
}

#[tauri::command]
async fn vault_run_begin(root: String, id: String, label: String, chat: Option<String>) -> Result<(), String> {
    blocking(move || vault::begin(&root, &id, &label, chat)).await
}

#[tauri::command]
async fn vault_run_finish(root: String, id: String, late: bool) -> Result<Option<vault::Run>, String> {
    blocking(move || vault::finish(&root, &id, late)).await
}

#[tauri::command]
async fn vault_run_mark(root: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || vault::mark(&root, &paths)).await
}

#[tauri::command]
async fn vault_run_undo(root: String, id: String, paths: Option<Vec<String>>) -> Result<vault::Undone, String> {
    blocking(move || vault::undo(&root, &id, paths.as_deref())).await
}

#[tauri::command]
async fn vault_run_list(root: String) -> Result<Vec<vault::Run>, String> {
    blocking(move || vault::list(&root)).await
}

#[tauri::command]
async fn vault_run_text(root: String, id: String, path: String) -> Result<vault::FileText, String> {
    blocking(move || vault::text(&root, &id, &path)).await
}

#[tauri::command]
async fn vault_run_apply(root: String, id: String, label: String, changes: Vec<vault::Change>) -> Result<vault::Run, String> {
    blocking(move || vault::apply(&root, &id, &label, changes)).await
}

#[tauri::command]
async fn knowledge_complete(root: String, turn_id: String, agent: String, model: Option<String>, prompt: String, timeout_secs: u32) -> Result<String, String> {
    blocking(move || agents::writing_completion(&root, &agent, model, &turn_id, prompt, timeout_secs)).await
}

#[tauri::command]
async fn knowledge_cancel(app: tauri::AppHandle, root: String, agent: String, turn_id: String) -> Result<(), String> {
    blocking(move || agents::cancel_writing(&app, &root, &agent, &turn_id)).await
}

#[tauri::command]
async fn commit_diff(path: String, hash: String) -> Result<git::CommitDiff, String> {
    spawn_git(move || git::commit_diff(Path::new(&path), &hash)).await?
}

#[tauri::command]
async fn list_branches(repo: String) -> Result<Vec<git::RepoBranch>, String> {
    spawn_git(move || git::list_branches(Path::new(&repo))).await?
}

#[tauri::command]
async fn checkout_branch(repo: String, name: String) -> Result<(), String> {
    spawn_git(move || git::checkout_branch(Path::new(&repo), &name)).await?
}

#[tauri::command]
async fn create_branch(repo: String, name: String) -> Result<(), String> {
    spawn_git(move || git::create_branch(Path::new(&repo), &name)).await?
}

#[tauri::command]
async fn delete_branch(
    repo: String,
    name: String,
    force: bool,
    remote: bool,
) -> Result<git::BranchDeletion, String> {
    spawn_git(move || git::delete_branch(Path::new(&repo), &name, force, remote)).await?
}

async fn spawn_git<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())
}

fn status_concurrency(count: usize) -> usize {
    let cpus = std::thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(4);
    cpus.clamp(2, 6).min(count.max(1))
}

fn repo_statuses_blocking(paths: Vec<String>, fetch: bool) -> Vec<RepoStatus> {
    let width = status_concurrency(paths.len());
    std::thread::scope(|scope| {
        let mut statuses = Vec::with_capacity(paths.len());
        for chunk in paths.chunks(width) {
            let handles: Vec<_> = chunk
                .iter()
                .map(|path| {
                    let path = path.clone();
                    scope.spawn(move || {
                        if fetch {
                            refresh_status(Path::new(&path))
                        } else {
                            status_of(Path::new(&path))
                        }
                    })
                })
                .collect();
            for handle in handles {
                if let Ok(status) = handle.join() {
                    statuses.push(status);
                }
            }
        }
        statuses
    })
}

#[tauri::command]
async fn search_repos(
    paths: Vec<String>,
    query: String,
    match_case: bool,
    regex: bool,
    whole_word: bool,
    glob: String,
) -> Result<Vec<git::RepoSearchResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git::search_repos(paths, query, match_case, regex, whole_word, glob)
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn generate_commit_message(
    app: tauri::AppHandle,
    path: String,
    prompt: String,
) -> Result<ai::GeneratedCommit, String> {
    ai::generate_commit_message(app, path, prompt).await
}

#[tauri::command]
async fn batch_pull(app: tauri::AppHandle, paths: Vec<String>) -> Vec<batch::BatchProgress> {
    batch::batch_pull(app, paths).await
}

#[tauri::command]
async fn batch_push(app: tauri::AppHandle, paths: Vec<String>) -> Vec<batch::BatchProgress> {
    batch::batch_push(app, paths).await
}

#[tauri::command]
async fn batch_commit(
    app: tauri::AppHandle,
    commits: Vec<CommitRequest>,
) -> Vec<batch::BatchProgress> {
    batch::batch_commit(app, commits).await
}

#[tauri::command]
async fn publish_repo(
    app: tauri::AppHandle,
    path: String,
    options: git::PublishOptions,
) -> Result<(), String> {
    batch::run_publish(app, path, options).await
}

#[tauri::command]
async fn publish_gist(
    app: tauri::AppHandle,
    path: String,
    options: git::GistPublishOptions,
) -> Result<(), String> {
    batch::run_publish_gist(app, path, options).await
}

#[tauri::command]
fn init_repo(path: String) -> Result<(), String> {
    git::init_repo(Path::new(&path))
}

#[tauri::command]
async fn create_project(parent: String, name: String) -> Result<String, String> {
    let created = tauri::async_runtime::spawn_blocking(move || {
        git::create_project(Path::new(&parent), &name)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(created.to_string_lossy().into_owned())
}

#[tauri::command]
async fn clone_repo(url: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::clone_repo(&url, Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_github_repos(account: String) -> Result<git::GithubRepos, String> {
    let prepared =
        tauri::async_runtime::spawn_blocking(move || git::prepare_github_repos(&account))
            .await
            .map_err(|error| error.to_string())??;
    let (repos, truncated) = match prepared.token {
        Some(token) => git::fetch_github_repos(&token).await?,
        None => (Vec::new(), false),
    };
    let account = prepared.account.clone();
    let repos = repos
        .into_iter()
        .map(|mut repo| {
            repo.url = git::clone_url_for_account(&repo.url, &account);
            repo
        })
        .collect();
    Ok(git::GithubRepos {
        accounts: prepared.accounts,
        account: prepared.account,
        repos,
        truncated,
        notice: prepared.notice,
    })
}

#[tauri::command]
async fn list_github_gists(account: String) -> Result<git::GithubGists, String> {
    let prepared =
        tauri::async_runtime::spawn_blocking(move || git::prepare_github_repos(&account))
            .await
            .map_err(|error| error.to_string())??;
    let (gists, truncated) = match prepared.token {
        Some(token) => git::fetch_github_gists(&token).await?,
        None => (Vec::new(), false),
    };
    let account = prepared.account.clone();
    let gists = gists
        .into_iter()
        .map(|mut gist| {
            gist.url = git::clone_url_for_account(&gist.url, &account);
            gist
        })
        .collect();
    Ok(git::GithubGists {
        accounts: prepared.accounts,
        account: prepared.account,
        gists,
        truncated,
        notice: prepared.notice,
    })
}

#[tauri::command]
async fn list_github_issues(path: String) -> Result<git::GithubIssueList, String> {
    git::list_github_issues(path).await
}

#[tauri::command]
async fn list_pull_requests(
    path: String,
    state: String,
    filter: String,
) -> Result<git::PullRequestList, String> {
    git::list_pull_requests(path, state, filter).await
}

#[tauri::command]
async fn pull_request_detail(path: String, number: u64) -> Result<git::PullRequestDetail, String> {
    git::pull_request_detail(path, number).await
}

#[tauri::command]
async fn pull_request_counts(paths: Vec<String>) -> Result<Vec<git::PullRequestCounts>, String> {
    Ok(git::pull_request_counts(paths).await)
}

#[tauri::command]
async fn create_pull_request(
    path: String,
    request: git::CreatePullRequestRequest,
) -> Result<git::CreatedPullRequest, String> {
    git::create_pull_request(path, request).await
}

#[tauri::command]
async fn merge_pull_request(
    path: String,
    request: git::MergePullRequestRequest,
) -> Result<String, String> {
    git::merge_pull_request(path, request).await
}

#[tauri::command]
async fn review_pull_request(
    path: String,
    number: u64,
    event: String,
    body: String,
) -> Result<String, String> {
    git::review_pull_request(path, number, event, body).await
}

#[tauri::command]
async fn comment_pull_request(path: String, number: u64, body: String) -> Result<String, String> {
    git::comment_pull_request(path, number, body).await
}

#[tauri::command]
async fn update_pull_request(
    path: String,
    request: git::UpdatePullRequestRequest,
) -> Result<String, String> {
    git::update_pull_request(path, request).await
}

#[tauri::command]
async fn set_pull_request_draft(path: String, number: u64, draft: bool) -> Result<String, String> {
    git::set_pull_request_draft(path, number, draft).await
}

#[tauri::command]
async fn checkout_pull_request(path: String, number: u64) -> Result<String, String> {
    git::checkout_pull_request(path, number).await
}

#[tauri::command]
async fn generate_pull_request_description(
    app: tauri::AppHandle,
    path: String,
    base: String,
    prompt: String,
) -> Result<ai::GeneratedCommit, String> {
    ai::generate_pull_request_description(app, path, base, prompt).await
}

#[tauri::command]
async fn open_github_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || files::open_github_url(&url))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_in_editor(path: String, editor: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::editor::open_in_editor(Path::new(&path), &editor, None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn drag_folder(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
) -> Result<(), String> {
    let folder = std::path::PathBuf::from(path);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("The folder must be an existing absolute path".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        #[cfg(target_os = "linux")]
        let raw_window = window.gtk_window();
        #[cfg(not(target_os = "linux"))]
        let raw_window = tauri::Result::Ok(window);
        let result = raw_window.map_err(|e| e.to_string()).and_then(|window| {
            drag::start_drag(
                &window,
                drag::DragItem::Files(vec![folder]),
                drag::Image::Raw(include_bytes!("../icons/icon.png").to_vec()),
                |_, _| {},
                drag::Options {
                    mode: drag::DragMode::Copy,
                    ..Default::default()
                },
            )
            .map_err(|e| e.to_string())
        });
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_merge_in_editor(path: String, editor: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = PathBuf::from(&path);
        let files = git::conflict_files(&repo)
            .into_iter()
            .map(|relative| repo.join(relative))
            .filter(|file| file.is_file())
            .take(12)
            .collect::<Vec<_>>();
        crate::editor::open_in_editor_with_files(&repo, &files, &editor, None)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn finish_merge(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::continue_merge(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn abort_merge(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::abort_merge(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn delete_path(root: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::delete_folder(Path::new(&root), Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_stashes(repo: String) -> Result<Vec<git::StashEntry>, String> {
    spawn_git(move || git::list_stashes(Path::new(&repo))).await?
}

#[tauri::command]
async fn stash_paths(repo: String, paths: Vec<String>, message: String) -> Result<(), String> {
    spawn_git(move || git::stash_paths(Path::new(&repo), &paths, &message)).await?
}

#[tauri::command]
async fn show_stash(repo: String, id: String) -> Result<git::StashPatch, String> {
    spawn_git(move || git::show_stash(Path::new(&repo), &id)).await?
}

#[tauri::command]
async fn apply_stash(repo: String, id: String, pop: bool) -> Result<(), String> {
    spawn_git(move || git::apply_stash(Path::new(&repo), &id, pop)).await?
}

#[tauri::command]
async fn drop_stash(repo: String, id: String) -> Result<(), String> {
    spawn_git(move || git::drop_stash(Path::new(&repo), &id)).await?
}

#[tauri::command]
async fn stash_files(repo: String, id: String) -> Result<Vec<git::StashFile>, String> {
    spawn_git(move || git::stash_files(Path::new(&repo), &id)).await?
}

#[tauri::command]
async fn stash_file_sides(
    repo: String,
    id: String,
    path: String,
) -> Result<git::StashFileView, String> {
    spawn_git(move || git::stash_file_sides(Path::new(&repo), &id, &path)).await?
}

#[tauri::command]
async fn keep_stash_file(
    repo: String,
    id: String,
    path: String,
    source: String,
) -> Result<(), String> {
    spawn_git(move || git::keep_stash_file(Path::new(&repo), &id, &path, &source)).await?
}

#[tauri::command]
async fn discard_change(repo: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::discard_change(Path::new(&repo), &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn restore_commit(
    repo: String,
    hash: String,
    paths: Option<Vec<String>>,
) -> Result<(), String> {
    spawn_git(move || git::restore_commit(Path::new(&repo), &hash, paths.as_deref())).await?
}

#[tauri::command]
async fn discard_changes(repo: String, paths: Vec<String>) -> Result<(), String> {
    spawn_git(move || git::discard_changes(Path::new(&repo), &paths)).await?
}

#[tauri::command]
async fn restore_all_stashes(repo: String) -> Result<git::BulkStashResult, String> {
    spawn_git(move || git::restore_all_stashes(Path::new(&repo))).await?
}

#[tauri::command]
async fn drop_all_stashes(repo: String) -> Result<git::BulkStashResult, String> {
    spawn_git(move || git::drop_all_stashes(Path::new(&repo))).await?
}

#[tauri::command]
async fn last_commit(repo: String) -> Result<Option<git::LastCommit>, String> {
    spawn_git(move || git::last_commit(Path::new(&repo))).await?
}

#[tauri::command]
async fn go_back_preview(repo: String, hash: String) -> Result<git::GoBackPreview, String> {
    spawn_git(move || git::go_back_preview(Path::new(&repo), &hash)).await?
}

#[tauri::command]
async fn go_to_commit(
    repo: String,
    hash: String,
    dirty: Option<String>,
    update_remote: Option<bool>,
) -> Result<String, String> {
    spawn_git(move || {
        git::go_to_commit(
            Path::new(&repo),
            &hash,
            dirty.as_deref(),
            update_remote.unwrap_or(false),
        )
    })
    .await?
}

#[tauri::command]
async fn match_remote(repo: String, dirty: Option<String>) -> Result<String, String> {
    spawn_git(move || git::match_remote(Path::new(&repo), dirty.as_deref())).await?
}

#[tauri::command]
async fn uncommit_last(repo: String) -> Result<String, String> {
    spawn_git(move || git::uncommit_last(Path::new(&repo))).await?
}

#[tauri::command]
async fn amend_commit(repo: String, message: String) -> Result<String, String> {
    spawn_git(move || git::amend_commit(Path::new(&repo), &message)).await?
}

#[tauri::command]
async fn branch_from_commit(repo: String, name: String, hash: String) -> Result<String, String> {
    spawn_git(move || git::branch_from_commit(Path::new(&repo), &name, &hash)).await?
}

#[tauri::command]
async fn cherry_pick(repo: String, hash: String) -> Result<String, String> {
    spawn_git(move || git::cherry_pick(Path::new(&repo), &hash)).await?
}

#[tauri::command]
async fn last_undo(repo: String) -> Result<Option<git::UndoSummary>, String> {
    spawn_git(move || git::last_undo(Path::new(&repo))).await?
}

#[tauri::command]
async fn undo_last_action(repo: String) -> Result<String, String> {
    spawn_git(move || git::undo_last_action(Path::new(&repo))).await?
}

#[tauri::command]
async fn ignore_change(repo: String, kind: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::ignore_change(Path::new(&repo), &kind, &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_in_terminal(path: String, command: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::open_in_terminal(Path::new(&path), command.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn reveal_in_explorer(path: String, open_folder: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if open_folder.unwrap_or_default() {
            files::open_folder(Path::new(&path))
        } else {
            files::reveal_path(Path::new(&path))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn reveal_change(repo: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let full = fs_edit::project_file(Path::new(&repo), &path)?;
        files::reveal_path(&full)
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn head_file(
    repo: String,
    path: String,
    previous_path: Option<String>,
) -> Result<git::HeadFile, String> {
    spawn_git(move || git::head_file(Path::new(&repo), &path, previous_path.as_deref())).await?
}

#[tauri::command]
async fn read_text_file(project: String, path: String) -> Result<fs_edit::TextFile, String> {
    blocking(move || fs_edit::read_text_file(Path::new(&project), &path)).await
}

#[tauri::command]
async fn read_approval_script(path: String) -> Result<fs_edit::TextFile, String> {
    blocking(move || fs_edit::read_approval_script(&path)).await
}

#[tauri::command]
async fn write_text_file(
    project: String,
    path: String,
    text: String,
    encoding: String,
    eol: String,
    expected_mtime_ms: Option<u64>,
) -> Result<fs_edit::WriteResult, String> {
    blocking(move || {
        fs_edit::write_text_file(
            Path::new(&project),
            &path,
            &text,
            &encoding,
            &eol,
            expected_mtime_ms,
        )
    })
    .await
}

#[tauri::command]
async fn read_binary_file(project: String, path: String) -> Result<fs_edit::BinaryFile, String> {
    blocking(move || fs_edit::read_binary_file(Path::new(&project), &path)).await
}

#[tauri::command]
async fn stat_path(project: String, path: String) -> Result<fs_edit::FileStat, String> {
    blocking(move || fs_edit::stat(Path::new(&project), &path)).await
}

#[tauri::command]
async fn folders_present(paths: Vec<String>) -> Result<Vec<bool>, String> {
    blocking(move || Ok(files::folders_present(&paths))).await
}

#[tauri::command]
async fn create_file(project: String, path: String) -> Result<fs_edit::FileStat, String> {
    blocking(move || fs_edit::create_file(Path::new(&project), &path)).await
}

#[tauri::command]
async fn create_folder(project: String, path: String) -> Result<fs_edit::FileStat, String> {
    blocking(move || fs_edit::create_folder(Path::new(&project), &path)).await
}

#[tauri::command]
async fn move_sources(
    app: tauri::AppHandle,
    project: String,
    from: String,
) -> Result<fs_edit::MoveSources, String> {
    blocking(move || {
        let root = Path::new(&project);
        fs_edit::move_sources(root, &from, index::move_files(&app, root)?)
    }).await
}

#[tauri::command]
async fn rename_project_path(
    project: String,
    from: String,
    to: String,
    updates: Option<Vec<fs_edit::ImportUpdate>>,
    replace: Option<bool>,
) -> Result<fs_edit::FileStat, String> {
    blocking(move || match updates {
        Some(edits) if replace == Some(true) => fs_edit::rename_explorer_path(Path::new(&project), &from, &to, edits, true),
        Some(edits) => fs_edit::rename_with_imports(Path::new(&project), &from, &to, edits),
        None => fs_edit::rename_path(Path::new(&project), &from, &to),
    }).await
}

#[tauri::command]
async fn delete_project_path(project: String, path: String) -> Result<(), String> {
    blocking(move || fs_edit::delete_path(Path::new(&project), &path)).await
}

#[tauri::command]
async fn copy_file_paths(paths: Vec<PathBuf>) -> Result<(), String> {
    blocking(move || {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        clipboard.set().file_list(&paths).map_err(|e| e.to_string())
    }).await
}

#[tauri::command]
async fn clipboard_file_paths() -> Result<Vec<PathBuf>, String> {
    blocking(move || {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        match clipboard.get().file_list() {
            Err(arboard::Error::ContentNotAvailable) => Ok(Vec::new()),
            result => result.map_err(|e| e.to_string()),
        }
    }).await
}

#[tauri::command]
async fn import_paths(
    project: String,
    folder: String,
    sources: Vec<String>,
    new_name: Option<String>,
    replace: Option<bool>,
) -> Result<Vec<String>, String> {
    blocking(move || {
        if new_name.is_none() && replace != Some(true) {
            return fs_edit::import_paths(Path::new(&project), &folder, &sources);
        }
        fs_edit::import_explorer_paths(
            Path::new(&project), &folder, &sources, new_name.as_deref(), replace.unwrap_or(false),
        )
    }).await
}

#[tauri::command]
async fn index_project(
    app: tauri::AppHandle,
    project: String,
    force: Option<bool>,
) -> Result<index::IndexStatus, String> {
    blocking(move || {
        if force.unwrap_or(false) {
            index::invalidate_project(Path::new(&project));
        }
        index::index_project(&app, Path::new(&project))
    }).await
}

#[tauri::command]
async fn code_graph_panel(project:String, request:code_graph::panel::Request)->Result<serde_json::Value,String>{
    spawn_git(move || {
        let root=Path::new(&project).canonicalize().map_err(|_|"Project unavailable")?;
        code_graph::panel::get(&root,request,|p|{
            let path=codemode::project::path(&root,p)?;
            codemode::project::text(&path)
        }).map_err(|_|"Graph data unavailable. Refresh the index and retry.".to_string())
    }).await?
}

#[tauri::command]
fn code_graph_status(service:tauri::State<'_,code_graph::Service>,project:String)->code_graph::Status {
    service.status(Path::new(&project))
}

#[tauri::command]
fn rebuild_code_graph(service:tauri::State<'_,code_graph::Service>,project:String) {
    service.rebuild(Path::new(&project));
}

#[tauri::command]
fn refresh_code_graph(service:tauri::State<'_,code_graph::Service>,project:String) {
    service.schedule(Path::new(&project),None);
}

#[tauri::command]
fn index_status(project: String) -> index::IndexStatus {
    index::index_status(Path::new(&project))
}

#[tauri::command]
async fn explorer_ignore_marks(
    project: String,
    entries: Vec<explorer_ignore::Entry>,
    always_ignore: Option<String>,
) -> Result<Vec<explorer_ignore::Mark>, String> {
    spawn_git(move || explorer_ignore::marks(Path::new(&project), entries, always_ignore.as_deref().unwrap_or_default())).await
}

#[tauri::command]
async fn suggestion_ignored(project: String, relative_path: Option<String>, always_ignore: Option<String>) -> Result<bool, String> {
    spawn_git(move || match relative_path {
        Some(path) => suggestion_ignore::ignored(Path::new(&project), &path, always_ignore.as_deref().unwrap_or_default()),
        None => suggestion_ignore::project_disabled(Path::new(&project)),
    }).await?
}

#[tauri::command]
fn index_ignore(app: tauri::AppHandle) -> Result<String, String> {
    index::index_ignore(&app)
}

#[tauri::command]
fn save_index_ignore(app: tauri::AppHandle, text: String) -> Result<(), String> {
    index::save_index_ignore(&app, &text)
}

#[tauri::command]
async fn quick_open(
    project: String,
    query: String,
    limit: usize,
    recent: Vec<String>,
) -> Result<Vec<index::QuickOpenHit>, String> {
    blocking(move || {
        Ok(index::quick_open(
            Path::new(&project),
            &query,
            limit.clamp(1, 500),
            &recent,
        ))
    })
    .await
}

#[tauri::command]
async fn mention_search(
    project: String,
    query: String,
    kind: index::MentionKind,
    limit: usize,
    recent: Vec<String>,
) -> Result<Vec<index::MentionHit>, String> {
    blocking(move || {
        Ok(index::mention_search(
            Path::new(&project),
            &query,
            kind,
            limit.clamp(1, 500),
            &recent,
        ))
    })
    .await
}

#[tauri::command]
async fn indexed_files(project: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(index::indexed_files(Path::new(&project)).unwrap_or_default())).await
}

#[tauri::command]
async fn find_symbol_exports(
    project: String,
    current_path: String,
    language: String,
    symbols: Vec<String>,
) -> Result<Vec<imports::SymbolExport>, String> {
    blocking(move || imports::find_symbol_exports(Path::new(&project), &current_path, &language, &symbols))
        .await
}

#[tauri::command]
async fn search_text(
    app: tauri::AppHandle,
    project: String,
    query: String,
    options: index::SearchOptions,
    token: u64,
) -> Result<index::SearchSummary, String> {
    blocking(move || index::search_text(&app, Path::new(&project), &query, &options, token)).await
}

#[tauri::command]
async fn search_projects(
    app: tauri::AppHandle,
    projects: Vec<String>,
    query: String,
    options: index::SearchOptions,
    token: u64,
) -> Result<index::SearchSummary, String> {
    blocking(move || index::search_projects(&app, &projects, &query, &options, token)).await
}

#[tauri::command]
fn cancel_search(token: u64) {
    index::cancel_search(token);
}

#[tauri::command]
async fn replace_in_files(
    project: String,
    query: String,
    replacement: String,
    options: index::SearchOptions,
    paths: Vec<String>,
) -> Result<index::ReplaceSummary, String> {
    blocking(move || {
        index::replace_in_files(Path::new(&project), &query, &replacement, &options, &paths)
    })
    .await
}

#[tauri::command]
async fn watch_project(window: tauri::Webview, app: tauri::AppHandle, project: String) -> Result<(), String> {
    blocking(move || watcher::watch_project(app, window.label(), &project)).await
}

#[tauri::command]
async fn unwatch_project(window: tauri::Webview, project: String) -> Result<(), String> {
    blocking(move || {
        watcher::unwatch_project(window.label(), &project);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn terminal_shells() -> Result<Vec<terminal::ShellOption>, String> {
    blocking(terminal::list_shells).await
}

#[tauri::command]
async fn terminal_open(
    app: tauri::AppHandle,
    cwd: String,
    rows: u16,
    cols: u16,
    shell: Option<String>,
    command: Option<String>,
    env: Option<Vec<app_settings::McpPair>>,
    task: Option<terminal::TaskOwner>,
) -> Result<terminal::TerminalInfo, String> {
    blocking(move || {
        terminal::open_session(
            app,
            Path::new(&cwd),
            rows,
            cols,
            shell.as_deref(),
            command.as_deref(),
            &env.unwrap_or_default(),
            task,
        )
    })
    .await
}

#[tauri::command]
async fn terminal_write(id: u64, data: String) -> Result<(), String> {
    blocking(move || terminal::write_session(id, &data)).await
}

#[tauri::command]
async fn terminal_resize(id: u64, rows: u16, cols: u16) -> Result<(), String> {
    blocking(move || terminal::resize_session(id, rows, cols)).await
}

#[tauri::command]
async fn terminal_close(id: u64) -> Result<(), String> {
    blocking(move || {
        terminal::close_session(id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lsp_start(
    app: tauri::AppHandle,
    project: String,
    server_id: String,
) -> Result<lsp::LspSession, String> {
    blocking(move || {
        let settings = app_settings::app_settings(&app)?;
        if !settings.editor.language_servers_enabled {
            return Err("Language servers are turned off in Settings.".into());
        }
        let server = settings
            .editor
            .language_servers
            .iter()
            .find(|server| server.id == server_id && server.enabled)
            .cloned()
            .ok_or_else(|| format!("No language server named {server_id} is turned on."))?;
        lsp::start(app, &project, &server)
    })
    .await
}

#[tauri::command]
async fn lsp_send(id: u64, message: String) -> Result<(), String> {
    blocking(move || lsp::send(id, &message)).await
}

#[tauri::command]
async fn lsp_initialize(id: u64, locale: String) -> Result<lsp_client::LspInitializeInfo, String> {
    blocking(move || lsp::protocol(id)?.initialize(&locale)).await
}

#[tauri::command]
async fn lsp_request(
    id: u64,
    method: String,
    params: serde_json::Value,
    cancel_id: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    blocking(move || lsp::protocol(id)?.request(&method, params, cancel_id, timeout_ms)).await
}

#[tauri::command]
async fn lsp_cancel(id: u64, cancel_id: String) -> Result<(), String> {
    blocking(move || {
        lsp::protocol(id)?.cancel(&cancel_id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lsp_document_open(
    id: u64,
    uri: String,
    language_id: String,
    version: i32,
    text: String,
) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.document_open(uri, language_id, version, text)).await
}

#[tauri::command]
async fn lsp_document_change(
    id: u64,
    uri: String,
    version: i32,
    text: String,
    changes: Vec<serde_json::Value>,
) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.document_change(uri, version, text, changes)).await
}

#[tauri::command]
async fn lsp_document_save(id: u64, uri: String, text: String) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.document_save(uri, text)).await
}

#[tauri::command]
async fn lsp_document_close(id: u64, uri: String) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.document_close(uri)).await
}

#[tauri::command]
async fn lsp_files_changed(id: u64, uris: Vec<String>) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.files_changed(uris)).await
}

#[tauri::command]
async fn lsp_apply_edit_reply(id: u64, request_id: String, applied: bool) -> Result<(), String> {
    blocking(move || lsp::protocol(id)?.apply_edit_reply(&request_id, applied)).await
}

#[tauri::command]
async fn lsp_shutdown(id: u64) -> Result<(), String> {
    blocking(move || {
        if let Ok(protocol) = lsp::protocol(id) {
            let _ = protocol.shutdown();
        }
        lsp::stop(id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lsp_stop(id: u64) -> Result<(), String> {
    blocking(move || {
        lsp::stop(id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn stop_project_runtime(project: String) -> Result<(), String> {
    blocking(move || {
        agents::stop_matching(Some(&project));
        tasks::stop_matching(Some(&project));
        validation::cancel_matching(Some(&project));
        lsp::stop_project(&project);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lsp_stop_project(project: String) -> Result<(), String> {
    blocking(move || {
        lsp::stop_project(&project);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn lsp_detect(programs: Vec<String>) -> Result<Vec<lsp::LspDetection>, String> {
    blocking(move || Ok(lsp::detect(&programs))).await
}

#[tauri::command]
async fn discover_mcp_servers(
    app: tauri::AppHandle,
) -> Result<mcp_discover::McpDiscovery, String> {
    blocking(move || mcp_discover::discover(&app)).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectAdeResponse {
    tasks: Vec<project_ade::ProjectTask>,
    tasks_error: Option<String>,
    tasks_warnings: Vec<String>,
    tasks_file: bool,
    task_config_file: Option<String>,
    mcp: Vec<project_ade::ProjectMcp>,
    mcp_error: Option<String>,
    mcp_file: bool,
    ade_dir: bool,
    runs: Vec<tasks::TaskSnapshot>,
}

#[tauri::command]
async fn project_ade(project: String) -> Result<ProjectAdeResponse, String> {
    blocking(move || {
        let files = project_ade::load(&project)?;
        Ok(ProjectAdeResponse {
            tasks: files.tasks,
            tasks_error: files.tasks_error,
            tasks_warnings: files.tasks_warnings,
            tasks_file: files.tasks_file,
            task_config_file: files.task_config_file,
            mcp: files.mcp,
            mcp_error: files.mcp_error,
            mcp_file: files.mcp_file,
            ade_dir: files.ade_dir,
            runs: tasks::snapshots(&project),
        })
    })
    .await
}

fn skill_project(project: Option<String>) -> Option<PathBuf> {
    project
        .map(|project| project.trim().to_string())
        .filter(|project| !project.is_empty())
        .map(PathBuf::from)
}

#[tauri::command]
async fn skills_list(
    app: tauri::AppHandle,
    project: Option<String>,
) -> Result<skills::SkillListing, String> {
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    blocking(move || {
        skills::ensure_shared_skills(&settings)?;
        skills::list(&settings, skill_project(project).as_deref())
    })
    .await
}

#[tauri::command]
async fn skill_body(
    app: tauri::AppHandle,
    project: Option<String>,
    scope: skills::SkillScope,
    folder: String,
) -> Result<skills::SkillBody, String> {
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    blocking(move || {
        skills::ensure_shared_skills(&settings)?;
        skills::body(&settings, skill_project(project).as_deref(), scope, &folder)
    })
    .await
}

#[tauri::command]
async fn skill_move(
    app: tauri::AppHandle,
    project: Option<String>,
    from: skills::SkillScope,
    folder: String,
    to: skills::SkillScope,
    target_folder: Option<String>,
) -> Result<String, String> {
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    blocking(move || {
        skills::ensure_shared_skills(&settings)?;
        skills::move_skill(
            &settings,
            skill_project(project).as_deref(),
            from,
            &folder,
            to,
            target_folder.as_deref(),
        )
    })
    .await
}

fn project_scope_open(scope: skills::SkillScope, project: &Option<String>) -> Result<(), String> {
    if matches!(scope, skills::SkillScope::Project) && skill_project(project.clone()).is_none() {
        return Err("Open a project to add a skill to it.".into());
    }
    Ok(())
}

#[tauri::command]
async fn skill_market_search(query: String) -> Result<Vec<skill_market::SkillMarketHit>, String> {
    skill_market::search(&query).await
}

#[tauri::command]
async fn skill_market_local(
    app: tauri::AppHandle,
    project: Option<String>,
) -> Result<Vec<skill_market::SkillMarketGroup>, String> {
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    let project = skill_project(project);
    blocking(move || Ok(skill_market::local_groups(&settings, project.as_deref()))).await
}

#[tauri::command]
async fn skill_market_preview(source: String) -> Result<skill_market::SkillMarketPreview, String> {
    skill_market::preview(&source).await
}

#[tauri::command]
async fn skill_market_install(
    app: tauri::AppHandle,
    project: Option<String>,
    scope: skills::SkillScope,
    source: String,
    folders: Vec<String>,
    replace: bool,
) -> Result<skill_market::SkillInstallReport, String> {
    project_scope_open(scope, &project)?;
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    let project_path = skill_project(project);
    let prepared = skill_market::prepare_remote(&source, &folders).await?;
    blocking(move || {
        skills::ensure_shared_skills(&settings)?;
        skill_market::commit(&settings, project_path.as_deref(), scope, prepared, replace)
    })
    .await
}

#[tauri::command]
async fn skill_market_install_local(
    app: tauri::AppHandle,
    project: Option<String>,
    scope: skills::SkillScope,
    paths: Vec<String>,
    replace: bool,
) -> Result<skill_market::SkillInstallReport, String> {
    project_scope_open(scope, &project)?;
    let settings = PathBuf::from(app_settings::settings_folder(&app)?);
    let project_path = skill_project(project);
    blocking(move || {
        let prepared = skill_market::prepare_local(&paths)?;
        skills::ensure_shared_skills(&settings)?;
        skill_market::commit(&settings, project_path.as_deref(), scope, prepared, replace)
    })
    .await
}

#[tauri::command]
async fn task_run(window: tauri::Webview, app: tauri::AppHandle, project: String, name: String, restart_run_id: Option<u64>) -> Result<(), String> {
    windows::note_task_window(&project, window.label());
    blocking(move || tasks::run_ui(&app, &project, &name, restart_run_id)).await
}

#[tauri::command]
async fn task_run_discovered(
    window: tauri::Webview,
    app: tauri::AppHandle,
    project: String,
    name: String,
    command: String,
    cwd: String,
    background: bool,
) -> Result<(), String> {
    windows::note_task_window(&project, window.label());
    blocking(move || tasks::run_discovered(&app, &project, &name, &command, &cwd, background)).await
}

#[tauri::command]
async fn workspace_discover(project: String) -> Result<workspace_discovery::WorkspaceProfile, String> {
    blocking(move || workspace_discovery::discover(&project)).await
}

#[tauri::command]
async fn validation_run(
    app: tauri::AppHandle,
    request: validation::ValidationRunRequest,
) -> Result<validation::ValidationRunResult, String> {
    blocking(move || Ok(validation::run(Some(&app), request))).await
}

#[tauri::command]
async fn validation_cancel(run_id: String) -> Result<(), String> {
    blocking(move || {
        validation::cancel(&run_id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn task_stop(project: String, name: String, run_id: Option<u64>) -> Result<(), String> {
    blocking(move || match run_id {
        Some(id) => tasks::stop_command(&project, &name, id),
        None => tasks::stop(&project, &name),
    }).await
}

#[tauri::command]
async fn task_log(project: String, name: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(tasks::log_lines(&project, &name))).await
}

#[tauri::command]
async fn task_snapshot(project: String, name: String) -> Result<serde_json::Value, String> {
    blocking(move || {
        let snapshot = tasks::snapshots(&project).into_iter().find(|run| run.name == name);
        Ok(serde_json::json!({
            "name": name,
            "runId": snapshot.as_ref().map(|run| run.run_id),
            "state": snapshot.as_ref().map_or("unknown", |run| run.state),
            "exitCode": snapshot.as_ref().and_then(|run| run.exit_code),
            "error": snapshot.as_ref().and_then(|run| run.error.clone()),
            "log": tasks::log_lines(&project, &name),
        }))
    }).await
}

#[tauri::command]
async fn agent_runtime_status() -> Result<agents::AgentRuntimeStatus, String> {
    blocking(|| Ok(agents::runtime_status())).await
}

#[tauri::command]
async fn agent_session_presence(
    app: tauri::AppHandle,
    project: String,
    agent: String,
    names: Vec<String>,
) -> Result<std::collections::HashMap<String, agents::SessionPresence>, String> {
    blocking(move || {
        let enabled = app_settings::app_settings(&app)
            .is_ok_and(|settings| app_settings::agent_enabled(&settings.agents, &agent));
        Ok(agents::session_presence(&project, &agent, names, enabled))
    })
    .await
}

#[tauri::command]
async fn agent_recent_sessions(app: tauri::AppHandle, project: String, agent: String)
    -> Result<Vec<agents::AgentSession>, String> {
    blocking(move || agents::history::recent(&app, project, agent)).await
}

#[tauri::command]
async fn agent_sessions(
    app: tauri::AppHandle,
    project: String,
    agent: String,
    include_closed: Option<bool>,
    index_history: Option<bool>,
) -> Result<Vec<agents::AgentSession>, String> {
    blocking(move || {
        // A settings read failure still lists, so a broken file does not hide chats.
        if let Ok(settings) = app_settings::app_settings(&app) {
            if !app_settings::agent_enabled(&settings.agents, &agent) {
                return Ok(Vec::new());
            }
        }
        let sessions = agents::sessions_with_closed(&project, &agent, include_closed.unwrap_or(false))?;
        if index_history == Some(true) && let Some(root) = agents::page_root(&app) {
            agents::history::schedule(&app,root,&project,&agent,&sessions);
        }
        Ok(sessions)
    })
    .await
}

#[tauri::command]
async fn agent_session_ensure(
    app: tauri::AppHandle,
    project: String,
    agent: String,
    name: String,
    simple: Option<bool>,
) -> Result<agents::AgentSession, String> {
    blocking(move || {
        let chat = agents::backend::Chat { project: &project, agent: &agent, session: &name };
        agents::backend::pick(&app, &chat)?.start(&app, &chat, simple.unwrap_or_default())
    }).await
}

#[tauri::command]
async fn agent_session_reopen(project: String, agent: String, name: String, record_id: String) -> Result<(), String> {
    blocking(move || agents::reopen_session(&project, &agent, &name, &record_id)).await
}

#[tauri::command]
async fn agent_session_new(
    window: tauri::Webview,
    app: tauri::AppHandle,
    project: String,
    agent: String,
    name: String,
    simple: Option<bool>,
) -> Result<agents::AgentSession, String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || {
        let chat = agents::backend::Chat { project: &project, agent: &agent, session: &name };
        agents::backend::new(&app, &chat, simple.unwrap_or_default())
    }).await
}

#[tauri::command]
async fn agent_session_close(window: tauri::Webview, project: String, agent: String, name: String) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || agents::close_session(&project, &agent, &name)).await
}

#[tauri::command]
async fn agent_session_delete(app: tauri::AppHandle, window: tauri::Webview, project: String, agent: String, name: String, record_id: String) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || agents::delete_session(&app, &project, &agent, &name, &record_id)).await
}

#[tauri::command]
async fn agent_session_discard_empty(app: tauri::AppHandle, window: tauri::Webview, project: String, agent: String, name: String, record_id: String) -> Result<bool, String> {
    // Only the main window saves its tabs. Another window could have this chat open.
    if window.label() != "main" || app.windows().keys().any(|label| window_registry::is_workspace(label)) {
        return Ok(false);
    }
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || agents::discard_empty_session(&project, &agent, &name, &record_id)).await
}

#[tauri::command]
async fn agent_live_sessions(agents: Vec<String>) -> Result<Vec<String>, String> {
    blocking(move || agents::live_sessions(&agents)).await
}

#[tauri::command]
async fn agent_session_worktree(
    window: tauri::Webview, project: String, agent: String, name: String,
    record_id: String, path: Option<String>,
) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || agents::set_session_worktree(&project, &agent, &name, &record_id, path)).await
}

#[tauri::command]
async fn agent_session_rename(
    window: tauri::Webview,
    project: String,
    agent: String,
    name: String,
    record_id: String,
    title: String,
) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || agents::rename_session(&project, &agent, &name, &record_id, &title)).await
}

#[tauri::command]
async fn generate_chat_title(
    project: String,
    agent: String,
    model: Option<String>,
    request: String,
    outcome: Option<String>,
) -> Result<String, String> {
    blocking(move || agents::generate_chat_title(&project, &agent, model, &request, outcome.as_deref())).await
}

#[tauri::command]
async fn agent_session_summary(
    project: String,
    agent: String,
    name: String,
    record_id: String,
    summary: String,
) -> Result<(), String> {
    blocking(move || agents::set_request_summary(&project, &agent, &name, &record_id, &summary))
        .await
}

#[tauri::command]
async fn agent_session_history(
    app: tauri::AppHandle,
    project: String,
    agent: String,
    name: String,
    limit: u32,
    record_id: Option<String>,
    paged: Option<bool>,
    cursor: Option<serde_json::Value>,
    known: Option<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || {
        if agent == "codex" && let Some(id) = record_id.as_deref().filter(|v|!v.is_empty())
            && let Some(page) = agents::native::history(&app,&project,&name,id,cursor.as_ref(),(paged!=Some(true)).then_some(limit))? {
            return Ok(page);
        }
        if paged == Some(true) && let Some(id) = record_id.as_deref() {
            return agents::history::page(&app,&project,&agent,&name,id,cursor.as_ref(),known.as_deref());
        }
        agents::session_history(&project,&agent,&name,limit,record_id.as_deref(),known.as_deref())
    }).await
}

#[tauri::command]
async fn agent_history_detail(app: tauri::AppHandle, project: String, agent: String, name: String,
    cursor: serde_json::Value) -> Result<serde_json::Value,String> {
    blocking(move || agents::history::detail(&app,&project,&agent,&name,&cursor)).await
}

#[tauri::command]
async fn agent_history_search(app: tauri::AppHandle, project: String, agent: String, text: String, offset: u32, oldest: Option<bool>)
    -> Result<serde_json::Value,String> {
    blocking(move || agents::history::search(&app,project,agent,text,offset,oldest.unwrap_or(false))).await
}

#[tauri::command]
async fn agent_history_context(app: tauri::AppHandle, project: String, agent: String, name: String,
    record_id: String, seq: u32, revision: String) -> Result<Vec<serde_json::Value>,String> {
    blocking(move || agents::history::context(&app,&project,&agent,&name,&record_id,seq,&revision)).await
}

#[tauri::command]
async fn agent_session_truncate(
    window: tauri::Webview,
    project: String,
    agent: String,
    name: String,
    record_id: String,
    user_index: u32,
    user_count: u32,
    text: String,
    drop_last_reply: bool,
) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &name)?;
    blocking(move || {
        agents::truncate_session(
            &project,
            &agent,
            &name,
            &record_id,
            user_index,
            user_count,
            &text,
            drop_last_reply,
        )
    })
    .await
}

#[tauri::command]
async fn agent_path_blocked(project: String, path: String, restricted: Option<bool>) -> Result<Option<String>, String> {
    blocking(move || {
        let check = |root: &Path, relative: &str| {
            if restricted == Some(true) && !agents::protection::readable_tree(root, &root.join(relative)) {
                return Some("Blocked an attachment with protected or unverifiable paths. Select individual project files.".into());
            }
            agent_ignore::block_reason(root, relative)
        };
        if all_projects::is_workspace_root(&project) {
            return Ok(match all_projects::project_for_workspace(&project, &path) {
                Some((root, relative)) => check(&root, &relative),
                None => Some("The path is outside the open projects.".into()),
            });
        }
        Ok(check(Path::new(&project), &path))
    })
    .await
}

#[tauri::command]
async fn mention_search_projects(
    project: String,
    query: String,
    kind: index::MentionKind,
    limit: usize,
) -> Result<Vec<index::MentionHit>, String> {
    blocking(move || {
        let limit = limit.clamp(1, 500);
        let mut hits = Vec::new();
        for root in all_projects::workspace_roots(&project) {
            let shown = files::display_path(&root);
            let shift = shown.to_string_lossy().chars().count() as u32 + 1;
            for mut hit in index::mention_search(&root, &query, kind, limit, &[]) {
                hit.indices = hit.indices.into_iter().map(|index| index + shift).collect();
                hit.path = shown.join(&hit.path).display().to_string();
                hits.push(hit);
            }
        }
        hits.sort_by(|left, right| {
            right
                .score
                .cmp(&left.score)
                .then_with(|| left.path.cmp(&right.path))
        });
        hits.truncate(limit);
        Ok(hits)
    })
    .await
}

#[tauri::command]
async fn all_projects_workspace(projects: Vec<String>) -> Result<String, String> {
    blocking(move || all_projects::sync(projects)).await
}

#[tauri::command]
async fn project_group_workspace(id: String, projects: Vec<String>) -> Result<String, String> {
    blocking(move || all_projects::sync_group(&id, projects)).await
}

#[tauri::command]
async fn save_agent_media(
    name: String,
    mime: String,
    data_base64: String,
) -> Result<agents::AgentAttachment, String> {
    blocking(move || agents::save_media(&name, &mime, &data_base64)).await
}

#[tauri::command]
async fn swarm_prompt(app: tauri::AppHandle, request: agents::PromptRequest, options: agents::swarm::Options) -> Result<agents::TurnResult, String> {
    blocking(move || agents::backend::guarded(&app, request, |request| agents::swarm::start(&app, request, options))).await
}

#[tauri::command]
async fn linked_worktree_names(paths: Vec<String>) -> Result<std::collections::HashMap<String, String>, String> {
    blocking(move || {
        Ok(paths.into_iter().filter_map(|path| {
            let name = git::worktrees::linked_name(std::path::Path::new(&path))?;
            Some((path, name))
        }).collect())
    }).await
}

#[tauri::command]
async fn list_worktrees(project:String, repo:String) -> Result<Vec<git::worktrees::Checkout>,String> {
    blocking(move || git::worktrees::list(&project,&repo)).await
}

#[tauri::command]
async fn worktree_status(project:String, repo:String, row:git::worktrees::Checkout) -> Result<Vec<git::worktrees::CheckoutChange>,String> {
    blocking(move || git::worktrees::status(&project,&repo,row)).await
}

#[tauri::command]
async fn create_worktree(project:String, repo:String, destination:String, branch:String, base:Option<String>) -> Result<String,String> {
    blocking(move || git::worktrees::create(&project,&repo,&destination,&branch,base)).await
}

#[tauri::command]
async fn lock_worktree(project:String, repo:String, row:git::worktrees::Checkout, reason:String) -> Result<(),String> {
    blocking(move || git::worktrees::change(&project,&repo,row,"lock",&reason)).await
}

#[tauri::command]
async fn unlock_worktree(project:String, repo:String, row:git::worktrees::Checkout, reason:String) -> Result<(),String> {
    blocking(move || git::worktrees::change(&project,&repo,row,"unlock",&reason)).await
}

#[tauri::command]
async fn remove_worktree(project:String, repo:String, row:git::worktrees::Checkout, reason:String) -> Result<(),String> {
    blocking(move || git::worktrees::change(&project,&repo,row,"remove",&reason)).await
}

#[tauri::command]
async fn swarm_worktree_tasks(project:String, repo:String) -> Result<serde_json::Value, String> {
    blocking(move || agents::swarm::worktree_tasks(&project,&repo)).await
}

#[tauri::command]
async fn swarm_cleanup(project:String, name:String, commit:String) -> Result<(), String> {
    blocking(move || agents::swarm::cleanup_worktree(&project,&name,&commit)).await
}

#[tauri::command]
async fn swarm_recovery(
    project: String,
    agent: String,
    session: String,
    record_id: String,
    dismiss: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    blocking(move || agents::swarm::recovery(&project, &agent, &session, &record_id, dismiss)).await
}

#[tauri::command]
async fn swarm_active(project:String, agent:String, session:String) -> Result<Option<serde_json::Value>,String> {
    blocking(move || Ok(agents::swarm::active(&project,&agent,&session))).await
}

#[tauri::command]
async fn swarm_wait(turn_id:String, project:String, agent:String, session:String) -> Result<Option<agents::TurnResult>,String> {
    blocking(move || agents::swarm::wait(&turn_id,&project,&agent,&session)).await
}

#[tauri::command]
fn swarm_control(turn_id: String, action: agents::swarm::Action) -> Result<(), String> {
    agents::swarm::control(&turn_id, action)
}

#[tauri::command]
async fn cheap_prompt(app: tauri::AppHandle, request: agents::PromptRequest, brief: String) -> Result<agents::TurnResult, String> {
    blocking(move || agents::backend::guarded(&app, request, |request| agents::cheap::start(&app, request, brief))).await
}

#[tauri::command]
async fn pipeline_prompt(app: tauri::AppHandle, request: agents::PromptRequest, routing_prompt: Option<String>) -> Result<agents::TurnResult, String> {
    blocking(move || agents::backend::guarded(&app, request, |request| agents::pipeline::start(&app, request, routing_prompt))).await
}

#[tauri::command]
async fn cheap_active(project: String, agent: String, session: String) -> Result<Option<agents::cheap::Active>, String> {
    Ok(agents::cheap::active(&project, &agent, &session))
}

#[tauri::command]
async fn agent_prompt(
    window: tauri::Webview,
    app: tauri::AppHandle,
    mut request: agents::PromptRequest,
    changes: tauri::ipc::Channel<agents::turn_changes::Capture>,
    profile: Option<bool>,
) -> Result<agents::TurnResult, String> {
    let _write = windows::agent(&window, &request.project, &request.agent, &request.session)?;
    let stop = agents::prompt_stop::Guard::register(&request)?;
    let _turn = windows::Turn::new(window.label(), &request.turn_id);
    windows::note_task_window(&request.project, window.label());
    blocking(move || stop.run(|| {
        let (project, agent, name) = (request.project.clone(), request.agent.clone(), request.session.clone());
        request.resolve_checkout()?;
        let active = agents::backend::enter(&app, &request)?;
        let chat = agents::backend::Chat { project: &project, agent: &agent, session: &name };
        let backend = agents::backend::pick(&app, &chat)?;
        if !backend.owns(request.record_id.as_deref()) {
            // The empty chat this turn was meant for was replaced before the prompt started.
            request.record_id = Some(backend.start(&app, &chat, request.simple_turn())?.record_id);
        }
        active.report_tag_error(&request.turn_id, backend.runtime());
        let capture = agents::turn_changes::Turn::start(&app,&request);
        let outcome = backend.send(&app, request, profile.unwrap_or(false));
        if let Some(turn) = capture {
            let _ = changes.send(turn.finish());
        }
        let result = outcome?;
        agents::history::completed(&app, project, agent, name, &result);
        Ok(result)
    })).await
}

#[tauri::command]
async fn agent_cancel(
    window: tauri::Webview,
    app: tauri::AppHandle,
    project: String,
    agent: String,
    session: String,
    turn_id: Option<String>,
    cooperative_only: Option<bool>,
    preparation_only: Option<bool>,
) -> Result<(), String> {
    let _write = windows::agent(&window, &project, &agent, &session)?;
    if preparation_only.unwrap_or_default() {
        if let Some(id) = turn_id {
            plugins::lifecycle::cancel(&id);
        }
        return Ok(());
    }
    blocking(move || {
        let chat = agents::backend::Chat { project: &project, agent: &agent, session: &session };
        agents::backend::of(&chat).cancel(&app, &chat, turn_id.as_deref(), cooperative_only.unwrap_or_default())
    }).await
}

#[tauri::command]
fn agent_question_respond(window: tauri::Webview, request_id: String, answers: Vec<agent_questions::QuestionAnswer>, cancelled: bool, note: Option<String>) -> Result<(), String> {
    agent_questions::verify_owner(window.label(), &request_id)?;
    agent_questions::agent_question_respond(request_id, answers, cancelled, note)
}

#[tauri::command]
async fn agent_permission_respond(window: tauri::Webview, turn_id: Option<String>, request_id: String, allow: bool, decision: Option<String>) -> Result<(), String> {
    if let Some(id) = &turn_id { windows::verify_turn(window.label(), id)?; }
    // The daemon confirms each answer, so this must not hold the window's thread.
    blocking(move || agents::respond_permission(turn_id.as_deref(), &request_id, allow, decision)).await
}

#[tauri::command]
async fn agent_allow_all_chat(project: String, agent: String, session: String, enabled: bool) -> Result<(), String> {
    blocking(move || agents::set_allow_all_chat(&project, &agent, &session, enabled)).await
}

/// Turns that ce-ade's agents kept running while this window was closed.
#[tauri::command]
async fn agent_running_turns() -> Result<Vec<agents::remote::RunningTurn>, String> {
    blocking(|| Ok(agents::remote::running_turns())).await
}

/// Follows a running turn from its first event. Returns when it ends, as `agent_prompt` does.
#[tauri::command]
async fn agent_join(window: tauri::Webview, app: tauri::AppHandle, turn_id: String) -> Result<agents::TurnResult, String> {
    windows::verify_turn(window.label(), &turn_id)?;
    let id = turn_id.clone();
    let request = blocking(move || {
        agents::remote::take_over(&id);
        let end = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while windows::shows_turn(&id) && std::time::Instant::now() < end {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        agents::remote::request_of(&id).ok_or_else(|| "That turn has ended. Reopen the chat to see its reply.".into())
    }).await?;
    let _write = windows::agent(&window, &request.project, &request.agent, &request.session)?;
    let stop = agents::prompt_stop::Guard::register(&request)?;
    let _turn = windows::Turn::new(window.label(), &turn_id);
    blocking(move || stop.run(|| {
        let result = agents::remote::join(&app, &turn_id)?;
        agents::history::completed(&app, request.project, request.agent, request.session, &result);
        Ok(result)
    })).await
}

#[tauri::command]
async fn agent_service_status() -> Result<agents::remote::ServiceStatus, String> {
    blocking(|| Ok(agents::remote::status())).await
}

#[tauri::command]
async fn agent_service_stop() -> Result<agents::remote::ServiceStatus, String> {
    blocking(|| agents::remote::stop().map(|()| agents::remote::status())).await
}

#[tauri::command]
fn agent_service_close_keep(keep: bool) {
    agents::remote::set_close_keep(keep);
}

#[tauri::command]
async fn agent_service_diagnostics(app: tauri::AppHandle) -> Result<agents::remote::ServiceDiagnostics, String> {
    blocking(move || Ok(agents::remote::diagnostics(&app))).await
}

#[tauri::command]
async fn agent_service_start(app: tauri::AppHandle) -> Result<agents::remote::DaemonTestResult, String> {
    blocking(move || Ok(agents::remote::start_service(&app))).await
}

#[tauri::command]
async fn agent_service_ping() -> Result<agents::remote::DaemonTestResult, String> {
    blocking(|| Ok(agents::remote::ping_service())).await
}

#[tauri::command]
async fn agent_service_clear_error(app: tauri::AppHandle) -> Result<agents::remote::ServiceDiagnostics, String> {
    blocking(move || agents::remote::clear_error(&app)).await
}

#[tauri::command]
async fn agent_service_test_models(provider: String) -> Result<agents::remote::DaemonTestResult, String> {
    blocking(move || Ok(agents::remote::test_models(&provider))).await
}

#[tauri::command]
async fn agent_service_test_prompt(
    app: tauri::AppHandle,
    provider: String,
    cwd: Option<String>,
    prompt: String,
    model: Option<String>,
    effort: Option<String>,
    access: Option<String>,
    timeout_secs: Option<u64>,
    include_mcp: Option<bool>,
) -> Result<agents::remote::DaemonTestResult, String> {
    blocking(move || {
        Ok(agents::remote::test_prompt(
            &app,
            &provider,
            cwd,
            prompt,
            model,
            effort,
            access,
            timeout_secs,
            include_mcp,
        ))
    })
    .await
}

#[tauri::command]
async fn agent_service_test_matrix(
    app: tauri::AppHandle,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    cases: Vec<agents::compat::CompatMatrixCase>,
) -> Result<agents::compat::CompatMatrixResult, String> {
    blocking(move || agents::compat::run(&app, cwd, timeout_secs, cases)).await
}

#[tauri::command]
fn agent_service_test_matrix_cancel() {
    agents::compat::cancel();
}

#[tauri::command]
async fn agent_session_computer_use(
    project: String,
    agent: String,
    session: String,
    enabled: bool,
) -> Result<(), String> {
    blocking(move || computer::set_session_computer_use(&project, &agent, &session, enabled)).await
}

#[tauri::command]
async fn agent_set_model(
    window: tauri::Webview,
    app: tauri::AppHandle,
    project: String,
    agent: String,
    session: String,
    model: String,
) -> Result<serde_json::Value, String> {
    let _write = windows::agent(&window, &project, &agent, &session)?;
    blocking(move || {
        let chat = agents::backend::Chat { project: &project, agent: &agent, session: &session };
        agents::backend::of(&chat).set_model(&app, &chat, &model)
    }).await
}

#[tauri::command]
async fn agent_set_mode(
    window: tauri::Webview,
    app: tauri::AppHandle,
    project: String,
    agent: String,
    session: String,
    mode: String,
    simple: Option<bool>,
) -> Result<serde_json::Value, String> {
    let _write = windows::agent(&window, &project, &agent, &session)?;
    blocking(move || agents::set_mode(&app, &project, &agent, &session, &mode, simple.unwrap_or_default())).await
}

#[tauri::command]
async fn agent_status(
    app: tauri::AppHandle,
    project: String,
    agent: String,
    session: String,
) -> Result<agents::AgentProcessStatus, String> {
    blocking(move || agents::status(&app, &project, &agent, &session)).await
}

#[tauri::command]
async fn list_directory(repo: String, path: String) -> Result<Vec<files::DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || files::list_directory(Path::new(&repo), &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn search_directory(repo: String, query: String) -> Result<files::DirSearch, String> {
    tauri::async_runtime::spawn_blocking(move || files::search_directory(Path::new(&repo), &query))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_change(repo: String, path: String, mode: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let full = fs_edit::project_file(Path::new(&repo), &path)?;
        match mode.as_str() {
            "default" => files::open_with_default(&full),
            "editor" => crate::editor::open_file_in_editor(&full, "default", None),
            other if crate::editor::is_agent(other) => {
                crate::editor::open_in_editor(Path::new(&repo), other, None)
            }
            other => crate::editor::open_file_in_editor(&full, other, None),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Shrinks the icon enough to fit a yellow ring, so a dev window is obvious on the taskbar.
#[cfg(debug_assertions)]
fn dev_taskbar_icon(icon: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let width = icon.width() as usize;
    let height = icon.height() as usize;
    let source = icon.rgba();
    let outline = (width.min(height) / 13).max(2);
    if width < 3
        || height < 3
        || outline * 2 >= width
        || outline * 2 >= height
        || source.len() < width * height * 4
    {
        return tauri::image::Image::new_owned(source.to_vec(), icon.width(), icon.height());
    }

    let inner_w = width - outline * 2;
    let inner_h = height - outline * 2;
    let mut scaled = vec![0u8; width * height * 4];
    for y in 0..inner_h {
        for x in 0..inner_w {
            let sx = (x as f32 + 0.5) * width as f32 / inner_w as f32 - 0.5;
            let sy = (y as f32 + 0.5) * height as f32 / inner_h as f32 - 0.5;
            let pixel = sample_rgba(source, width, height, sx, sy);
            let dest = ((y + outline) * width + (x + outline)) * 4;
            scaled[dest..dest + 4].copy_from_slice(&pixel);
        }
    }

    let mut distance = vec![u16::MAX / 2; width * height];
    for index in 0..width * height {
        if scaled[index * 4 + 3] > 16 {
            distance[index] = 0;
        }
    }
    chamfer(&mut distance, width, height);

    let mut rgba = vec![0u8; width * height * 4];
    let yellow = [255.0_f32, 204.0, 0.0];
    for index in 0..width * height {
        let dist = distance[index] as f32 / 3.0;
        let ring = (outline as f32 + 0.75 - dist).clamp(0.0, 1.0);
        let base = index * 4;
        let src_a = scaled[base + 3] as f32 / 255.0;
        let out_a = src_a + ring * (1.0 - src_a);
        if out_a <= 0.0 {
            continue;
        }
        for channel in 0..3 {
            let mixed =
                scaled[base + channel] as f32 * src_a + yellow[channel] * ring * (1.0 - src_a);
            rgba[base + channel] = (mixed / out_a).round().clamp(0.0, 255.0) as u8;
        }
        rgba[base + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    }

    tauri::image::Image::new_owned(rgba, icon.width(), icon.height())
}

#[cfg(debug_assertions)]
fn sample_rgba(source: &[u8], width: usize, height: usize, x: f32, y: f32) -> [u8; 4] {
    let x = x.clamp(0.0, (width - 1) as f32);
    let y = y.clamp(0.0, (height - 1) as f32);
    let x0 = x.floor() as usize;
    let y0 = y.floor() as usize;
    let x1 = (x0 + 1).min(width - 1);
    let y1 = (y0 + 1).min(height - 1);
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;
    let mut pixel = [0.0_f32; 4];
    for (weight_x, sx) in [(1.0 - tx, x0), (tx, x1)] {
        for (weight_y, sy) in [(1.0 - ty, y0), (ty, y1)] {
            let index = (sy * width + sx) * 4;
            let weight = weight_x * weight_y;
            for channel in 0..4 {
                pixel[channel] += source[index + channel] as f32 * weight;
            }
        }
    }
    pixel.map(|channel| channel.round().clamp(0.0, 255.0) as u8)
}

/// Chamfer distance (orthogonal 3, diagonal 4) so the ring follows the icon shape.
#[cfg(debug_assertions)]
fn chamfer(distance: &mut [u16], width: usize, height: usize) {
    for y in 0..height {
        for x in 0..width {
            let index = y * width + x;
            let mut best = distance[index];
            if x > 0 {
                best = best.min(distance[index - 1].saturating_add(3));
            }
            if y > 0 {
                best = best.min(distance[index - width].saturating_add(3));
                if x > 0 {
                    best = best.min(distance[index - width - 1].saturating_add(4));
                }
                if x + 1 < width {
                    best = best.min(distance[index - width + 1].saturating_add(4));
                }
            }
            distance[index] = best;
        }
    }
    for y in (0..height).rev() {
        for x in (0..width).rev() {
            let index = y * width + x;
            let mut best = distance[index];
            if x + 1 < width {
                best = best.min(distance[index + 1].saturating_add(3));
            }
            if y + 1 < height {
                let below = index + width;
                best = best.min(distance[below].saturating_add(3));
                if x + 1 < width {
                    best = best.min(distance[below + 1].saturating_add(4));
                }
                if x > 0 {
                    best = best.min(distance[below - 1].saturating_add(4));
                }
            }
            distance[index] = best;
        }
    }
}

/// Keep the instance lock, plugin stores and webview data separate from release.
#[cfg(debug_assertions)]
fn separate_dev_instance(context: &mut tauri::Context<tauri::Wry>) {
    let config = context.config_mut();
    config.identifier.push_str(".dev");
    #[cfg(windows)]
    for window in &mut config.app.windows {
        window.data_directory = Some(std::path::PathBuf::from("webview-dev"));
        window.title = format!("{} (dev)", window.title);
    }
}

/// WebView2 draws its own find bar for Ctrl+F. Browser accelerator keys include
/// that bar, plus print, reload, and browser zoom. Turning them off leaves the
/// keystrokes for the page, where the editor, terminal, and panels find instead.
#[cfg(windows)]
fn disable_webview_find(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;
    if let Err(error) = window.with_webview(|platform| {
        let controller = platform.controller();
        let disabled = (|| -> windows_core::Result<()> {
            let core = unsafe { controller.CoreWebView2() }?;
            let settings = unsafe { core.Settings() }?;
            let settings = settings.cast::<ICoreWebView2Settings3>()?;
            unsafe { settings.SetAreBrowserAcceleratorKeysEnabled(false) }?;
            Ok(())
        })();
        if let Err(error) = disabled {
            eprintln!("ce-ade could not disable the webview find bar: {error}");
        }
    }) {
        eprintln!("ce-ade could not reach the webview to disable find: {error}");
    }
}

/// Debug builds listen for F12 after browser accelerators are turned off.
#[tauri::command]
fn open_devtools(window: tauri::Webview) {
    #[cfg(debug_assertions)]
    window.open_devtools();
    #[cfg(not(debug_assertions))]
    let _ = window;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    separate_dev_instance(&mut context);
    #[cfg(debug_assertions)]
    if std::env::var("CE_ADE_DEV_HIDDEN").as_deref() == Ok("1") {
        for window in &mut context.config_mut().app.windows {
            window.visible = false;
            window.focus = false;
        }
    }

    let main_mode = cli::accept_current("main");
    // Build a visible-requested Dumb launch ourselves so it can paint before showing.
    // Leave intentionally hidden debug launches under the normal Tauri configuration.
    let deferred_main = context.config_mut().app.windows.iter_mut()
        .find(|window| window.label == "main" && window.visible && main_mode == Some(cli::Mode::Dumb))
        .map(|window| {
            window.create = false;
            window.clone()
        });
    let mut builder = tauri::Builder::default();
    // Registered first so a second launch exits before the other plugins start.
    // Its folder arguments are delivered to this window.
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        if let [_, source, flag, mode] = args.as_slice()
            && source == daemon::tray::FROM_TRAY && flag == "--mode"
        {
            let app = app.clone();
            let mode = mode.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = windows::open_from_tray(app, mode) {
                    eprintln!("Cannot open window from tray: {error}");
                }
            });
            return;
        }
        if let Some(window) = windows::target(app) {
            cli::accept(window.label(), &args, Path::new(&cwd), true);
            let _ = app.emit_to(window.label(), "cli-open", ());
            if app.config().app.windows.iter().any(|window| window.visible) {
                let _ = reveal_main(&window);
            }
        }
    }));
    // Suppress only Edge's built-in menu. Pages still receive contextmenu
    // events for their own actions, including in child webviews.
    #[cfg(windows)]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("webview-context-menu")
            .on_webview_ready(|webview| {
                if let Err(error) = webview.with_webview(|platform| {
                    let result = unsafe {
                        platform.controller().CoreWebView2()
                            .and_then(|core| core.Settings())
                            .and_then(|settings| settings.SetAreDefaultContextMenusEnabled(false))
                    };
                    if let Err(error) = result {
                        eprintln!("ce-ade could not disable the WebView2 context menu: {error}");
                    }
                }) {
                    eprintln!("ce-ade could not reach the webview to disable its context menu: {error}");
                }
            })
            .build(),
    );
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            app.manage(windows::MainMode(main_mode));
            code_graph::Service::start(app.handle())?;
            if let Some(config) = deferred_main {
                tauri::WebviewWindowBuilder::from_config(app, &config)?
                    .visible(false)
                    .focused(false)
                    .initialization_script("window.__ceDumbMain = true;")
                    .build()?;
            }
            let _ = app_settings::with_settings_lock(|| app_storage::migrate(app.handle(),"",""));
            settings_backup::start(app.handle().clone());
            browser::install(app.handle());
            agent_questions::install(app.handle());
            agents::install_emitter(app.handle().clone());
            let plans_app = app.handle().clone();
            std::thread::spawn(move || {
                agent_plans::cleanup(&plans_app);
            });
            let _ = app_settings::app_settings(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                windows::configure(&window)?;
            }
            #[cfg(debug_assertions)]
            {
                let feedback = Arc::new(dev_feedback::DevFeedback::enabled_with_app(
                    app.handle().clone(),
                ));
                if let Err(error) = dev_feedback::start(Arc::clone(&feedback)) {
                    eprintln!("ce-ade dev feedback bridge did not start: {error}");
                }
                app.manage(feedback);
            }
            #[cfg(not(debug_assertions))]
            {
                app.manage(Arc::new(dev_feedback::DevFeedback::disabled()));
            }
            if let Err(error) = task_bridge::start(app.handle().clone()) {
                eprintln!("ce-ade tasks MCP did not start: {error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let label = window.label().to_owned();
                if let Some(settings) = window.app_handle().get_webview_window(&format!("settings-{label}")) {
                    let _ = settings.close();
                }
                if let Some(modes) = window.app_handle().get_webview_window(&format!("modes-{label}")) {
                    let _ = modes.close();
                }
                cli::take(&label);
                windows::release(&label);
                browser::release_window(&label);
                browser_devtools::release_windows(window.app_handle(), &label);
                let _ = window.emit("writer-changed", ());
                let last = windows::last_workspace(window.app_handle(), &label);
                tauri::async_runtime::spawn_blocking(move || watcher::release_window(&label));
                // Detached browser windows must not keep the runtime alive.
                if last {
                    window.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            usage::usage_snapshot,
            provider_usage::provider_usage,
            drag_folder,
            git_available,
            git::sync_token::github_sync_auth,
            git::sync_token::set_github_sync_token,
            git_settings,
            save_git_settings,
            git_sign_in,
            git_sign_out,
            git_cancel_sign_in,
            app_settings,
            save_app_settings,
            app_release,
            app_executable,
            preview_app_settings,
            settings_backup::backup_settings_now,
            app_storage::migration_status,
            theme_css,
            patch_app_settings,
            app_settings::set_code_mode,
            app_settings::set_code_graph,
            code_graph_status,
            code_graph_panel,
            rebuild_code_graph,
            refresh_code_graph,
            codemode::journal::code_progress,
            codemode::journal::code_decide,
            workspace_state,
            save_workspace_state,
            standalone_document,
            windows::open_settings_window,
            windows::open_modes_window,
            windows::new_window,
            windows::set_window_mode,
            windows::window_activity,
            windows::conversation_access,
            take_cli_open,
            openai_configured,
            ai_settings,
            save_ai_settings,
            list_openai_models,
            ai_chat_status,
            decision_models::decision_model_key,
            save_ai_chat_key,
            clear_ai_chat_key,
            ai_chat_models,
            ai_chat_gateway_key,
            ai_chat_gateway_start,
            ai_chat_gateway_abort,
            ai_chat_send,
            ai_chat_complete,
            ai_chat_cancel,
            chat_mode::chat_mode,
            ai_chat_list,
            ai_chat_load,
            ai_chat_save,
            ai_chat_delete,
            ai_chat_rename,
            ai_chat_mark_read,
            agent_transcripts::agent_transcripts,
            agent_transcripts::summarize_saved_chat,

            app_storage::transcript_settings,
            list_agent_models,
            agent_models::models_dev_catalog,
            agent_models::gateway_model_dates,
            agent_advertised_models,
            probe_agent_models,
            agent_cli_versions,
            agent_cli_auth,
            update_agent_cli,
            discover_repos,
            repo_statuses,
            review_files,
            review_pair,
            repo_diff,
            file_diff,
            repo_graph,
            commit_diff,
            file_history,
            file_commit_patch,
            vault_index_update,
            vault_search,
            vault_run_begin,
            vault_run_finish,
            vault_run_mark,
            vault_run_undo,
            vault_run_list,
            vault_run_text,
            vault_run_apply,
            knowledge_complete,
            knowledge_cancel,
            list_branches,
            checkout_branch,
            create_branch,
            delete_branch,
            search_repos,
            generate_commit_message,
            batch_pull,
            batch_push,
            batch_commit,
            publish_repo,
            publish_gist,
            open_in_editor,
            open_merge_in_editor,
            finish_merge,
            abort_merge,
            open_in_terminal,
            reveal_in_explorer,
            init_repo,
            create_project,
            clone_repo,
            list_github_repos,
            list_github_gists,
            list_github_issues,
            list_pull_requests,
            pull_request_detail,
            pull_request_counts,
            create_pull_request,
            merge_pull_request,
            review_pull_request,
            comment_pull_request,
            update_pull_request,
            set_pull_request_draft,
            checkout_pull_request,
            generate_pull_request_description,
            open_github_url,
            delete_path,
            list_stashes,
            stash_paths,
            show_stash,
            apply_stash,
            drop_stash,
            stash_files,
            stash_file_sides,
            keep_stash_file,
            discard_change,
            discard_changes,
            restore_commit,
            restore_all_stashes,
            drop_all_stashes,
            last_commit,
            go_back_preview,
            go_to_commit,
            match_remote,
            uncommit_last,
            amend_commit,
            branch_from_commit,
            cherry_pick,
            last_undo,
            undo_last_action,
            ignore_change,
            reveal_change,
            open_change,
            list_directory,
            search_directory,
            head_file,
            read_text_file,
            read_approval_script,
            write_text_file,
            read_binary_file,
            stat_path,
            folders_present,
            create_file,
            create_folder,
            move_sources,
            rename_project_path,
            delete_project_path,
            import_paths,
            copy_file_paths,
            clipboard_file_paths,
            index_project,
            index_status,
            index_ignore,
            suggestion_ignored,
            explorer_ignore_marks,
            save_index_ignore,
            quick_open,
            mention_search,
            mention_search_projects,
            indexed_files,
            find_symbol_exports,
            search_text,
            search_projects,
            cancel_search,
            replace_in_files,
            watch_project,
            unwatch_project,
            terminal_shells,
            terminal_open,
            terminal_write,
            terminal_resize,
            terminal_close,
            lsp_start,
            lsp_send,
            lsp_initialize,
            lsp_request,
            lsp_cancel,
            lsp_document_open,
            lsp_document_change,
            lsp_document_save,
            lsp_document_close,
            lsp_files_changed,
            lsp_apply_edit_reply,
            lsp_shutdown,
            lsp_stop,
            stop_project_runtime,
            lsp_stop_project,
            lsp_detect,
            discover_mcp_servers,
            project_ade,
            project_identity::resolve_project_identity,
            project_identity::bind_project_identity,
            plugins::plugins_list,
            plugins::plugin_preview,
            plugins::plugin_install,
            plugins::plugin_cancel,
            plugins::services::plugin_service,
            plugins::plugin_change,
            plugins::plugin_context,
            plugins::memory::plugin_memory,
            plugins::retention::plugin_retention,
            plugins::compression::plugin_compress,
            skills_list,
            skill_body,
            skill_move,
            skill_market_search,
            skill_market_local,
            skill_market_preview,
            skill_market_install,
            skill_market_install_local,
            task_run,
            task_run_discovered,
            task_stop,
            task_log,
            task_snapshot,
            workspace_discover,
            validation_run,
            validation_cancel,
            agent_runtime_status,
            agent_sessions,
            agent_session_presence,
            agent_session_ensure,
            agent_session_reopen,
            agent_session_new,
            agent_session_close,
            agent_session_delete,
            agent_session_discard_empty,
            agent_live_sessions,
            agent_session_worktree,
            agent_session_rename,
            agent_session_summary,
            generate_chat_title,
            agent_session_history,
            agent_history_search,
            agent_recent_sessions,
            agent_history_detail,
            agent_history_context,
            agent_session_truncate,
            agent_path_blocked,
            all_projects_workspace,
            project_group_workspace,
            save_agent_media,
            swarm_prompt,
            swarm_cleanup,
            linked_worktree_names, list_worktrees, worktree_status, create_worktree, lock_worktree, unlock_worktree, remove_worktree,
            swarm_worktree_tasks,
            swarm_control,
            swarm_recovery,
            swarm_active,
            swarm_wait,
            agent_prompt,
            cheap_prompt,
            pipeline_prompt,
            cheap_active,
            agent_permission_respond,
            agent_allow_all_chat,
            agent_running_turns,
            agent_join,
            agent_service_status,
            agent_service_stop,
            agent_service_close_keep,
            agent_service_diagnostics,
            agent_service_start,
            agent_service_ping,
            agent_service_clear_error,
            agent_service_test_models,
            agent_service_test_prompt,
            agent_service_test_matrix,
            agent_service_test_matrix_cancel,
            agent_plans::agent_plans_list,
            agent_plans::agent_plan_save,
            agent_plans::agent_plan_delete,
            agent_question_respond,
            agent_cancel,
            agent_set_model,
            agent_session_computer_use,
            agent_set_mode,
            agent_status,
            dev_feedback_probe,
            dev_feedback::pick_dev_component,
            computer::pick_window_element,
            dev_feedback_push,
            open_devtools,
            browser_devtools::browser_window,
            browser::browser_open,
            browser::browser_layout,
            browser::browser_navigate,
            browser::browser_reload,
            browser::browser_clear_data,
            browser::browser_zoom,
            browser::browser_close,
            browser::browser_reply,
            browser::browser_open_external,
            browser::browser_devtools,
            browser_devtools::browser_devtools_capabilities,
            browser_devtools::browser_debug_preference,
            browser_devtools::browser_devtools_open,
            browser_devtools::browser_devtools_close,
            browser_devtools::browser_surface_layout,
            browser::browser_pick,
            browser::browser_reference,
            browser::browser_pick_cancel,
            browser::browser_sync_tabs
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                agent_cli::shutdown_catalog();
                agents::native::shutdown();
                agents::remote::shutdown(app_settings::keep_agents_running(_app));
                _app.state::<code_graph::Service>().stop();
                browser::shutdown();
                agent_questions::shutdown();
                agents::stop_all();
                tasks::stop_all();
                validation::cancel_all();
                terminal::close_all();
                plugins::services::shutdown();
                lsp::stop_all();
                #[cfg(debug_assertions)]
                dev_feedback::clear_port_file();
            }
        });
}

#[cfg(all(test, debug_assertions))]
mod dev_icon_tests {
    use super::dev_taskbar_icon;

    #[test]
    fn dev_icon_keeps_the_mark_and_adds_a_yellow_ring() {
        let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")).unwrap();
        let outlined = dev_taskbar_icon(&icon);
        let width = outlined.width() as usize;
        let height = outlined.height() as usize;
        let rgba = outlined.rgba();
        let center = ((height / 2) * width + width / 2) * 4;
        assert!(
            rgba[center + 2] > 200 && rgba[center] < 170,
            "center should stay on the accent slash"
        );

        let mut yellow = 0;
        for pixel in rgba.chunks_exact(4) {
            if pixel[0] > 220 && pixel[1] > 160 && pixel[1] < 230 && pixel[2] < 40 && pixel[3] > 200
            {
                yellow += 1;
            }
        }
        assert!(yellow > 1000, "yellow ring pixels: {yellow}");
    }
}
