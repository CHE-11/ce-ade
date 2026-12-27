//! The Knowledge vault: a local search index, undoable AI edits, and read-only tools for its chats.
//!
//! Everything here stays on this computer. The index is a cache that can be deleted at any time.
mod index;
mod mcp;
mod note;
mod runs;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};

pub(crate) use index::{Hit, Match};
pub(crate) use mcp::agent_server;
pub use mcp::{MCP_FLAG, serve};
pub(crate) use runs::{Change, FileText, Run, Undone};

use tauri::Manager;

/// The first Knowledge chat of each provider. Chats made later add an ID to it.
const SESSION: &str = "knowledge-vault";
const DIR: &str = ".ce-ade-vault";
const MAX_NOTE_BYTES: u64 = 2 * 1024 * 1024;

/// Whether a chat belongs to the Knowledge workspace. Keep in step with `isKnowledgeSession` in knowledge-vault.ts.
pub(crate) fn is_session(name: &str) -> bool {
    name.strip_prefix(SESSION).is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
}

fn is_note(path: &str) -> bool {
    let name = path.to_ascii_lowercase();
    [".md", ".markdown", ".mdx"].iter().any(|end| name.ends_with(end))
}

/// Folders that never hold notes. Keep in step with `isHiddenVaultPath` in knowledge-wiki.ts.
fn hidden(relative: &str) -> bool {
    let first = relative.split('/').next().unwrap_or_default();
    [DIR, ".ce-ade", ".git", "node_modules", ".trash"].iter().any(|name| first.eq_ignore_ascii_case(name))
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    Some(path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/"))
}

/// The folder where removed notes go. It is a setting, so it can be outside `.ce-ade-vault`.
fn trash_folder(root: &Path) -> String {
    std::fs::read(root.join(DIR).join("settings.json")).ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value["trashFolder"].as_str().map(|text| text.replace('\\', "/").trim_matches('/').to_owned()))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| format!("{DIR}/trash"))
}

fn under(path: &str, folder: &str) -> bool {
    path.strip_prefix(folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// A short, stable file name for data kept about one vault.
fn key(root: &Path) -> String {
    use sha2::{Digest, Sha256};
    let text = crate::files::display_path(root).to_string_lossy().replace('\\', "/");
    let text = if cfg!(windows) { text.to_lowercase() } else { text };
    format!("{:x}", Sha256::digest(text.as_bytes()))[..32].to_owned()
}

fn open_root(path: &str) -> Result<PathBuf, String> {
    let root = Path::new(path).canonicalize().map_err(|error| format!("Could not open the vault: {error}"))?;
    if root.is_dir() { Ok(root) } else { Err("The vault is not a folder.".into()) }
}

fn mtime(meta: &std::fs::Metadata) -> u64 {
    meta.modified().ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_millis() as u64)
}

fn index_path(app: &tauri::AppHandle, root: &Path) -> Result<PathBuf, String> {
    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    Ok(cache.join("vault-index").join(format!("{}.sqlite", key(root))))
}

/// Before and after text can be private, so it is kept beside the app's own state and never in the vault.
fn runs_path(root: &Path) -> PathBuf {
    crate::app_settings::state_folder().join("vault-runs").join(key(root))
}

pub(crate) fn update_index(app: &tauri::AppHandle, root: &str, paths: Option<Vec<String>>) -> Result<usize, String> {
    let root = open_root(root)?;
    index::update(&index_path(app, &root)?, &root, paths.as_deref())
}

pub(crate) fn search(app: &tauri::AppHandle, root: &str, query: &str, current: Option<&str>, limit: usize) -> Result<Vec<Hit>, String> {
    let root = open_root(root)?;
    index::search(&index_path(app, &root)?, &root, query, current, Match::All, limit)
}

pub(crate) fn begin(root: &str, id: &str, label: &str, chat: Option<String>) -> Result<(), String> {
    let root = open_root(root)?;
    runs::begin(&runs_path(&root), &root, id, label, chat)
}

pub(crate) fn finish(root: &str, id: &str, late: bool) -> Result<Option<Run>, String> {
    let root = open_root(root)?;
    runs::finish(&runs_path(&root), &root, id, late)
}

pub(crate) fn mark(root: &str, paths: &[String]) -> Result<(), String> {
    runs::mark(&runs_path(&open_root(root)?), paths)
}

pub(crate) fn undo(root: &str, id: &str, paths: Option<&[String]>) -> Result<Undone, String> {
    let root = open_root(root)?;
    runs::undo(&runs_path(&root), &root, id, paths)
}

pub(crate) fn list(root: &str) -> Result<Vec<Run>, String> {
    runs::list(&runs_path(&open_root(root)?))
}

pub(crate) fn text(root: &str, id: &str, path: &str) -> Result<FileText, String> {
    let root = open_root(root)?;
    runs::text(&runs_path(&root), &root, id, path)
}

pub(crate) fn apply(root: &str, id: &str, label: &str, changes: Vec<Change>) -> Result<Run, String> {
    let root = open_root(root)?;
    runs::apply(&runs_path(&root), &root, id, label, changes)
}
