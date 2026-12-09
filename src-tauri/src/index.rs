use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use grep_matcher::Matcher as _;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::overrides::{Override, OverrideBuilder};
use ignore::{DirEntry, WalkBuilder, WalkState};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const MAX_INDEXED_FILES: usize = 250_000;
const MAX_SEARCH_MATCHES: usize = 20_000;
const MAX_SEARCH_FILE_BYTES: u64 = 4 * 1024 * 1024;
const HIT_BATCH: usize = 64;
const PREVIEW_CHARS: usize = 240;
const PREVIEW_LEAD: usize = 60;
const ALWAYS_SKIPPED: &[&str] = &[".git", "node_modules", ".hg", ".svn"];

static SEARCH_TOKEN: AtomicU64 = AtomicU64::new(0);
static INDEX_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct ProjectIndex {
    files: Vec<String>,
    ready: bool,
    truncated: bool,
    generation: u64,
    ignore: Vec<Regex>,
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
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickOpenHit {
    pub path: String,
    pub score: u32,
    /// Character indices in `path` that matched the query.
    pub indices: Vec<u32>,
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

fn compile_ignore(lines: &str) -> Vec<Regex> {
    lines
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| Regex::new(line).ok())
        .collect()
}

fn skipped(name: &str, relative: &str, ignore: &[Regex]) -> bool {
    ALWAYS_SKIPPED.iter().any(|skip| skip.eq_ignore_ascii_case(name))
        || ignore.iter().any(|regex| regex.is_match(relative) || regex.is_match(name))
}

fn relative_of(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let text = relative.to_string_lossy().replace('\\', "/");
    (!text.is_empty()).then_some(text)
}

fn walker(root: &Path, ignore: Arc<Vec<Regex>>, overrides: Option<Override>) -> WalkBuilder {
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
        .threads(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(12));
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
        !skipped(&name, &relative, &ignore)
    });
    builder
}

fn walk_files(root: &Path, ignore: Arc<Vec<Regex>>) -> (Vec<String>, bool) {
    let found = Mutex::new(Vec::new());
    let count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    walker(root, ignore, None).build_parallel().run(|| {
        Box::new(|entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return WalkState::Continue;
            }
            if count.fetch_add(1, Ordering::Relaxed) >= MAX_INDEXED_FILES {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            if let Some(relative) = relative_of(root, entry.path()) {
                found
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push(relative);
            }
            WalkState::Continue
        })
    });
    let mut files = found.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner());
    files.sort_unstable_by(|left, right| left.to_lowercase().cmp(&right.to_lowercase()));
    (files, truncated.load(Ordering::Relaxed))
}

/// Walks the project and replaces its file list. Emits `index-ready` when done.
pub fn index_project(app: &AppHandle, project: &Path, folder_ignore: &str) -> Result<IndexStatus, String> {
    if !project.is_dir() {
        return Err(format!("Project folder does not exist: {}", project.display()));
    }
    let key = project_key(project);
    let generation = INDEX_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let ignore = compile_ignore(folder_ignore);
    {
        let mut map = lock();
        let entry = map.entry(key.clone()).or_default();
        entry.generation = generation;
        entry.ready = false;
        entry.ignore = ignore.clone();
    }
    let _ = app.emit(
        "index-progress",
        IndexStatus {
            project: key.clone(),
            ready: false,
            count: 0,
            truncated: false,
        },
    );
    let (files, truncated) = walk_files(project, Arc::new(ignore));
    let status = IndexStatus {
        project: key.clone(),
        ready: true,
        count: files.len(),
        truncated,
    };
    {
        let mut map = lock();
        let Some(entry) = map.get_mut(&key) else {
            return Ok(status);
        };
        if entry.generation != generation {
            return Ok(status);
        }
        entry.files = files;
        entry.ready = true;
        entry.truncated = truncated;
    }
    let _ = app.emit("index-ready", status.clone());
    Ok(status)
}

pub fn index_status(project: &Path) -> IndexStatus {
    let key = project_key(project);
    let map = lock();
    match map.get(&key) {
        Some(entry) => IndexStatus {
            project: key,
            ready: entry.ready,
            count: entry.files.len(),
            truncated: entry.truncated,
        },
        None => IndexStatus {
            project: key,
            ready: false,
            count: 0,
            truncated: false,
        },
    }
}

pub fn forget_project(project: &Path) {
    lock().remove(&project_key(project));
}

/// Applies watcher changes. A path that exists as a file is added; anything else is removed.
pub fn apply_changes(project: &Path, relatives: &[String]) -> bool {
    let key = project_key(project);
    let mut map = lock();
    let Some(entry) = map.get_mut(&key) else {
        return false;
    };
    if !entry.ready {
        return false;
    }
    let mut changed = false;
    for relative in relatives {
        let full = project.join(relative);
        let name = relative.rsplit('/').next().unwrap_or(relative);
        let hidden = relative
            .split('/')
            .any(|part| ALWAYS_SKIPPED.iter().any(|skip| skip.eq_ignore_ascii_case(part)))
            || skipped(name, relative, &entry.ignore);
        let position = entry
            .files
            .binary_search_by(|probe| probe.to_lowercase().cmp(&relative.to_lowercase()));
        if full.is_file() && !hidden {
            if let Err(index) = position {
                if entry.files.len() < MAX_INDEXED_FILES {
                    entry.files.insert(index, relative.clone());
                    changed = true;
                }
            }
        } else if full.is_dir() {
            continue;
        } else {
            if let Ok(index) = position {
                entry.files.remove(index);
                changed = true;
            }
            let prefix = format!("{}/", relative.to_lowercase());
            let before = entry.files.len();
            entry.files.retain(|file| !file.to_lowercase().starts_with(&prefix));
            changed |= entry.files.len() != before;
        }
    }
    changed
}

pub fn quick_open(project: &Path, query: &str, limit: usize, recent: &[String]) -> Vec<QuickOpenHit> {
    let key = project_key(project);
    let map = lock();
    let Some(entry) = map.get(&key) else {
        return Vec::new();
    };
    let limit = limit.clamp(1, 500);
    let query = query.trim();
    let recent_rank = |path: &str| recent.iter().position(|item| item.eq_ignore_ascii_case(path));
    if query.is_empty() {
        let mut hits: Vec<QuickOpenHit> = recent
            .iter()
            .filter(|path| entry.files.iter().any(|file| file.eq_ignore_ascii_case(path)))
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
            if recent_rank(file).is_none() {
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
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buffer = Vec::new();
    let mut name_buffer = Vec::new();
    let mut scored: Vec<(u32, usize)> = Vec::new();
    for (index, file) in entry.files.iter().enumerate() {
        let Some(score) = pattern.score(Utf32Str::new(file, &mut buffer), &mut matcher) else {
            continue;
        };
        let name = file.rsplit('/').next().unwrap_or(file);
        let name_bonus = pattern
            .score(Utf32Str::new(name, &mut name_buffer), &mut matcher)
            .map(|value| value / 2)
            .unwrap_or(0);
        let recent_bonus = recent_rank(file)
            .map(|rank| 40u32.saturating_sub(rank as u32 * 2))
            .unwrap_or(0);
        let depth_penalty = file.matches('/').count() as u32;
        scored.push(((score + name_bonus + recent_bonus).saturating_sub(depth_penalty), index));
    }
    scored.sort_unstable_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| entry.files[left.1].len().cmp(&entry.files[right.1].len()))
    });
    scored.truncate(limit);
    scored
        .into_iter()
        .map(|(score, index)| {
            let path = entry.files[index].clone();
            let mut indices = Vec::new();
            pattern.indices(Utf32Str::new(&path, &mut buffer), &mut matcher, &mut indices);
            indices.sort_unstable();
            indices.dedup();
            QuickOpenHit { path, score, indices }
        })
        .collect()
}

/// Paths the index holds, for `@` mentions and other lists. `None` while the index is building.
pub fn indexed_files(project: &Path) -> Option<Vec<String>> {
    let map = lock();
    let entry = map.get(&project_key(project))?;
    entry.ready.then(|| entry.files.clone())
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
fn make_hit(path: &str, line_number: u64, line: &str, byte_ranges: &[(usize, usize)]) -> Option<SearchHit> {
    let first = byte_ranges.first()?;
    let trimmed_end = line.trim_end_matches(['\r', '\n']).len();
    let line = &line[..trimmed_end];
    let column = utf16_len(&line[..first.0.min(line.len())]) + 1;
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let first_char = chars.iter().position(|(offset, _)| *offset >= first.0).unwrap_or(chars.len());
    let start_char = if chars.len() > PREVIEW_CHARS {
        first_char.saturating_sub(PREVIEW_LEAD)
    } else {
        0
    };
    let end_char = (start_char + PREVIEW_CHARS).min(chars.len());
    let start_byte = chars.get(start_char).map(|(offset, _)| *offset).unwrap_or(line.len());
    let end_byte = chars.get(end_char).map(|(offset, _)| *offset).unwrap_or(line.len());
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
        preview: if start_char > 0 { format!("…{preview}") } else { preview },
        ranges: if start_char > 0 {
            shift_ranges(ranges, 1)
        } else {
            ranges
        },
    })
}

fn shift_ranges(ranges: Vec<[u32; 2]>, by: u32) -> Vec<[u32; 2]> {
    ranges.into_iter().map(|[start, end]| [start + by, end + by]).collect()
}

struct HitSink<'a> {
    matcher: &'a RegexMatcher,
    path: &'a str,
    hits: Vec<SearchHit>,
    budget: &'a AtomicUsize,
    token: u64,
}

impl Sink for HitSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _searcher: &Searcher, mat: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        if SEARCH_TOKEN.load(Ordering::Relaxed) != self.token {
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
        if let Some(hit) = make_hit(self.path, mat.line_number().unwrap_or(0), line, &ranges) {
            self.hits.push(hit);
        }
        Ok(true)
    }
}

/// Searches file contents and streams `search-hit` batches. A newer search cancels this one.
pub fn search_text(
    app: &AppHandle,
    project: &Path,
    query: &str,
    options: &SearchOptions,
    token: u64,
) -> Result<SearchSummary, String> {
    SEARCH_TOKEN.store(token, Ordering::SeqCst);
    if query.is_empty() {
        return Ok(SearchSummary {
            token,
            files: 0,
            matches: 0,
            truncated: false,
            cancelled: false,
        });
    }
    let root = project
        .canonicalize()
        .map_err(|error| format!("Could not open {}: {error}", project.display()))?;
    let matcher = build_matcher(query, options)?;
    let overrides = build_overrides(&root, options)?;
    let ignore = {
        let map = lock();
        map.get(&project_key(project))
            .map(|entry| entry.ignore.clone())
            .unwrap_or_default()
    };
    let budget = AtomicUsize::new(0);
    let files = AtomicUsize::new(0);
    let pending: Mutex<Vec<SearchHit>> = Mutex::new(Vec::new());
    let flush = |hits: Vec<SearchHit>| {
        if !hits.is_empty() && SEARCH_TOKEN.load(Ordering::Relaxed) == token {
            let _ = app.emit("search-hit", SearchBatch { token, hits });
        }
    };

    walker(&root, Arc::new(ignore), overrides)
        .build_parallel()
        .run(|| {
            let matcher = &matcher;
            let root = &root;
            let budget = &budget;
            let files = &files;
            let pending = &pending;
            let flush = &flush;
            let mut searcher = SearcherBuilder::new()
                .binary_detection(BinaryDetection::quit(b'\x00'))
                .line_number(true)
                .build();
            Box::new(move |entry| {
                if SEARCH_TOKEN.load(Ordering::Relaxed) != token
                    || budget.load(Ordering::Relaxed) >= MAX_SEARCH_MATCHES
                {
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                    return WalkState::Continue;
                }
                if entry.metadata().map(|meta| meta.len() > MAX_SEARCH_FILE_BYTES).unwrap_or(true) {
                    return WalkState::Continue;
                }
                let Some(relative) = relative_of(root, entry.path()) else {
                    return WalkState::Continue;
                };
                let mut sink = HitSink {
                    matcher,
                    path: &relative,
                    hits: Vec::new(),
                    budget,
                    token,
                };
                if searcher.search_path(matcher, entry.path(), &mut sink).is_err() || sink.hits.is_empty() {
                    return WalkState::Continue;
                }
                files.fetch_add(1, Ordering::Relaxed);
                let ready = {
                    let mut queue = pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                    queue.extend(sink.hits);
                    if queue.len() >= HIT_BATCH {
                        std::mem::take(&mut *queue)
                    } else {
                        Vec::new()
                    }
                };
                flush(ready);
                WalkState::Continue
            })
        });

    let rest = std::mem::take(&mut *pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
    flush(rest);
    let matches = budget.load(Ordering::Relaxed).min(MAX_SEARCH_MATCHES);
    Ok(SearchSummary {
        token,
        files: files.load(Ordering::Relaxed),
        matches,
        truncated: budget.load(Ordering::Relaxed) >= MAX_SEARCH_MATCHES,
        cancelled: SEARCH_TOKEN.load(Ordering::Relaxed) != token,
    })
}

pub fn cancel_search(token: u64) {
    let _ = SEARCH_TOKEN.compare_exchange(token, 0, Ordering::SeqCst, Ordering::SeqCst);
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
                regex.replace_all(&file.text, regex::NoExpand(replacement)).into_owned()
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
        SearchOptions, compile_ignore, make_hit, replace_in_files, replace_regex, walk_files,
        widen_glob,
    };
    use std::fs;
    use std::sync::Arc;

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
    fn the_walk_honors_gitignore_and_the_ignore_list() {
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
        let (files, truncated) = walk_files(&project, Arc::new(compile_ignore("^vendor$")));
        assert!(!truncated);
        assert!(files.contains(&"src/main.ts".to_string()), "{files:?}");
        assert!(files.contains(&".github/ci.yml".to_string()), "{files:?}");
        assert!(files.contains(&".gitignore".to_string()), "{files:?}");
        assert!(!files.iter().any(|file| file.starts_with("build/")), "{files:?}");
        assert!(!files.iter().any(|file| file.ends_with(".log")), "{files:?}");
        assert!(!files.iter().any(|file| file.contains("node_modules")), "{files:?}");
        assert!(!files.iter().any(|file| file.starts_with("vendor/")), "{files:?}");
        let _ = fs::remove_dir_all(&project);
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
        let summary = replace_in_files(&project, "cat", "$1 dog", &options, &["a.txt".into()]).unwrap();
        assert_eq!(summary.replacements, 2);
        assert_eq!(fs::read_to_string(project.join("a.txt")).unwrap(), "price $1 dog\r\n$1 dog\r\n");
        let _ = fs::remove_dir_all(&project);
    }
}
