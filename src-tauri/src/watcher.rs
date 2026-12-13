use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

const DEBOUNCE: Duration = Duration::from_millis(180);
const MAX_DEBOUNCE_WINDOW: Duration = Duration::from_millis(500);
const MAX_WATCHED: usize = 8;
const MAX_PATHS_PER_EVENT: usize = 2000;
const NOISY_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".next",
    ".turbo",
    ".cache",
    "__pycache__",
    "dist",
    ".vite",
    "build",
    "out",
    "coverage",
    ".svelte-kit",
    ".nuxt",
];
const GIT_SIGNALS: &[&str] = &[
    "HEAD",
    "index",
    "FETCH_HEAD",
    "ORIG_HEAD",
    "MERGE_HEAD",
    "packed-refs",
];

struct ProjectWatcher {
    _watcher: RecommendedWatcher,
    stop: Arc<AtomicBool>,
}

impl ProjectWatcher {
    fn stop_nonblocking(self) {
        self.stop.store(true, Ordering::Relaxed);
        drop(self._watcher);
    }
}

struct RawBatch {
    paths: Vec<(String, bool)>,
    git: bool,
    overflow: bool,
}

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

fn is_index_rule_file(path: &str) -> bool {
    matches!(path.rsplit('/').next(), Some(".gitignore" | ".ignore"))
        || path == ".ce-ade/.index_ignore"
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

fn handle(
    app: &AppHandle,
    project: &str,
    root: &Path,
    pending: BTreeMap<String, bool>,
    git: bool,
    overflow: bool,
) {
    let changes: Vec<(String, bool)> = pending
        .into_iter()
        .filter(|(path, _)| is_index_rule_file(path) || !crate::index::is_ignored(root, path))
        .collect();
    if changes.is_empty() && !git && !overflow {
        return;
    }
    crate::index::apply_watcher_changes(root, &changes);
    let paths: Vec<String> = changes.into_iter().map(|(path, _)| path).collect();
    let ignore_changed = paths.iter().any(|path| is_index_rule_file(path));
    let overflow = overflow
        || ignore_changed
        || paths.len() > MAX_PATHS_PER_EVENT
        || !crate::index::index_status(root).ready;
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

fn drain_batches(
    app: AppHandle,
    project: String,
    root: PathBuf,
    rx: mpsc::Receiver<RawBatch>,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(Ordering::Relaxed) {
        let first = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(batch) => batch,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        let mut pending = BTreeMap::new();
        let mut git = first.git;
        let mut overflow = first.overflow;
        for (path, structural) in first.paths {
            pending
                .entry(path)
                .and_modify(|existing: &mut bool| *existing |= structural)
                .or_insert(structural);
        }
        let started = Instant::now();
        while !stop.load(Ordering::Relaxed) {
            let elapsed = started.elapsed();
            if elapsed >= MAX_DEBOUNCE_WINDOW {
                break;
            }
            let wait = DEBOUNCE.min(MAX_DEBOUNCE_WINDOW - elapsed);
            match rx.recv_timeout(wait) {
                Ok(more) => {
                    git |= more.git;
                    overflow |= more.overflow;
                    for (path, structural) in more.paths {
                        pending
                            .entry(path)
                            .and_modify(|existing: &mut bool| *existing |= structural)
                            .or_insert(structural);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout)
                | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        if stop.load(Ordering::Relaxed) {
            break;
        }
        handle(&app, &project, &root, pending, git, overflow);
    }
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
    let cb_root = root.clone();
    let (tx, rx) = mpsc::channel::<RawBatch>();
    let stop = Arc::new(AtomicBool::new(false));
    let worker_stop = Arc::clone(&stop);
    thread::Builder::new()
        .name("ce-ade-watcher".into())
        .spawn(move || drain_batches(app, label, event_root, rx, worker_stop))
        .map_err(|error| format!("Could not start watcher for {project}: {error}"))?;

    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else {
            return;
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let overflow = event.need_rescan();
        let structural = matches!(
            event.kind,
            EventKind::Create(_)
                | EventKind::Remove(_)
                | EventKind::Modify(ModifyKind::Name(_))
        );
        let mut paths = Vec::new();
        let mut git = false;
        for path in &event.paths {
            if let Some((relative, signal)) = classify(&cb_root, path) {
                git |= signal;
                if !relative.is_empty() {
                    paths.push((relative, structural));
                }
            }
        }
        if paths.is_empty() && !git && !overflow {
            return;
        }
        let _ = tx.send(RawBatch {
            paths,
            git,
            overflow,
        });
    })
    .map_err(|error| format!("Could not watch {project}: {error}"))?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|error| format!("Could not watch {project}: {error}"))?;
    map.insert(
        key,
        ProjectWatcher {
            _watcher: watcher,
            stop,
        },
    );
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
        assert_eq!(classify(root, Path::new("/p/dist/app.js")), None);
        assert_eq!(classify(root, Path::new("/p/frontend/.vite/deps/react.js")), None);
        assert_eq!(classify(root, Path::new("/p/build/output.bin")), None);
        assert_eq!(classify(root, Path::new("/p/out/bundle.js")), None);
        assert_eq!(classify(root, Path::new("/p/coverage/lcov.info")), None);
        assert_eq!(classify(root, Path::new("/p")), None);
    }
}
