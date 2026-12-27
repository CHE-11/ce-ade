use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

const DEBOUNCE: Duration = Duration::from_millis(180);
const MAX_DEBOUNCE_WINDOW: Duration = Duration::from_millis(500);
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

#[derive(Default)]
struct Pending {
    paths: BTreeMap<String, bool>,
    git: bool,
    overflow: bool,
}

impl Pending {
    fn record(&mut self, path: String, structural: bool) {
        if self.overflow {
            return;
        }
        self.paths
            .entry(path)
            .and_modify(|old| *old |= structural)
            .or_insert(structural);
        if self.paths.len() > MAX_PATHS_PER_EVENT {
            self.paths.clear();
            self.overflow = true;
        }
    }

    fn changed(&self) -> bool {
        self.git || self.overflow || !self.paths.is_empty()
    }
}

struct Root {
    windows: std::collections::HashSet<String>,
    path: PathBuf,
    label: String,
    pending: Pending,
}

type Roots = Arc<Mutex<HashMap<String, Root>>>;

struct ProjectWatcher {
    graph:crate::code_graph::Service,
    watcher: RecommendedWatcher,
    roots: Roots,
}

static WATCHER: Mutex<Option<ProjectWatcher>> = Mutex::new(None);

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

fn is_index_rule_file(path: &str) -> bool {
    matches!(path.rsplit('/').next(), Some(".gitignore" | ".ignore"))
        || crate::ignore_files::INDEX.matches(path)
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
    // Suggestion rules must invalidate ghost text even when .ce-ade is excluded from indexing.
    let suggestion_changed = overflow || pending.keys().any(|path| crate::ignore_files::SUGGESTION.matches(path));
    if suggestion_changed {
        let _ = app.emit("suggestion-ignore-changed", project);
    }
    let agent_changed = overflow || pending.keys().any(|path| crate::agent_ignore::is_rule_file(path));
    if agent_changed {
        crate::agent_ignore::invalidate(root);
        crate::index::invalidate_agent_rules(root);
    }
    if agent_changed || suggestion_changed {
        let _ = app.emit("explorer-ignore-changed", project);
    }
    let policy_changed = agent_changed || pending.keys().any(|p| p.ends_with("tsconfig.json"));
    let changes: Vec<(String, bool)> = pending
        .into_iter()
        .filter(|(path, _)| is_index_rule_file(path) || !crate::index::is_ignored(root, path))
        .collect();
    if changes.is_empty() && !git && !overflow && !policy_changed {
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
    app.state::<crate::code_graph::Service>().schedule(root,if overflow || policy_changed || git {None} else {Some(&paths)});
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

// A single wake-up represents all pending changes. The callback never
// blocks on the indexer, and only the worker performs filesystem/index work.
fn drain_batches(app: AppHandle, roots: Roots, rx: mpsc::Receiver<()>) {
    while rx.recv().is_ok() {
        let started = Instant::now();
        while started.elapsed() < MAX_DEBOUNCE_WINDOW {
            let remaining = MAX_DEBOUNCE_WINDOW.saturating_sub(started.elapsed());
            match rx.recv_timeout(DEBOUNCE.min(remaining)) {
                Ok(()) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
        let batches: Vec<_> = {
            let mut map = roots.lock().unwrap_or_else(|e| e.into_inner());
            map.values_mut()
                .filter(|root| root.pending.changed())
                .map(|root| (root.label.clone(), root.path.clone(), std::mem::take(&mut root.pending)))
                .collect()
        };
        for (label, path, batch) in batches {
            handle(&app, &label, &path, batch.paths, batch.git, batch.overflow);
        }
    }
}

fn collect(roots: &mut HashMap<String, Root>, event: &Event) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    if event.need_rescan() {
        for root in roots.values_mut() {
            root.pending.overflow = true;
            root.pending.git = true;
        }
        return true;
    }
    let structural = matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    let mut changed = false;
    for path in &event.paths {
        changed |= collect_path(roots, path, structural);
    }
    changed
}

fn collect_path(roots: &mut HashMap<String, Root>, path: &Path, structural: bool) -> bool {
    // Normalize once per event path. Classify each matching ancestor against
    // the original path to retain case and project-specific Git signals.
    let normalized = crate::index::project_key(path);
    let mut prefix = normalized.as_str();
    let mut changed = false;
    for ancestor in path.ancestors().skip(1) {
        let Some((parent, _)) = prefix.rsplit_once('/') else { break };
        prefix = parent;
        let Some(root) = roots.get_mut(parent) else { continue };
        if let Some((relative, signal)) = classify(ancestor, path) {
            root.pending.git |= signal;
            if !relative.is_empty() {
                root.pending.record(relative, structural);
            }
            changed = true;
        }
    }
    changed
}

fn start(app: AppHandle) -> Result<ProjectWatcher, String> {
    let graph=app.state::<crate::code_graph::Service>().inner().clone();
    let roots = Roots::default();
    let incoming = Arc::clone(&roots);
    let (tx, rx) = mpsc::sync_channel(1);
    let watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else { return };
        let mut map = incoming.lock().unwrap_or_else(|e| e.into_inner());
        if collect(&mut map, &event) {
            let _ = tx.try_send(());
        }
    }).map_err(|error| format!("Could not create project watcher: {error}"))?;
    let worker = Arc::clone(&roots);
    thread::Builder::new()
        .name("ce-ade-watcher".into())
        .spawn(move || drain_batches(app, worker, rx))
        .map_err(|error| format!("Could not start project watcher: {error}"))?;
    Ok(ProjectWatcher { watcher, roots, graph })
}

pub fn watch_project(app: AppHandle, owner: &str, project: &str) -> Result<(), String> {
    let path = PathBuf::from(project);
    if !path.is_dir() {
        return Err(format!("Project folder does not exist: {project}"));
    }
    // A restored or already registered project can skip identity resolution.
    crate::ignore_files::migrate(&path);
    let key = crate::index::project_key(&path);
    let mut service = WATCHER.lock().unwrap_or_else(|e| e.into_inner());
    if service.is_none() {
        *service = Some(start(app)?);
    }
    let Some(shared) = service.as_mut() else { unreachable!() };
    {
        let mut roots = shared.roots.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(root) = roots.get_mut(&key) {
            root.windows.insert(owner.into());
            return Ok(());
        }
        roots.insert(key.clone(), Root {
            windows: [owner.to_owned()].into(),
            path: path.clone(),
            label: project.to_string(),
            pending: Pending::default(),
        });
    }
    if let Err(error) = shared.watcher.watch(&path, RecursiveMode::Recursive) {
        let empty = {
            let mut roots = shared.roots.lock().unwrap_or_else(|e| e.into_inner());
            roots.remove(&key);
            roots.is_empty()
        };
        if empty {
            *service = None;
        }
        return Err(format!("Could not watch {project}: {error}"));
    }
    crate::index::invalidate_project(&path);
    shared.graph.attach(&path);
    drop(service);
    Ok(())
}

pub fn release_window(owner: &str) {
    let projects: Vec<_> = {
        let service = WATCHER.lock().unwrap_or_else(|e| e.into_inner());
        let Some(shared) = service.as_ref() else { return };
        let roots = shared.roots.lock().unwrap_or_else(|e| e.into_inner());
        roots.values().filter(|r| r.windows.contains(owner)).map(|r| r.label.clone()).collect()
    };
    for project in projects { unwatch_project(owner, &project); }
}

pub fn unwatch_project(owner: &str, project: &str) {
    let key = crate::index::project_key(Path::new(project));
    let mut service = WATCHER.lock().unwrap_or_else(|e| e.into_inner());
    let Some(shared) = service.as_mut() else { return };
    let (removed, empty) = {
        let mut roots = shared.roots.lock().unwrap_or_else(|e| e.into_inner());
        let Some(root) = roots.get_mut(&key) else { return };
        if !root.windows.remove(owner) || !root.windows.is_empty() { return; }
        (roots.remove(&key), roots.is_empty())
    };
    if let Some(root) = removed {
        shared.graph.detach(&root.path);
        let _ = shared.watcher.unwatch(&root.path);
    }
    if empty {
        *service = None;
    }
    drop(service);
    crate::index::invalidate_project(Path::new(project));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_batches_keep_structural_changes_and_signal_overflow() {
        let mut pending = Pending::default();
        pending.record("file".into(), true);
        pending.record("file".into(), false);
        assert_eq!(pending.paths.get("file"), Some(&true));
        for i in 0..MAX_PATHS_PER_EVENT {
            pending.record(i.to_string(), false);
        }
        assert!(pending.overflow);
        assert!(pending.paths.is_empty());
    }

    #[test]
    fn nested_roots_receive_relative_events_in_a_large_workspace() {
        let mut roots = HashMap::new();
        for label in (0..30).map(|i| format!("/p{i}")).chain(["/p0/sub".to_string()]) {
            let path = PathBuf::from(&label);
            roots.insert(crate::index::project_key(&path), Root {
                windows: Default::default(), path, label, pending: Pending::default(),
            });
        }
        assert!(collect_path(&mut roots, Path::new("/p0/sub/code.rs"), false));
        assert!(collect_path(&mut roots, Path::new("/p0/sub/.git/index"), true));
        assert!(roots["/p0"].pending.paths.contains_key("sub/code.rs"));
        assert!(roots["/p0/sub"].pending.paths.contains_key("code.rs"));
        assert!(roots["/p0/sub"].pending.git);
        assert_eq!(roots.values().filter(|r| r.pending.changed()).count(), 2);
    }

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

    #[test]
    fn ignore_file_events_distinguish_indexes_suggestions_and_agents() {
        assert!(is_index_rule_file(".gitignore"));
        assert!(is_index_rule_file("sub/.ignore"));
        assert!(is_index_rule_file(".ce-ade/ignore/index.ignore"));
        assert!(is_index_rule_file(".ce-ade/.index_ignore"));
        assert!(is_index_rule_file(".ce-ade/ignore/.indexignore"));
        for path in crate::ignore_files::SUGGESTION.paths() {
            assert!(crate::ignore_files::SUGGESTION.matches(path));
            assert!(!is_index_rule_file(path));
            assert!(!crate::agent_ignore::is_rule_file(path));
        }
        for path in [".ce-ade/ignore/.agentignore", ".ce-ade/ignore/agent.ignore", ".agentignore", "src/.agentignore", "src/.ce-ade/ignore/.agentignore"] {
            assert!(!is_index_rule_file(path));
            assert!(crate::agent_ignore::is_rule_file(path));
        }
        assert!(!crate::agent_ignore::is_rule_file("src/other.agentignore"));
        assert!(!is_index_rule_file(".ce-ade/ignore/.suggestionignore"));
    }
}
