use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use notify_debouncer_full::notify::{EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{DebounceEventResult, Debouncer, RecommendedCache, new_debouncer};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

const DEBOUNCE: Duration = Duration::from_millis(180);
const MAX_WATCHED: usize = 8;
const MAX_PATHS_PER_EVENT: usize = 2000;
const NOISY_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".next",
    ".turbo",
    ".cache",
    "__pycache__",
];
const GIT_SIGNALS: &[&str] = &[
    "HEAD",
    "index",
    "FETCH_HEAD",
    "ORIG_HEAD",
    "MERGE_HEAD",
    "packed-refs",
];

type ProjectWatcher = Debouncer<RecommendedWatcher, RecommendedCache>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsChanged {
    /// The project path as it was passed to `watch_project`.
    pub project: String,
    /// Project-relative paths with forward slashes.
    pub paths: Vec<String>,
    /// More paths changed than fit in one event. Refresh everything.
    pub overflow: bool,
    /// Something under `.git` that changes status, such as HEAD or the index, was touched.
    pub git: bool,
}

fn watchers() -> &'static Mutex<HashMap<String, ProjectWatcher>> {
    static WATCHERS: OnceLock<Mutex<HashMap<String, ProjectWatcher>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, ProjectWatcher>> {
    watchers()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn classify(root: &Path, path: &Path) -> Option<(String, bool)> {
    let relative = path.strip_prefix(root).ok()?;
    let text = relative.to_string_lossy().replace('\\', "/");
    if text.is_empty() {
        return None;
    }
    let mut parts = text.split('/');
    let first = parts.next().unwrap_or_default();
    if first.eq_ignore_ascii_case(".git") {
        let rest: Vec<&str> = parts.collect();
        let signal = match rest.as_slice() {
            [name] => GIT_SIGNALS
                .iter()
                .any(|signal| signal.eq_ignore_ascii_case(name)),
            ["refs", ..] => true,
            _ => false,
        };
        return signal.then(|| (String::new(), true));
    }
    if text.split('/').any(|part| {
        NOISY_DIRS
            .iter()
            .any(|noisy| noisy.eq_ignore_ascii_case(part))
    }) {
        return None;
    }
    if text.contains(".ce-ade-") && text.ends_with(".tmp") {
        return None;
    }
    Some((text, false))
}

fn handle(app: &AppHandle, project: &str, root: &Path, result: DebounceEventResult) {
    let Ok(events) = result else {
        return;
    };
    let mut paths = BTreeSet::new();
    let mut git = false;
    let mut overflow = false;
    for event in events {
        if matches!(event.kind, EventKind::Access(_)) {
            continue;
        }
        if event.need_rescan() {
            overflow = true;
        }
        for path in &event.paths {
            if let Some((relative, signal)) = classify(root, path) {
                git |= signal;
                if !relative.is_empty() {
                    paths.insert(relative);
                }
            }
        }
    }
    if paths.is_empty() && !git && !overflow {
        return;
    }
    let paths: Vec<String> = paths.into_iter().collect();
    crate::index::apply_changes(root, &paths);
    let ignore_changed = paths.iter().any(|path| {
        matches!(path.rsplit('/').next(), Some(".gitignore" | ".ignore"))
            || path == ".ce-ade/.index_ignore"
    });
    let overflow = overflow || ignore_changed || paths.len() > MAX_PATHS_PER_EVENT || !crate::index::index_status(root).ready;
    if overflow {
        crate::index::invalidate_project(root);
    }
    let _ = app.emit(
        "fs-changed",
        FsChanged {
            project: project.to_string(),
            paths: if overflow { Vec::new() } else { paths },
            overflow,
            git,
        },
    );
}

pub fn watch_project(app: AppHandle, project: &str) -> Result<(), String> {
    let root: PathBuf = PathBuf::from(project);
    if !root.is_dir() {
        return Err(format!("Project folder does not exist: {project}"));
    }
    let key = crate::index::project_key(&root);
    let mut map = lock();
    if map.contains_key(&key) {
        return Ok(());
    }
    crate::index::invalidate_project(&root);
    if map.len() >= MAX_WATCHED {
        let oldest = map.keys().next().cloned();
        if let Some(oldest) = oldest {
            if let Some(watcher) = map.remove(&oldest) {
                watcher.stop_nonblocking();
            }
        }
    }
    let label = project.to_string();
    let event_root = root.clone();
    let mut debouncer = new_debouncer(DEBOUNCE, None, move |result: DebounceEventResult| {
        handle(&app, &label, &event_root, result);
    })
    .map_err(|error| format!("Could not watch {project}: {error}"))?;
    debouncer
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|error| format!("Could not watch {project}: {error}"))?;
    map.insert(key, debouncer);
    Ok(())
}

pub fn unwatch_project(project: &str) {
    crate::index::invalidate_project(Path::new(project));
    let key = crate::index::project_key(Path::new(project));
    if let Some(watcher) = lock().remove(&key) {
        watcher.stop_nonblocking();
    }
}

#[cfg(test)]
mod tests {
    use super::classify;
    use std::path::Path;

    #[test]
    fn git_internals_only_signal_status_changes() {
        let root = Path::new("/p");
        assert_eq!(
            classify(root, Path::new("/p/src/a.ts")),
            Some(("src/a.ts".into(), false))
        );
        assert_eq!(
            classify(root, Path::new("/p/.git/index")),
            Some((String::new(), true))
        );
        assert_eq!(
            classify(root, Path::new("/p/.git/refs/heads/main")),
            Some((String::new(), true))
        );
        assert_eq!(classify(root, Path::new("/p/.git/objects/ab/cdef")), None);
        assert_eq!(
            classify(root, Path::new("/p/web/node_modules/x/index.js")),
            None
        );
        assert_eq!(classify(root, Path::new("/p/.a.ts.ce-ade-1-2.tmp")), None);
        assert_eq!(classify(root, Path::new("/p")), None);
    }
}
