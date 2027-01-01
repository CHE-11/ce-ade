use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use grep_matcher::Matcher as _;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::overrides::{Override, OverrideBuilder};
use ignore::{DirEntry, Match, WalkBuilder, WalkState};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const MAX_INDEXED_FILES: usize = 250_000;
/// How many discovered files to collect before emitting `index-progress`.
const INDEX_PROGRESS_EVERY: usize = 200;
const MAX_SEARCH_MATCHES: usize = 20_000;
const MAX_SEARCH_FILE_BYTES: u64 = 4 * 1024 * 1024;
const HIT_BATCH: usize = 64;
const PREVIEW_CHARS: usize = 240;
const PREVIEW_LEAD: usize = 60;
const ALWAYS_SKIPPED: &[&str] = &[".git", "node_modules", ".hg", ".svn"];
const MAX_INDEX_IGNORE_BYTES: usize = 256 * 1024;
const INDEX_IGNORE_FILE: &str = "index.ignore";

/// In-flight content searches. Cancelling a token stops that walk and leaves the others running.
static SEARCH_TOKENS: LazyLock<Mutex<HashSet<u64>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn search_active(token: u64) -> bool {
    SEARCH_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains(&token)
}

fn search_begin(token: u64) {
    SEARCH_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(token);
}

fn search_end(token: u64) {
    SEARCH_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&token);
}
static INDEX_GENERATION: AtomicU64 = AtomicU64::new(0);
static INDEX_JOBS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Default)]
struct ProjectIndex {
    files: Vec<String>,
    hidden: HashSet<String>,
    /// Parent directories of `files`, filled on the first folder mention.
    folders: Vec<String>,
    folders_ready: bool,
    /// Files and folders the agent is allowed to see, rebuilt when the index or ignore rules change.
    allowed_files: Vec<String>,
    allowed_folders: Vec<String>,
    allowed_ready: bool,
    allowed_stamp: crate::agent_ignore::RootStamp,
    ready: bool,
    truncated: bool,
    started_at_ms: Option<u64>,
    started_at: Option<Instant>,
    last_indexed_at_ms: Option<u64>,
    duration_ms: Option<u64>,
    ignore_set: Option<Gitignore>,
    generation: u64,
    cancelled: Arc<AtomicBool>,
}

fn indexes() -> &'static Mutex<HashMap<String, ProjectIndex>> {
    static INDEXES: OnceLock<Mutex<HashMap<String, ProjectIndex>>> = OnceLock::new();
    INDEXES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, ProjectIndex>> {
    indexes()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn project_key(project: &Path) -> String {
    let text = crate::files::display_path(project)
        .display()
        .to_string()
        .replace('\\', "/");
    let trimmed = text.trim_end_matches('/');
    if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub project: String,
    pub ready: bool,
    pub count: usize,
    pub truncated: bool,
    pub started_at_ms: Option<u64>,
    pub last_indexed_at_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub current_file: Option<String>,
}

fn timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn entry_status(project: String, entry: &ProjectIndex) -> IndexStatus {
    IndexStatus {
        project,
        ready: entry.ready,
        count: entry.files.len(),
        truncated: entry.truncated,
        started_at_ms: entry.started_at_ms,
        last_indexed_at_ms: entry.last_indexed_at_ms,
        duration_ms: entry.duration_ms,
        current_file: None,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickOpenHit {
    pub path: String,
    pub score: u32,
    /// Character indices in `path` that matched the query.
    pub indices: Vec<u32>,
}

/// A file or directory hit for `@` mentions.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionHit {
    pub path: String,
    pub score: u32,
    /// Character indices in `path` that matched the query.
    pub indices: Vec<u32>,
    pub folder: bool,
}

/// Which paths an `@` mention lists. `folders` is the `@/` and `@dir:` form.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MentionKind {
    #[default]
    All,
    Files,
    Folders,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    /// Comma-separated globs. Empty searches every indexed file.
    pub include: String,
    pub exclude: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    /// One-based.
    pub line: u64,
    /// One-based UTF-16 column of the first match, as Monaco counts it.
    pub column: u32,
    pub preview: String,
    /// UTF-16 `[start, end)` ranges inside `preview`.
    pub ranges: Vec<[u32; 2]>,
    /// Saved project folder. Empty when the search covered one project.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub project: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchBatch {
    token: u64,
    hits: Vec<SearchHit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSummary {
    pub token: u64,
    pub files: usize,
    pub matches: usize,
    pub truncated: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceSummary {
    pub files: usize,
    pub replacements: usize,
    pub failed: Vec<String>,
}

fn skipped(value: &str) -> bool {
    value.split(['/', '\\']).any(|part| {
        !part.is_empty()
            && ALWAYS_SKIPPED
                .iter()
                .any(|skip| skip.eq_ignore_ascii_case(part))
    })
}

fn relative_of(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let text = relative.to_string_lossy().replace('\\', "/");
    (!text.is_empty()).then_some(text)
}

fn build_index_ignore(root: &Path, text: &str, project_text: &str) -> Result<Gitignore, String> {
    let mut builder = GitignoreBuilder::new(root);
    for (source, rules) in [("application", text), ("project", project_text)] {
        for (line_number, line) in rules.lines().enumerate() {
            builder.add_line(None, line).map_err(|error| {
                format!("Invalid {source} index ignore rule on line {}: {error}", line_number + 1)
            })?;
        }
    }
    builder.build().map_err(|error| error.to_string())
}

fn project_index_ignore(project: &Path) -> Result<String, String> {
    crate::ignore_files::INDEX.read(project)
}

fn index_ignore_for_project(app: &AppHandle, project: &Path) -> Result<Gitignore, String> {
    build_index_ignore(project, &index_ignore(app)?, &project_index_ignore(project)?)
}

pub fn index_ignore(app: &AppHandle) -> Result<String, String> {
    let folder = crate::app_settings::settings_folder(app)?;
    let path = crate::app_storage::local_copy(&Path::new(&folder).join(INDEX_IGNORE_FILE),&crate::app_storage::local().join(INDEX_IGNORE_FILE))?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(format!("Couldn't read {}: {error}", path.display())),
    };
    if bytes.len() > MAX_INDEX_IGNORE_BYTES {
        return Err(format!("{} exceeds the 256 KB limit.", path.display()));
    }
    String::from_utf8(bytes).map_err(|error| format!("{} is not UTF-8: {error}", path.display()))
}

pub fn save_index_ignore(app: &AppHandle, text: &str) -> Result<(), String> {
    if text.len() > MAX_INDEX_IGNORE_BYTES {
        return Err("Index ignore rules exceed the 256 KB limit.".into());
    }
    build_index_ignore(Path::new("."), text, "")?;
    let folder = crate::app_settings::settings_folder(app)?;
    let path = crate::app_storage::local_copy(&Path::new(&folder).join(INDEX_IGNORE_FILE),&crate::app_storage::local().join(INDEX_IGNORE_FILE))?;
    fs::create_dir_all(crate::app_storage::local()).map_err(|e|e.to_string())?;
    fs::write(&path, text).map_err(|error| format!("Couldn't save {}: {error}", path.display()))?;
    invalidate_all();
    let _ = app.emit("index-ignore-changed", ());
    Ok(())
}

pub fn invalidate_all() {
    for entry in lock().values_mut() {
        entry.ready = false;
        entry.started_at_ms = None;
        entry.cancelled.store(true, Ordering::Relaxed);
    }
}

fn walker(root: &Path, overrides: Option<Override>, ignore_set: Option<Gitignore>) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .require_git(false)
        .follow_links(false)
        .threads(
            (std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                / 2)
                .clamp(2, 4),
        );
    if let Some(overrides) = overrides {
        builder.overrides(overrides);
    }
    let root_for_filter = root.to_path_buf();
    builder.filter_entry(move |entry: &DirEntry| {
        if entry.depth() == 0 {
            return true;
        }
        let name = entry.file_name().to_string_lossy();
        let relative = relative_of(&root_for_filter, entry.path()).unwrap_or_default();
        !skipped(&name)
            && !skipped(&relative)
            && !matches!(
                ignore_set.as_ref().map(|set| set.matched_path_or_any_parents(
                    entry.path(),
                    entry.file_type().is_some_and(|kind| kind.is_dir()),
                )),
                Some(Match::Ignore(_))
            )
    });
    builder
}

#[cfg(test)]
fn walk_files(root: &Path) -> (Vec<String>, bool) {
    let (files, truncated, _) = walk_files_with(root, &|_, _| {}, &AtomicBool::new(false), None);
    (files, truncated)
}

fn walk_files_with(
    root: &Path,
    progress: &(dyn Fn(usize, &str) + Sync),
    cancelled: &AtomicBool,
    ignore_set: Option<Gitignore>,
) -> (Vec<String>, bool, HashSet<String>) {
    let found = Mutex::new(Vec::new());
    let hidden = Mutex::new(HashSet::new());
    let count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    walker(root, None, ignore_set).build_parallel().run(|| {
        Box::new(|entry| {
            if cancelled.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if crate::files::is_hidden(|| entry.metadata().ok())
                && let Some(path) = relative_of(root, entry.path())
            {
                hidden.lock().unwrap_or_else(|e| e.into_inner()).insert(path);
            }
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return WalkState::Continue;
            }
            if count.fetch_add(1, Ordering::Relaxed) >= MAX_INDEXED_FILES {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            if let Some(relative) = relative_of(root, entry.path()) {
                let progress_file = {
                    let mut files = found
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    files.push(relative);
                    let seen = files.len();
                    seen.is_multiple_of(INDEX_PROGRESS_EVERY)
                        .then(|| (seen, files[seen - 1].clone()))
                };
                if let Some((seen, current_file)) = progress_file {
                    progress(seen, &current_file);
                }
            }
            WalkState::Continue
        })
    });
    let mut files = found
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    files.sort_by_cached_key(|path| path.to_lowercase());
    let hidden = hidden.into_inner().unwrap_or_else(|e| e.into_inner());
    (files, truncated.load(Ordering::Relaxed), hidden)
}

/// Walks the project and replaces its file list. Emits `index-ready` when done.
pub fn index_project(app: &AppHandle, project: &Path) -> Result<IndexStatus, String> {
    if !project.is_dir() {
        return Err(format!(
            "Project folder does not exist: {}",
            project.display()
        ));
    }
    let key = project_key(project);
    let job = INDEX_JOBS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .entry(key.clone())
        .or_default()
        .clone();
    let _job = job.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let ignore_set = index_ignore_for_project(app, project)?;
    let generation = INDEX_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let cancelled = Arc::new(AtomicBool::new(false));
    let started_at_ms = timestamp_ms();
    let previous_indexed_at_ms = {
        let mut map = lock();
        let entry = map.entry(key.clone()).or_default();
        if entry.ready {
            return Ok(entry_status(key, entry));
        }
        entry.cancelled.store(true, Ordering::Relaxed);
        entry.cancelled = cancelled.clone();
        entry.generation = generation;
        entry.ready = false;
        entry.started_at_ms = Some(started_at_ms);
        entry.started_at = Some(Instant::now());
        entry.last_indexed_at_ms
    };
    let _ = app.emit(
        "index-progress",
        IndexStatus {
            project: key.clone(),
            ready: false,
            count: 0,
            truncated: false,
            started_at_ms: Some(started_at_ms),
            last_indexed_at_ms: previous_indexed_at_ms,
            duration_ms: None,
            current_file: None,
        },
    );
    let progress_app = app.clone();
    let progress_key = key.clone();
    let last_progress = Mutex::new(
        Instant::now()
            .checked_sub(std::time::Duration::from_millis(200))
            .unwrap_or_else(Instant::now),
    );
    let (files, truncated, hidden) = walk_files_with(project, &|seen, current_file| {
        let current = lock()
            .get(&progress_key)
            .is_some_and(|entry| entry.generation == generation);
        if !current {
            return;
        }
        {
            let mut last = last_progress
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if last.elapsed() < std::time::Duration::from_millis(150) {
                return;
            }
            *last = Instant::now();
        }
        let _ = progress_app.emit(
            "index-progress",
            IndexStatus {
                project: progress_key.clone(),
                ready: false,
                count: seen,
                truncated: false,
                started_at_ms: Some(started_at_ms),
                last_indexed_at_ms: previous_indexed_at_ms,
                duration_ms: None,
                current_file: Some(current_file.to_string()),
            },
        );
    }, &cancelled, Some(ignore_set.clone()));
    let status = {
        let mut map = lock();
        let entry = map.entry(key.clone()).or_default();
        // A newer walk owns the slot. A missing slot (generation 0) still accepts this result,
        // so a watcher restart cannot drop a walk that already finished.
        if entry.generation > generation || cancelled.load(Ordering::Relaxed) {
            return Ok(entry_status(key, entry));
        }
        entry.generation = generation;
        entry.files = files;
        entry.hidden = hidden;
        invalidate_folders(entry);
        entry.ready = true;
        entry.truncated = truncated;
        entry.ignore_set = Some(ignore_set);
        entry.duration_ms = entry
            .started_at
            .take()
            .map(|started| started.elapsed().as_millis() as u64);
        entry.last_indexed_at_ms = Some(timestamp_ms());
        entry_status(key.clone(), entry)
    };
    app.state::<crate::code_graph::Service>().schedule(project,None);
    let _ = app.emit("index-ready", status.clone());
    Ok(status)
}

pub(crate) fn invalidate_project(project: &Path) {
    if let Some(entry) = lock().get_mut(&project_key(project)) {
        entry.ready = false;
        entry.cancelled.store(true, Ordering::Relaxed);
    }
}

pub fn index_status(project: &Path) -> IndexStatus {
    let key = project_key(project);
    let map = lock();
    match map.get(&key) {
        Some(entry) => entry_status(key, entry),
        None => IndexStatus {
            project: key,
            ready: false,
            count: 0,
            truncated: false,
            started_at_ms: None,
            last_indexed_at_ms: None,
            duration_ms: None,
            current_file: None,
        },
    }
}

pub(crate) fn is_ignored(project: &Path, relative: &str) -> bool {
    let name = relative.rsplit('/').next().unwrap_or(relative);
    if skipped(name) || skipped(relative) {
        return true;
    }
    let key = project_key(project);
    let map = lock();
    let Some(entry) = map.get(&key) else {
        return false;
    };
    let Some(set) = entry.ignore_set.as_ref() else {
        return false;
    };
    let full = project.join(relative);
    matches!(
        set.matched_path_or_any_parents(&full, full.is_dir()),
        Match::Ignore(_)
    )
}

pub fn apply_watcher_changes(project: &Path, changes: &[(String, bool)]) -> bool {
    let key = project_key(project);
    let mut map = lock();
    let Some(entry) = map.get_mut(&key) else {
        return false;
    };
    if !entry.ready {
        return false;
    }
    let mut changed = false;
    for (relative, structural) in changes {
        let full = project.join(relative);
        let name = relative.rsplit('/').next().unwrap_or(relative);
        let skip = skipped(name) || skipped(relative);
        let ignored = entry.ignore_set.as_ref().is_some_and(|set| {
            matches!(set.matched_path_or_any_parents(&full, full.is_dir()), Match::Ignore(_))
        });
        if !skip && !ignored && crate::files::is_hidden(|| full.symlink_metadata().ok()) {
            changed |= entry.hidden.insert(relative.clone());
        } else {
            changed |= entry.hidden.remove(relative);
        }
        let position = entry
            .files
            .binary_search_by(|probe| probe.to_lowercase().cmp(&relative.to_lowercase()));
        if full.is_file() && !skip && !ignored {
            if let Err(index) = position {
                if entry.files.len() < MAX_INDEXED_FILES {
                    entry.files.insert(index, relative.clone());
                    changed = true;
                }
            }
        } else if full.is_dir() {
            if skip || ignored || !*structural {
                continue;
            }
            entry.ready = false;
            entry.cancelled.store(true, Ordering::Relaxed);
            continue;
        } else {
            if let Ok(index) = position {
                entry.files.remove(index);
                changed = true;
            }
            let prefix = format!("{}/", relative.to_lowercase());
            entry.hidden.retain(|path| !path.to_lowercase().starts_with(&prefix));
            let before = entry.files.len();
            entry
                .files
                .retain(|file| !file.to_lowercase().starts_with(&prefix));
            if entry.files.len() != before {
                // A directory disappeared. A single path event cannot describe all removals.
                entry.ready = false;
                changed = true;
            }
        }
    }
    if changed {
        invalidate_folders(entry);
    }
    changed
}

fn invalidate_folders(entry: &mut ProjectIndex) {
    entry.folders.clear();
    entry.folders_ready = false;
    entry.allowed_ready = false;
}

pub(crate) fn invalidate_agent_rules(project: &Path) {
    if let Some(entry) = lock().get_mut(&project_key(project)) {
        entry.allowed_ready = false;
    }
}

fn ensure_allowed(project: &Path, entry: &mut ProjectIndex) {
    ensure_folders(entry);
    let stamp = crate::agent_ignore::root_stamp(project);
    if entry.allowed_ready && entry.allowed_stamp == stamp {
        return;
    }
    let blocked = crate::agent_ignore::matcher(project);
    entry.allowed_files = entry
        .files
        .iter()
        .filter(|path| !blocked(path, false))
        .cloned()
        .collect();
    entry.allowed_folders = entry
        .folders
        .iter()
        .filter(|path| !blocked(path, true))
        .cloned()
        .collect();
    entry.allowed_stamp = stamp;
    entry.allowed_ready = true;
}

fn ensure_folders(entry: &mut ProjectIndex) {
    if entry.folders_ready {
        return;
    }
    entry.folders = folders_of(&entry.files);
    entry.folders_ready = true;
}

/// Unique parent directories of indexed files, shallow paths first when sorted by name.
fn folders_of(files: &[String]) -> Vec<String> {
    let mut folders = HashSet::new();
    for file in files {
        let mut parent = file.as_str();
        while let Some(slash) = parent.rfind('/') {
            parent = &parent[..slash];
            if !folders.insert(parent.to_string()) {
                break;
            }
        }
    }
    let mut folders: Vec<String> = folders.into_iter().collect();
    folders.sort_unstable_by(|left, right| left.to_lowercase().cmp(&right.to_lowercase()));
    folders
}

fn score_paths(paths: &[String], pattern: &Pattern, recent: &[String]) -> Vec<(u32, usize)> {
    score_path_strs(paths.iter().map(|path| path.as_str()), pattern, recent)
}

fn score_mention_paths(paths: &[String], query: &str, recent: &[String]) -> Vec<(u32, usize)> {
    score_mention_strs(paths.iter().map(|path| path.as_str()), query, recent)
}

fn score_mention_refs(paths: &[&String], query: &str, recent: &[String]) -> Vec<(u32, usize)> {
    score_mention_strs(paths.iter().map(|path| path.as_str()), query, recent)
}

fn score_mention_strs<'a>(
    paths: impl Iterator<Item = &'a str>,
    query: &str,
    recent: &[String],
) -> Vec<(u32, usize)> {
    let prepared = crate::mention_match::PreparedQuery::new(query);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buffer = Vec::new();
    let mut scored = Vec::new();
    for (index, path) in paths.enumerate() {
        let Some(score) = prepared.score(path, &mut matcher, &mut buffer) else {
            continue;
        };
        let recent_bonus = recent
            .iter()
            .position(|item| item.eq_ignore_ascii_case(path))
            .map(|rank| 180u32.saturating_sub(rank as u32 * 6))
            .unwrap_or(0);
        let depth_penalty = path.bytes().filter(|byte| *byte == b'/').count() as u32 * 16;
        scored.push((score.saturating_add(recent_bonus).saturating_sub(depth_penalty), index));
    }
    scored
}

fn score_path_strs<'a>(
    paths: impl Iterator<Item = &'a str>,
    pattern: &Pattern,
    recent: &[String],
) -> Vec<(u32, usize)> {
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buffer = Vec::new();
    let mut name_buffer = Vec::new();
    let mut scored = Vec::new();
    for (index, path) in paths.enumerate() {
        let Some(score) = pattern.score(Utf32Str::new(path, &mut buffer), &mut matcher) else {
            continue;
        };
        let name = path.rsplit('/').next().unwrap_or(path);
        let name_bonus = pattern
            .score(Utf32Str::new(name, &mut name_buffer), &mut matcher)
            .map(|value| value / 2)
            .unwrap_or(0);
        let recent_bonus = recent
            .iter()
            .position(|item| item.eq_ignore_ascii_case(path))
            .map(|rank| 40u32.saturating_sub(rank as u32 * 2))
            .unwrap_or(0);
        let depth_penalty = path.matches('/').count() as u32;
        scored.push((
            (score + name_bonus + recent_bonus).saturating_sub(depth_penalty),
            index,
        ));
    }
    scored
}

fn match_indices(
    pattern: &Pattern,
    matcher: &mut Matcher,
    buffer: &mut Vec<char>,
    path: &str,
) -> Vec<u32> {
    let mut indices = Vec::new();
    pattern.indices(Utf32Str::new(path, buffer), matcher, &mut indices);
    indices.sort_unstable();
    indices.dedup();
    indices
}

fn path_inside(path: &str, folder: &str) -> bool {
    path.len() > folder.len()
        && path.as_bytes().get(folder.len()) == Some(&b'/')
        && path[..folder.len()].eq_ignore_ascii_case(folder)
}

fn folder_recent_bonus(folder: &str, recent: &[String]) -> u32 {
    recent
        .iter()
        .position(|item| path_inside(item, folder))
        .map(|rank| 20u32.saturating_sub(rank as u32))
        .unwrap_or(0)
}

pub fn quick_open(
    project: &Path,
    query: &str,
    limit: usize,
    recent: &[String],
) -> Vec<QuickOpenHit> {
    let key = project_key(project);
    let map = lock();
    let Some(entry) = map.get(&key) else {
        return Vec::new();
    };
    let limit = limit.clamp(1, 500);
    let query = query.trim();
    if query.is_empty() {
        let mut hits: Vec<QuickOpenHit> = recent
            .iter()
            .filter(|path| {
                entry
                    .files
                    .iter()
                    .any(|file| file.eq_ignore_ascii_case(path))
            })
            .take(limit)
            .map(|path| QuickOpenHit {
                path: path.clone(),
                score: 0,
                indices: Vec::new(),
            })
            .collect();
        for file in &entry.files {
            if hits.len() >= limit {
                break;
            }
            if recent.iter().all(|item| !item.eq_ignore_ascii_case(file)) {
                hits.push(QuickOpenHit {
                    path: file.clone(),
                    score: 0,
                    indices: Vec::new(),
                });
            }
        }
        return hits;
    }

    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut scored = score_paths(&entry.files, &pattern, recent);
    scored.sort_unstable_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| entry.files[left.1].len().cmp(&entry.files[right.1].len()))
    });
    scored.truncate(limit);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buffer = Vec::new();
    scored
        .into_iter()
        .map(|(score, index)| {
            let path = entry.files[index].clone();
            let indices = match_indices(&pattern, &mut matcher, &mut buffer, &path);
            QuickOpenHit {
                path,
                score,
                indices,
            }
        })
        .collect()
}

/// Files and folders for `@` mentions, narrowed to one kind by `@file:` or `@dir:`.
pub fn mention_search(
    project: &Path,
    query: &str,
    kind: MentionKind,
    limit: usize,
    recent: &[String],
) -> Vec<MentionHit> {
    let key = project_key(project);
    let mut map = lock();
    let Some(entry) = map.get_mut(&key) else {
        return Vec::new();
    };
    ensure_allowed(project, entry);
    mention_hits(&entry.allowed_files, &entry.allowed_folders, query, kind, limit, recent)
}

struct Ranked<'a> {
    score: u32,
    path: &'a str,
    folder: bool,
}

fn mention_hits(
    files: &[String],
    folders: &[String],
    query: &str,
    kind: MentionKind,
    limit: usize,
    recent: &[String],
) -> Vec<MentionHit> {
    let limit = limit.clamp(1, 500);
    let replaced;
    let query = query.trim();
    let query = if query.contains('\\') {
        replaced = query.replace('\\', "/");
        replaced.as_str()
    } else {
        query
    };
    // `@Explorer/con` scopes to folders named Explorer, then matches `con` inside them.
    if let Some((folder_query, name_query)) = path_mention_parts(query) {
        return path_mention_hits(
            files,
            folders,
            folder_query,
            name_query,
            kind,
            limit,
            recent,
        );
    }
    let query = query.trim_end_matches('/');
    if query.is_empty() {
        return match kind {
            MentionKind::All => empty_mentions(files, folders, recent, limit),
            MentionKind::Files => empty_files(files, recent, limit),
            MentionKind::Folders => empty_folders(folders, recent, limit),
        };
    }

    let mut ranked = Vec::new();
    if kind != MentionKind::Folders {
        for (score, index) in score_mention_paths(files, query, recent) {
            ranked.push(Ranked {
                score,
                path: &files[index],
                folder: false,
            });
        }
    }
    if kind != MentionKind::Files {
        for (score, index) in score_mention_paths(folders, query, recent) {
            ranked.push(Ranked {
                score: score.saturating_add(folder_recent_bonus(&folders[index], recent)),
                path: &folders[index],
                folder: true,
            });
        }
    }
    finish_mention_hits(ranked, limit, query)
}

/// `@Folder/name` when the query has a `/` and a non-empty folder side.
/// The last `/` splits the folder path from the file name being typed.
fn path_mention_parts(query: &str) -> Option<(&str, &str)> {
    let slash = query.rfind('/')?;
    let folder = query[..slash].trim();
    if folder.is_empty() {
        return None;
    }
    let name = query[slash + 1..].trim().trim_end_matches('/');
    Some((folder, name))
}

fn path_mention_hits<'a>(
    files: &'a [String],
    folders: &'a [String],
    folder_query: &str,
    name_query: &str,
    kind: MentionKind,
    limit: usize,
    recent: &[String],
) -> Vec<MentionHit> {
    let roots = resolve_mention_folders(folders, folder_query);
    if roots.is_empty() {
        // Fall back to a normal fuzzy search on the whole query so a mistyped folder still lists something.
        let combined = format!("{folder_query}/{name_query}");
        let combined = combined.trim_end_matches('/');
        let mut ranked = Vec::new();
        if kind != MentionKind::Folders {
            for (score, index) in score_mention_paths(files, combined, recent) {
                ranked.push(Ranked {
                    score,
                    path: &files[index],
                    folder: false,
                });
            }
        }
        if kind != MentionKind::Files {
            for (score, index) in score_mention_paths(folders, combined, recent) {
                ranked.push(Ranked {
                    score: score.saturating_add(folder_recent_bonus(&folders[index], recent)),
                    path: &folders[index],
                    folder: true,
                });
            }
        }
        return finish_mention_hits(ranked, limit, combined);
    }

    let scoped_files: Vec<&String> = if kind == MentionKind::Folders {
        Vec::new()
    } else {
        files
            .iter()
            .filter(|path| roots.iter().any(|root| path_inside(path, root)))
            .collect()
    };
    let scoped_folders: Vec<&String> = if kind == MentionKind::Files {
        Vec::new()
    } else {
        folders
            .iter()
            .filter(|path| roots.iter().any(|root| path_inside(path, root)))
            .collect()
    };

    if name_query.is_empty() {
        // `@dir:search/` keeps the matched folders. Bare `@Explorer/` lists what is inside them.
        if kind == MentionKind::Folders {
            return roots
                .iter()
                .take(limit)
                .map(|path| MentionHit {
                    path: (*path).to_string(),
                    score: 0,
                    indices: Vec::new(),
                    folder: true,
                })
                .collect();
        }
        return empty_path_mentions(&scoped_files, &scoped_folders, &roots, recent, limit);
    }

    let mut ranked = Vec::new();
    if kind != MentionKind::Folders {
        for (score, index) in score_mention_refs(&scoped_files, name_query, recent) {
            ranked.push(Ranked {
                score,
                path: scoped_files[index],
                folder: false,
            });
        }
    }
    if kind != MentionKind::Files {
        for (score, index) in score_mention_refs(&scoped_folders, name_query, recent) {
            ranked.push(Ranked {
                score: score.saturating_add(folder_recent_bonus(scoped_folders[index], recent)),
                path: scoped_folders[index],
                folder: true,
            });
        }
    }
    finish_mention_hits(ranked, limit, name_query)
}

/// Folders that match `@Folder/` — exact path, path ending in that suffix, or a fuzzy hit.
fn resolve_mention_folders<'a>(folders: &'a [String], folder_query: &str) -> Vec<&'a str> {
    let needle = folder_query.trim_matches('/');
    if needle.is_empty() {
        return Vec::new();
    }
    let lower = needle.to_ascii_lowercase();
    let mut exact: Vec<&str> = Vec::new();
    let mut suffixed: Vec<&str> = Vec::new();
    for folder in folders {
        let folder_lower = folder.to_ascii_lowercase();
        if folder_lower == lower {
            exact.push(folder.as_str());
            continue;
        }
        if folder_lower.ends_with(&format!("/{lower}")) {
            suffixed.push(folder.as_str());
        }
    }
    if !exact.is_empty() {
        return exact;
    }
    if !suffixed.is_empty() {
        suffixed.sort_by_key(|path| path.len());
        return suffixed;
    }

    let mut scored = score_mention_paths(folders, needle, &[]);
    scored.sort_unstable_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| folders[left.1].len().cmp(&folders[right.1].len()))
    });
    scored
        .into_iter()
        .take(5)
        .map(|(_, index)| folders[index].as_str())
        .collect()
}

fn empty_path_mentions(
    files: &[&String],
    folders: &[&String],
    roots: &[&str],
    recent: &[String],
    limit: usize,
) -> Vec<MentionHit> {
    let mut hits = Vec::new();
    let push = |hits: &mut Vec<MentionHit>, path: &str, folder: bool| {
        if hits.len() >= limit {
            return;
        }
        if hits
            .iter()
            .any(|hit| hit.folder == folder && hit.path.eq_ignore_ascii_case(path))
        {
            return;
        }
        hits.push(MentionHit {
            path: path.to_string(),
            score: 0,
            indices: Vec::new(),
            folder,
        });
    };

    for path in recent {
        if hits.len() >= limit {
            break;
        }
        if files.iter().any(|file| file.eq_ignore_ascii_case(path)) {
            push(&mut hits, path, false);
        }
    }
    for folder in folders {
        if hits.len() >= limit {
            break;
        }
        if roots.iter().any(|root| immediate_child(folder, root)) {
            push(&mut hits, folder, true);
        }
    }
    for file in files {
        if hits.len() >= limit {
            break;
        }
        if roots.iter().any(|root| immediate_child(file, root)) {
            push(&mut hits, file, false);
        }
    }
    if hits.len() < limit {
        for folder in folders {
            if hits.len() >= limit {
                break;
            }
            push(&mut hits, folder, true);
        }
    }
    if hits.len() < limit {
        for file in files {
            if hits.len() >= limit {
                break;
            }
            push(&mut hits, file, false);
        }
    }
    hits.truncate(limit);
    hits
}

fn immediate_child(path: &str, folder: &str) -> bool {
    path_inside(path, folder) && !path[folder.len() + 1..].contains('/')
}

fn finish_mention_hits(mut ranked: Vec<Ranked<'_>>, limit: usize, query: &str) -> Vec<MentionHit> {
    ranked.sort_unstable_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| left.path.len().cmp(&right.path.len()))
            .then_with(|| right.folder.cmp(&left.folder))
    });
    ranked.truncate(limit);
    ranked
        .into_iter()
        .map(|hit| MentionHit {
            indices: crate::mention_match::match_indices(hit.path, query),
            path: hit.path.to_string(),
            score: hit.score,
            folder: hit.folder,
        })
        .collect()
}

fn empty_mentions(
    files: &[String],
    folders: &[String],
    recent: &[String],
    limit: usize,
) -> Vec<MentionHit> {
    let folder_slots = if folders.is_empty() || limit < 2 {
        0
    } else {
        (limit / 3).max(1)
    };
    let mut hits = empty_files(files, recent, limit.saturating_sub(folder_slots));
    let seeds: Vec<String> = hits.iter().map(|hit| hit.path.clone()).collect();
    let mut folder_hits = parent_folder_hits(&seeds, folder_slots);
    if folder_hits.len() < folder_slots {
        for folder in ordered_folders(folders, recent) {
            if folder_hits.len() >= folder_slots {
                break;
            }
            if folder_hits
                .iter()
                .any(|hit| hit.path.eq_ignore_ascii_case(folder))
            {
                continue;
            }
            folder_hits.push(MentionHit {
                path: folder.clone(),
                score: 0,
                indices: Vec::new(),
                folder: true,
            });
        }
    }
    hits.extend(folder_hits);
    if hits.len() < limit {
        for file in files {
            if hits.len() >= limit {
                break;
            }
            if hits
                .iter()
                .any(|hit| !hit.folder && hit.path.eq_ignore_ascii_case(file))
            {
                continue;
            }
            hits.push(MentionHit {
                path: file.clone(),
                score: 0,
                indices: Vec::new(),
                folder: false,
            });
        }
    }
    hits.truncate(limit);
    hits
}

fn empty_files(files: &[String], recent: &[String], limit: usize) -> Vec<MentionHit> {
    let mut hits: Vec<MentionHit> = recent
        .iter()
        .filter(|path| files.iter().any(|file| file.eq_ignore_ascii_case(path)))
        .take(limit)
        .map(|path| MentionHit {
            path: path.clone(),
            score: 0,
            indices: Vec::new(),
            folder: false,
        })
        .collect();
    for file in files {
        if hits.len() >= limit {
            break;
        }
        if hits.iter().any(|hit| hit.path.eq_ignore_ascii_case(file)) {
            continue;
        }
        hits.push(MentionHit {
            path: file.clone(),
            score: 0,
            indices: Vec::new(),
            folder: false,
        });
    }
    hits
}

fn parent_folder_hits(files: &[String], limit: usize) -> Vec<MentionHit> {
    let mut hits = Vec::new();
    for file in files {
        let mut parent = file.as_str();
        while let Some(slash) = parent.rfind('/') {
            if hits.len() >= limit {
                return hits;
            }
            parent = &parent[..slash];
            if hits.iter().any(|hit| hit.path.eq_ignore_ascii_case(parent)) {
                continue;
            }
            hits.push(MentionHit {
                path: parent.to_string(),
                score: 0,
                indices: Vec::new(),
                folder: true,
            });
        }
    }
    hits
}

fn ordered_folders<'a>(folders: &'a [String], recent: &[String]) -> Vec<&'a String> {
    let mut order: Vec<&String> = folders.iter().collect();
    order.sort_by(|left, right| {
        let left_rank = recent
            .iter()
            .position(|item| path_inside(item, left))
            .unwrap_or(usize::MAX);
        let right_rank = recent
            .iter()
            .position(|item| path_inside(item, right))
            .unwrap_or(usize::MAX);
        // Nearest folder of a recent file first. Folders outside those files stay shallow-first.
        let depth_key = |folder: &str, rank: usize| {
            let depth = folder.matches('/').count();
            if rank == usize::MAX {
                depth
            } else {
                usize::MAX - depth
            }
        };
        left_rank
            .cmp(&right_rank)
            .then(depth_key(left, left_rank).cmp(&depth_key(right, right_rank)))
            .then(left.len().cmp(&right.len()))
            .then(left.to_lowercase().cmp(&right.to_lowercase()))
    });
    order
}

fn empty_folders(folders: &[String], recent: &[String], limit: usize) -> Vec<MentionHit> {
    ordered_folders(folders, recent)
        .into_iter()
        .take(limit)
        .map(|path| MentionHit {
            path: path.clone(),
            score: 0,
            indices: Vec::new(),
            folder: true,
        })
        .collect()
}

/// Paths the index holds, for `@` mentions and other lists. `None` while the index is building.
pub(crate) fn graph_inventory(project: &Path, changed: Option<&std::collections::BTreeSet<String>>) -> Option<Vec<String>> {
    let map = lock();
    let entry = map.get(&project_key(project))?;
    if !entry.ready || entry.truncated { return None; }
    let Some(paths) = changed else { return Some(entry.files.clone()) };
    Some(paths.iter().filter(|path| {
        let key = path.to_lowercase();
        let i = entry.files.partition_point(|p| p.to_lowercase() < key);
        entry.files[i..].iter().take_while(|p| p.to_lowercase() == key).any(|p| p == *path)
    }).cloned().collect())
}

#[derive(Serialize)]
pub struct ExplorerIndex {
    files: Vec<String>,
    hidden: Vec<String>,
    truncated: bool,
}

pub fn explorer_index(project: &Path) -> Option<ExplorerIndex> {
    let map = lock();
    let entry = map.get(&project_key(project))?;
    entry.ready.then(|| ExplorerIndex {
        files: entry.files.clone(),
        hidden: entry.hidden.iter().cloned().collect(),
        truncated: entry.truncated,
    })
}

pub fn indexed_files(project: &Path) -> Option<Vec<String>> {
    let map = lock();
    let entry = map.get(&project_key(project))?;
    entry.ready.then(|| entry.files.clone())
}

/// Moves can happen before indexing finishes or immediately after another move.
/// Use a fresh walk with the same exclusions as the Explorer.
pub fn move_files(app: &AppHandle, project: &Path) -> Result<Vec<String>, String> {
    let ignore = index_ignore_for_project(app, project)?;
    let (files, truncated, _) =
        walk_files_with(project, &|_, _| {}, &AtomicBool::new(false), Some(ignore));
    if truncated {
        return Err("Too many files to update imports. Narrow the project index first.".into());
    }
    Ok(files)
}

fn split_globs(value: &str) -> impl Iterator<Item = &str> {
    value
        .split([',', '\n'])
        .map(str::trim)
        .filter(|glob| !glob.is_empty())
}

fn build_overrides(root: &Path, options: &SearchOptions) -> Result<Option<Override>, String> {
    if options.include.trim().is_empty() && options.exclude.trim().is_empty() {
        return Ok(None);
    }
    let mut builder = OverrideBuilder::new(root);
    for glob in split_globs(&options.include) {
        builder
            .add(&widen_glob(glob))
            .map_err(|error| format!("Invalid include pattern {glob}: {error}"))?;
    }
    for glob in split_globs(&options.exclude) {
        builder
            .add(&format!("!{}", widen_glob(glob)))
            .map_err(|error| format!("Invalid exclude pattern {glob}: {error}"))?;
    }
    builder
        .build()
        .map(Some)
        .map_err(|error| format!("Invalid file pattern: {error}"))
}

/// `src` and `*.ts` mean "anywhere below" the way VS Code reads them.
fn widen_glob(glob: &str) -> String {
    let glob = glob.trim_start_matches("./");
    if glob.contains('/') || glob.starts_with("**") {
        glob.to_string()
    } else if glob.contains('*') || glob.contains('.') {
        format!("**/{glob}")
    } else {
        format!("**/{glob}/**")
    }
}

fn build_matcher(query: &str, options: &SearchOptions) -> Result<RegexMatcher, String> {
    RegexMatcherBuilder::new()
        .case_insensitive(!options.case_sensitive)
        .case_smart(false)
        .word(options.whole_word)
        .fixed_strings(!options.regex)
        .line_terminator(Some(b'\n'))
        .build(query)
        .map_err(|error| format!("Invalid search: {error}"))
}

fn utf16_len(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

/// Builds a preview window around the first match. Byte ranges come from the matcher.
fn make_hit(
    path: &str,
    line_number: u64,
    line: &str,
    byte_ranges: &[(usize, usize)],
) -> Option<SearchHit> {
    let first = byte_ranges.first()?;
    let trimmed_end = line.trim_end_matches(['\r', '\n']).len();
    let line = &line[..trimmed_end];
    let column = utf16_len(&line[..first.0.min(line.len())]) + 1;
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let first_char = chars
        .iter()
        .position(|(offset, _)| *offset >= first.0)
        .unwrap_or(chars.len());
    let start_char = if chars.len() > PREVIEW_CHARS {
        first_char.saturating_sub(PREVIEW_LEAD)
    } else {
        0
    };
    let end_char = (start_char + PREVIEW_CHARS).min(chars.len());
    let start_byte = chars
        .get(start_char)
        .map(|(offset, _)| *offset)
        .unwrap_or(line.len());
    let end_byte = chars
        .get(end_char)
        .map(|(offset, _)| *offset)
        .unwrap_or(line.len());
    let window = &line[start_byte..end_byte];
    let leading = window.len() - window.trim_start().len();
    let preview_start = start_byte + leading;
    let preview = window.trim_start().to_string();
    let ranges = byte_ranges
        .iter()
        .filter(|(start, end)| *end > preview_start && *start < end_byte)
        .map(|(start, end)| {
            let start = (*start).max(preview_start).min(end_byte);
            let end = (*end).min(end_byte).max(start);
            [
                utf16_len(&line[preview_start..start]),
                utf16_len(&line[preview_start..end]),
            ]
        })
        .collect();
    Some(SearchHit {
        path: path.to_string(),
        line: line_number,
        column,
        preview: if start_char > 0 {
            format!("…{preview}")
        } else {
            preview
        },
        ranges: if start_char > 0 {
            shift_ranges(ranges, 1)
        } else {
            ranges
        },
        project: String::new(),
    })
}

fn shift_ranges(ranges: Vec<[u32; 2]>, by: u32) -> Vec<[u32; 2]> {
    ranges
        .into_iter()
        .map(|[start, end]| [start + by, end + by])
        .collect()
}

struct HitSink<'a> {
    matcher: &'a RegexMatcher,
    path: &'a str,
    project: &'a str,
    hits: Vec<SearchHit>,
    budget: &'a AtomicUsize,
    token: u64,
}

impl Sink for HitSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _searcher: &Searcher, mat: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        if !search_active(self.token) {
            return Ok(false);
        }
        let bytes = mat.bytes();
        let Ok(line) = std::str::from_utf8(bytes) else {
            return Ok(true);
        };
        let mut ranges = Vec::new();
        let _ = self.matcher.find_iter(bytes, |found| {
            if found.start() < found.end() {
                ranges.push((found.start(), found.end()));
            }
            ranges.len() < 50
        });
        if ranges.is_empty() {
            return Ok(true);
        }
        let used = self.budget.fetch_add(ranges.len(), Ordering::Relaxed);
        if used >= MAX_SEARCH_MATCHES {
            return Ok(false);
        }
        if let Some(mut hit) = make_hit(self.path, mat.line_number().unwrap_or(0), line, &ranges) {
            hit.project = self.project.to_string();
            self.hits.push(hit);
        }
        Ok(true)
    }
}

struct SearchAccum {
    budget: AtomicUsize,
    files: AtomicUsize,
    pending: Mutex<Vec<SearchHit>>,
}

fn empty_summary(token: u64) -> SearchSummary {
    SearchSummary {
        token,
        files: 0,
        matches: 0,
        truncated: false,
        cancelled: false,
    }
}

fn emit_hits(app: &AppHandle, token: u64, hits: Vec<SearchHit>) {
    if !hits.is_empty() && search_active(token) {
        let _ = app.emit("search-hit", SearchBatch { token, hits });
    }
}

fn finish_search(app: &AppHandle, token: u64, accum: &SearchAccum) -> SearchSummary {
    let rest = std::mem::take(
        &mut *accum
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    );
    emit_hits(app, token, rest);
    let matches = accum.budget.load(Ordering::Relaxed).min(MAX_SEARCH_MATCHES);
    SearchSummary {
        token,
        files: accum.files.load(Ordering::Relaxed),
        matches,
        truncated: accum.budget.load(Ordering::Relaxed) >= MAX_SEARCH_MATCHES,
        cancelled: !search_active(token),
    }
}

/// Walks one folder. `label` is written onto each hit when this search covers more than one project.
fn search_folder(
    app: &AppHandle,
    project: &Path,
    label: &str,
    query: &str,
    options: &SearchOptions,
    token: u64,
    accum: &SearchAccum,
) -> Result<(), String> {
    let root = project
        .canonicalize()
        .map_err(|error| format!("Could not open {}: {error}", project.display()))?;
    let matcher = build_matcher(query, options)?;
    let overrides = build_overrides(&root, options)?;
    let ignore_set = index_ignore_for_project(app, &root)?;
    let label = label.to_string();

    walker(&root, overrides, Some(ignore_set)).build_parallel().run(|| {
        let matcher = &matcher;
        let root = &root;
        let label = &label;
        let budget = &accum.budget;
        let files = &accum.files;
        let pending = &accum.pending;
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(b'\x00'))
            .line_number(true)
            .build();
        Box::new(move |entry| {
            if !search_active(token) || budget.load(Ordering::Relaxed) >= MAX_SEARCH_MATCHES {
                return WalkState::Quit;
            }
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return WalkState::Continue;
            }
            if entry
                .metadata()
                .map(|meta| meta.len() > MAX_SEARCH_FILE_BYTES)
                .unwrap_or(true)
            {
                return WalkState::Continue;
            }
            let Some(relative) = relative_of(root, entry.path()) else {
                return WalkState::Continue;
            };
            let mut sink = HitSink {
                matcher,
                path: &relative,
                project: label,
                hits: Vec::new(),
                budget,
                token,
            };
            if searcher
                .search_path(matcher, entry.path(), &mut sink)
                .is_err()
                || sink.hits.is_empty()
            {
                return WalkState::Continue;
            }
            files.fetch_add(1, Ordering::Relaxed);
            let ready = {
                let mut queue = pending
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                queue.extend(sink.hits);
                if queue.len() >= HIT_BATCH {
                    std::mem::take(&mut *queue)
                } else {
                    Vec::new()
                }
            };
            emit_hits(app, token, ready);
            WalkState::Continue
        })
    });
    Ok(())
}

/// Searches file contents and streams `search-hit` batches. Cancelling `token` stops this walk.
pub fn search_text(
    app: &AppHandle,
    project: &Path,
    query: &str,
    options: &SearchOptions,
    token: u64,
) -> Result<SearchSummary, String> {
    search_begin(token);
    if query.is_empty() {
        search_end(token);
        return Ok(empty_summary(token));
    }
    let accum = SearchAccum {
        budget: AtomicUsize::new(0),
        files: AtomicUsize::new(0),
        pending: Mutex::new(Vec::new()),
    };
    if let Err(error) = search_folder(app, project, "", query, options, token, &accum) {
        search_end(token);
        return Err(error);
    }
    let summary = finish_search(app, token, &accum);
    search_end(token);
    Ok(summary)
}

/// Searches each saved project under one cancel token. A folder that cannot be opened is skipped.
/// The command fails only when every folder fails, or the query itself is invalid.
pub fn search_projects(
    app: &AppHandle,
    projects: &[String],
    query: &str,
    options: &SearchOptions,
    token: u64,
) -> Result<SearchSummary, String> {
    search_begin(token);
    if query.is_empty() {
        search_end(token);
        return Ok(empty_summary(token));
    }
    if projects.is_empty() {
        search_end(token);
        return Err("No projects to search.".into());
    }
    if let Err(error) = build_matcher(query, options) {
        search_end(token);
        return Err(error);
    }
    let accum = SearchAccum {
        budget: AtomicUsize::new(0),
        files: AtomicUsize::new(0),
        pending: Mutex::new(Vec::new()),
    };
    let mut opened = 0usize;
    let mut last_open_error = String::new();
    for project in projects {
        if !search_active(token) || accum.budget.load(Ordering::Relaxed) >= MAX_SEARCH_MATCHES {
            break;
        }
        match search_folder(
            app,
            Path::new(project),
            project,
            query,
            options,
            token,
            &accum,
        ) {
            Ok(()) => opened += 1,
            Err(error) if error.starts_with("Could not open ") => last_open_error = error,
            Err(error) => {
                search_end(token);
                return Err(error);
            }
        }
    }
    if opened == 0 {
        search_end(token);
        return Err(if last_open_error.is_empty() {
            "No projects to search.".into()
        } else {
            last_open_error
        });
    }
    let summary = finish_search(app, token, &accum);
    search_end(token);
    Ok(summary)
}

pub fn cancel_search(token: u64) {
    search_end(token);
}

pub(crate) fn replace_regex(query: &str, options: &SearchOptions) -> Result<Regex, String> {
    let body = if options.regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let body = if options.whole_word {
        format!(r"\b(?:{body})\b")
    } else {
        body
    };
    RegexBuilder::new(&body)
        .case_insensitive(!options.case_sensitive)
        .multi_line(true)
        .build()
        .map_err(|error| format!("Invalid search: {error}"))
}

/// Replaces every match in `paths`. With a literal search the replacement is used as typed.
pub fn replace_in_files(
    project: &Path,
    query: &str,
    replacement: &str,
    options: &SearchOptions,
    paths: &[String],
) -> Result<ReplaceSummary, String> {
    if query.is_empty() {
        return Err("Enter text to replace.".into());
    }
    let regex = replace_regex(query, options)?;
    let mut summary = ReplaceSummary {
        files: 0,
        replacements: 0,
        failed: Vec::new(),
    };
    for relative in paths {
        let result = (|| -> Result<usize, String> {
            let file = crate::fs_edit::read_text_file(project, relative)?;
            if file.binary || file.too_large {
                return Err(format!("{relative} is not a text file."));
            }
            let count = regex.find_iter(&file.text).count();
            if count == 0 {
                return Ok(0);
            }
            let next = if options.regex {
                regex.replace_all(&file.text, replacement).into_owned()
            } else {
                regex
                    .replace_all(&file.text, regex::NoExpand(replacement))
                    .into_owned()
            };
            let written = crate::fs_edit::write_text_file(
                project,
                relative,
                &next,
                &file.encoding,
                &file.eol,
                Some(file.mtime_ms),
            )?;
            if written.conflict {
                return Err(format!("{relative} changed on disk."));
            }
            Ok(count)
        })();
        match result {
            Ok(0) => {}
            Ok(count) => {
                summary.files += 1;
                summary.replacements += count;
            }
            Err(error) => summary.failed.push(error),
        }
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::{
        MentionKind, SearchOptions, folders_of, make_hit, mention_hits, path_inside,
        replace_in_files, replace_regex, walk_files, widen_glob,
    };
    use std::fs;

    fn temp_project(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-index-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cancelled_index_walk_returns_no_files() {
        let project = temp_project("cancelled");
        fs::write(project.join("file.txt"), "text").unwrap();
        let cancelled = std::sync::atomic::AtomicBool::new(true);
        let (files, truncated, _) = super::walk_files_with(&project, &|_, _| panic!("cancelled walk reported progress"), &cancelled, None);
        assert!(files.is_empty());
        assert!(!truncated);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn invalidation_cancels_an_inflight_index() {
        let project = temp_project("invalidate");
        let key = super::project_key(&project);
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        super::lock().insert(key.clone(), super::ProjectIndex { ready: true, cancelled: cancelled.clone(), ..Default::default() });
        super::invalidate_project(&project);
        assert!(!super::index_status(&project).ready);
        assert!(cancelled.load(std::sync::atomic::Ordering::Relaxed));
        super::lock().remove(&key);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn non_structural_and_ignored_directory_events_do_not_invalidate_index() {
        let project = temp_project("watcher-dir");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::create_dir_all(project.join("ignored-dir")).unwrap();
        let key = super::project_key(&project);
        let ignore_set = super::build_index_ignore(&project, "ignored-dir/\n", "").unwrap();
        super::lock().insert(
            key.clone(),
            super::ProjectIndex {
                files: vec!["src/main.ts".into()],
                ready: true,
                ignore_set: Some(ignore_set),
                ..Default::default()
            },
        );
        // Non-structural directory modify (e.g. Windows updating folder timestamp on child write) keeps index ready.
        super::apply_watcher_changes(&project, &[("src".into(), false)]);
        assert!(super::index_status(&project).ready);

        // Ignored directory structural event keeps index ready.
        super::apply_watcher_changes(&project, &[("ignored-dir".into(), true)]);
        assert!(super::index_status(&project).ready);

        // Non-ignored structural directory event invalidates index.
        super::apply_watcher_changes(&project, &[("src".into(), true)]);
        assert!(!super::index_status(&project).ready);

        super::lock().remove(&key);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn the_walk_honors_gitignore() {
        let project = temp_project("walk");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::create_dir_all(project.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(project.join("build")).unwrap();
        fs::create_dir_all(project.join("vendor")).unwrap();
        fs::create_dir_all(project.join(".github")).unwrap();
        fs::write(project.join(".gitignore"), "build/\n*.log\n").unwrap();
        fs::write(project.join("src/main.ts"), "x").unwrap();
        fs::write(project.join("debug.log"), "x").unwrap();
        fs::write(project.join("build/out.js"), "x").unwrap();
        fs::write(project.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(project.join("vendor/lib.js"), "x").unwrap();
        fs::write(project.join(".github/ci.yml"), "x").unwrap();
        let (files, truncated) = walk_files(&project);
        assert!(!truncated);
        assert!(files.contains(&"src/main.ts".to_string()), "{files:?}");
        assert!(files.contains(&".github/ci.yml".to_string()), "{files:?}");
        assert!(files.contains(&".gitignore".to_string()), "{files:?}");
        assert!(
            files.iter().any(|file| file.starts_with("vendor/")),
            "{files:?}"
        );
        assert!(
            !files.iter().any(|file| file.starts_with("build/")),
            "{files:?}"
        );
        assert!(
            !files.iter().any(|file| file.ends_with(".log")),
            "{files:?}"
        );
        assert!(
            !files.iter().any(|file| file.contains("node_modules")),
            "{files:?}"
        );
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn the_walk_honors_global_index_ignore_rules() {
        let project = temp_project("global-ignore");
        fs::create_dir_all(project.join("build")).unwrap();
        fs::write(project.join("build/out.js"), "x").unwrap();
        fs::write(project.join("debug.log"), "x").unwrap();
        fs::write(project.join("keep.log"), "x").unwrap();
        let rules = super::build_index_ignore(&project, "build/\n*.log\n!keep.log\n", "").unwrap();
        let (files, truncated, _) = super::walk_files_with(
            &project,
            &|_, _| {},
            &std::sync::atomic::AtomicBool::new(false),
            Some(rules),
        );
        assert!(!truncated);
        assert_eq!(files, vec!["keep.log".to_string()]);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn project_index_rules_extend_and_override_application_rules() {
        let project = temp_project("project-ignore");
        fs::write(project.join("keep.log"), "x").unwrap();
        fs::write(project.join("skip.log"), "x").unwrap();
        fs::write(project.join("private.txt"), "x").unwrap();
        let rules = super::build_index_ignore(
            &project,
            "*.log\n",
            "!keep.log\nprivate.txt\n",
        ).unwrap();
        let (files, _, _) = super::walk_files_with(
            &project,
            &|_, _| {},
            &std::sync::atomic::AtomicBool::new(false),
            Some(rules),
        );
        assert_eq!(files, vec!["keep.log".to_string()]);
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn agent_mentions_refresh_when_nested_rules_change() {
        let root = temp_project("agent-mentions");
        fs::create_dir_all(root.join("src")).unwrap();
        let key = super::project_key(&root);
        let mut entry = super::ProjectIndex {
            files: vec!["src/main.ts".into(), "src/private/key".into()],
            ..Default::default()
        };
        super::ensure_allowed(&root, &mut entry);
        assert_eq!(entry.allowed_files.len(), 2);
        super::lock().insert(key.clone(), entry);
        fs::write(root.join("src/.agentignore"), "private/\n").unwrap();
        super::invalidate_agent_rules(&root);
        let mut entry = super::lock().remove(&key).unwrap();
        super::ensure_allowed(&root, &mut entry);
        assert_eq!(entry.allowed_files, ["src/main.ts"]);
        assert_eq!(entry.allowed_folders, ["src"]);
        fs::write(root.join(".agentignore"), "*.ts\n").unwrap();
        super::ensure_allowed(&root, &mut entry);
        assert!(entry.allowed_files.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_index_ignore_combines_legacy_and_current_rules() {
        let project = temp_project("project-ignore-file");
        fs::create_dir_all(project.join(".ce-ade").join("ignore")).unwrap();
        fs::write(project.join(".ce-ade").join(".index_ignore"), "legacy.log\n").unwrap();
        fs::write(project.join(".ce-ade/ignore/index.ignore"), "\u{feff}*.tmp").unwrap();
        fs::write(project.join(".ce-ade/ignore/.indexignore"), "\u{feff}!keep.tmp\nnew.log\n").unwrap();
        let text = super::project_index_ignore(&project).unwrap();
        assert_eq!(text, "legacy.log\n*.tmp\n!keep.tmp\nnew.log\n");
        let rules = super::build_index_ignore(&project, "", &text).unwrap();
        for path in ["legacy.log", "skip.tmp", "new.log"] {
            assert!(rules.matched(project.join(path), false).is_ignore());
        }
        assert!(rules.matched(project.join("keep.tmp"), false).is_whitelist());
        fs::remove_dir_all(project).unwrap();
    }

    #[test]
    fn mentions_include_folders_and_can_search_only_folders() {
        let files = vec![
            "src/search.ts".to_string(),
            "src/search/index.ts".to_string(),
            "src/components/SearchBox.tsx".to_string(),
            "docs/guide.md".to_string(),
            "README.md".to_string(),
        ];
        let folders = folders_of(&files);
        assert_eq!(
            folders,
            vec![
                "docs".to_string(),
                "src".to_string(),
                "src/components".to_string(),
                "src/search".to_string(),
            ]
        );

        let mixed = mention_hits(&files, &folders, "search", MentionKind::All, 12, &[]);
        assert!(
            mixed
                .iter()
                .any(|hit| hit.folder && hit.path == "src/search"),
            "{mixed:?}"
        );
        assert!(
            mixed.iter().any(|hit| !hit.folder
                && (hit.path == "src/search.ts" || hit.path == "src/search/index.ts")),
            "{mixed:?}"
        );
        let components = mention_hits(&files, &folders, "components", MentionKind::All, 12, &[]);
        assert!(
            components
                .iter()
                .any(|hit| hit.folder && hit.path == "src/components"),
            "{components:?}"
        );
        assert!(components.iter().any(|hit| !hit.folder), "{components:?}");

        let only = mention_hits(&files, &folders, "search/", MentionKind::Folders, 12, &[]);
        assert!(!only.is_empty());
        assert!(only.iter().all(|hit| hit.folder), "{only:?}");
        assert!(only.iter().any(|hit| hit.path == "src/search"), "{only:?}");

        let only_files = mention_hits(&files, &folders, "search", MentionKind::Files, 12, &[]);
        assert!(!only_files.is_empty());
        assert!(only_files.iter().all(|hit| !hit.folder), "{only_files:?}");
        let empty_files = mention_hits(&files, &folders, "", MentionKind::Files, 12, &[]);
        assert_eq!(empty_files.len(), files.len());
        assert!(empty_files.iter().all(|hit| !hit.folder), "{empty_files:?}");

        let named = mention_hits(&files, &folders, "SearchBox", MentionKind::All, 8, &[]);
        assert_eq!(
            named.first().map(|hit| hit.path.as_str()),
            Some("src/components/SearchBox.tsx")
        );

        let empty_dirs = mention_hits(
            &files,
            &folders,
            "",
            MentionKind::Folders,
            8,
            &["src/components/SearchBox.tsx".into()],
        );
        assert!(empty_dirs.iter().all(|hit| hit.folder), "{empty_dirs:?}");
        assert_eq!(
            empty_dirs.first().map(|hit| hit.path.as_str()),
            Some("src/components")
        );

        let nested = mention_hits(
            &files,
            &folders,
            "components/Search",
            MentionKind::All,
            8,
            &[],
        );
        assert_eq!(
            nested.first().map(|hit| hit.path.as_str()),
            Some("src/components/SearchBox.tsx"),
            "{nested:?}"
        );
        let listing = mention_hits(&files, &folders, "components/", MentionKind::All, 8, &[]);
        assert!(
            listing
                .iter()
                .any(|hit| !hit.folder && hit.path == "src/components/SearchBox.tsx"),
            "{listing:?}"
        );
        assert!(
            listing
                .iter()
                .all(|hit| hit.path == "src/components"
                    || path_inside(&hit.path, "src/components")),
            "{listing:?}"
        );
    }

    #[test]
    fn mentions_match_camel_case_against_dotted_names() {
        let files = vec![
            "src/pages/Bookmarks.page.tsx".to_string(),
            "src/pages/History.page.tsx".to_string(),
            "src/pages/Bookmarks.tsx".to_string(),
            "src/components/AgentComposer.tsx".to_string(),
            "src/bookmark-page-list.ts".to_string(),
            "docs/guide.md".to_string(),
        ];
        let folders = folders_of(&files);

        let camel = mention_hits(&files, &folders, "bookmarksPage", MentionKind::All, 12, &[]);
        assert_eq!(
            camel.first().map(|hit| hit.path.as_str()),
            Some("src/pages/Bookmarks.page.tsx"),
            "{camel:?}"
        );
        assert!(
            camel
                .iter()
                .any(|hit| hit.path == "src/pages/Bookmarks.page.tsx"),
            "{camel:?}"
        );

        let compact = mention_hits(&files, &folders, "bookmarkspage", MentionKind::All, 12, &[]);
        assert!(
            compact
                .iter()
                .any(|hit| hit.path == "src/pages/Bookmarks.page.tsx"),
            "{compact:?}"
        );

        let dotted = mention_hits(&files, &folders, "bookmarks.page", MentionKind::All, 12, &[]);
        assert_eq!(
            dotted.first().map(|hit| hit.path.as_str()),
            Some("src/pages/Bookmarks.page.tsx"),
            "{dotted:?}"
        );

        let kebab = mention_hits(&files, &folders, "bookmarkPage", MentionKind::All, 12, &[]);
        assert!(
            kebab
                .iter()
                .any(|hit| hit.path == "src/bookmark-page-list.ts"),
            "{kebab:?}"
        );

        let nested = mention_hits(
            &files,
            &folders,
            "pages/bookmarksPage",
            MentionKind::All,
            8,
            &[],
        );
        assert_eq!(
            nested.first().map(|hit| hit.path.as_str()),
            Some("src/pages/Bookmarks.page.tsx"),
            "{nested:?}"
        );

        let composer = mention_hits(&files, &folders, "agentComp", MentionKind::All, 8, &[]);
        assert_eq!(
            composer.first().map(|hit| hit.path.as_str()),
            Some("src/components/AgentComposer.tsx"),
            "{composer:?}"
        );
    }

    #[test]
    fn previews_report_utf16_columns() {
        let hit = make_hit("a.ts", 3, "  const é = needle;\n", &[(13, 19)]).unwrap();
        assert_eq!(hit.column, 13);
        assert_eq!(hit.preview, "const é = needle;");
        assert_eq!(hit.ranges, vec![[10, 16]]);
    }

    #[test]
    fn globs_widen_like_vs_code() {
        assert_eq!(widen_glob("*.ts"), "**/*.ts");
        assert_eq!(widen_glob("src"), "**/src/**");
        assert_eq!(widen_glob("src/**/*.rs"), "src/**/*.rs");
    }

    #[test]
    fn replace_keeps_literal_dollars_and_respects_words() {
        let options = SearchOptions {
            whole_word: true,
            ..Default::default()
        };
        let regex = replace_regex("cat", &options).unwrap();
        assert_eq!(regex.find_iter("cat concat cat").count(), 2);
        let project = temp_project("replace");
        fs::write(project.join("a.txt"), "price cat\r\ncat\r\n").unwrap();
        let summary =
            replace_in_files(&project, "cat", "$1 dog", &options, &["a.txt".into()]).unwrap();
        assert_eq!(summary.replacements, 2);
        assert_eq!(
            fs::read_to_string(project.join("a.txt")).unwrap(),
            "price $1 dog\r\n$1 dog\r\n"
        );
        let _ = fs::remove_dir_all(&project);
    }
}
