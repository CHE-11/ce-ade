use super::storage::Store;
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{AppHandle, Emitter, Manager};

const MAX_PENDING: usize = 2000;

// A single writer bounds simultaneous SQLite caches and serializes aliases of
// one canonical worktree. Queued jobs hold paths, never source bytes.
#[derive(Default)]
struct Jobs {
    disabled: bool,
    roots: HashMap<String, Root>,
    queue: VecDeque<String>,
    stopping: bool,
}
#[derive(Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    pub project: String,
    pub state: &'static str,
    pub generation: Option<i64>,
    pub files: i64,
    pub symbols: i64,
    pub edges: i64,
    pub updated: Option<u64>,
    pub error: Option<&'static str>,
    pub progress: Progress,
}
#[derive(Clone, Default, serde::Serialize)]
pub(crate) struct Progress {
    pub total: usize,
    pub processed: usize,
    pub reused: usize,
    pub changed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub elapsed: u64,
}
static ACTIVE: std::sync::OnceLock<(Service, PathBuf)> = std::sync::OnceLock::new();
pub(super) fn reader(root: &Path) -> Option<(Status, PathBuf)> {
    let (service, cache) = ACTIVE.get()?;
    let inventory = crate::index::index_status(root);
    if !inventory.ready || inventory.truncated {
        return None;
    }
    let status = service.status(root);
    status.generation?;
    if !matches!(status.state, "ready" | "indexing" | "updating") {
        return None;
    }
    Some((status, super::storage::cache_path(cache, root).ok()?))
}
struct Root {
    force: bool,
    status: Status,
    path: PathBuf,
    full: bool,
    changed: BTreeSet<String>,
    cancelled: Arc<AtomicBool>,
}
impl Jobs {
    fn attach(&mut self, path: &Path) {
        self.roots
            .entry(crate::index::project_key(path))
            .or_insert_with(|| Root {
                force: false,
                status: Status {
                    project: crate::index::project_key(path),
                    state: if self.disabled { "disabled" } else { "waiting" },
                    ..Default::default()
                },
                path: path.to_owned(),
                full: true,
                changed: BTreeSet::new(),
                cancelled: Arc::default(),
            });
    }
    fn detach(&mut self, key: &str) {
        if let Some(root) = self.roots.remove(key) {
            root.cancelled.store(true, Ordering::Release);
        }
        self.queue.retain(|k| k != key);
    }
    fn schedule(&mut self, key: String, paths: Option<&[String]>) {
        if self.disabled || self.stopping {
            return;
        }
        let Some(root) = self.roots.get_mut(&key) else {
            return;
        };
        if paths.is_none() || paths.is_some_and(|p| p.len() + root.changed.len() > MAX_PENDING) {
            root.full = true;
            root.changed.clear();
            root.cancelled.store(true, Ordering::Release);
            root.cancelled = Arc::default();
        } else if !root.full {
            root.changed.extend(paths.unwrap().iter().cloned());
        }
        root.status.state = if root.full { "indexing" } else { "updating" };
        if !self.queue.contains(&key) {
            self.queue.push_back(key);
        }
    }
    fn take(&mut self) -> Option<Root> {
        let key = self.queue.pop_front()?;
        let root = self.roots.get_mut(&key)?;
        Some(Root {
            force: std::mem::take(&mut root.force),
            status: root.status.clone(),
            path: root.path.clone(),
            full: std::mem::take(&mut root.full),
            changed: std::mem::take(&mut root.changed),
            cancelled: root.cancelled.clone(),
        })
    }
}

#[derive(Clone, Default)]
pub(crate) struct Service(Arc<(Mutex<Jobs>, Condvar)>);

impl Service {
    pub(crate) fn start(app: &AppHandle) -> std::io::Result<()> {
        let service = Self::default();
        service.0.0.lock().unwrap().disabled =
            crate::app_settings::app_settings(app).is_ok_and(|s| !s.agents.code_graph);
        if let Ok(cache) = app.path().app_cache_dir() {
            let _ = ACTIVE.set((service.clone(), cache));
        }
        let worker = service.clone();
        let handle = app.clone();
        std::thread::Builder::new()
            .name("code-graph".into())
            .spawn(move || worker.run(handle))?;
        app.manage(service);
        Ok(())
    }

    pub(crate) fn attach(&self, path: &Path) {
        self.0
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .attach(path);
        self.schedule(path, None);
    }

    pub(crate) fn detach(&self, path: &Path) {
        self.0
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .detach(&crate::index::project_key(path));
    }

    pub(crate) fn schedule(&self, path: &Path, paths: Option<&[String]>) {
        self.0
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schedule(crate::index::project_key(path), paths);
        self.0.1.notify_one();
    }

    pub(crate) fn rebuild(&self, path: &Path) {
        let mut jobs = self.0.0.lock().unwrap_or_else(|e| e.into_inner());
        let key = crate::index::project_key(path);
        if let Some(r) = jobs.roots.get_mut(&key) {
            r.force = true;
        }
        jobs.schedule(key, None);
        self.0.1.notify_one();
    }
    pub(crate) fn status(&self, path: &Path) -> Status {
        let jobs = self.0.0.lock().unwrap_or_else(|e| e.into_inner());
        let key = crate::index::project_key(path);
        jobs.roots
            .get(&key)
            .map(|r| r.status.clone())
            .unwrap_or(Status {
                project: key,
                state: if jobs.disabled { "disabled" } else { "waiting" },
                ..Default::default()
            })
    }
    pub(crate) fn enable(&self, app: &AppHandle, enabled: bool) {
        let mut jobs = self.0.0.lock().unwrap_or_else(|e| e.into_inner());
        jobs.disabled = !enabled;
        jobs.queue.clear();
        for key in jobs.roots.keys().cloned().collect::<Vec<_>>() {
            let r = jobs.roots.get_mut(&key).unwrap();
            r.cancelled.store(true, Ordering::Release);
            r.status = Status {
                project: key.clone(),
                state: if enabled { "waiting" } else { "disabled" },
                ..Default::default()
            };
            let _ = app.emit("code-graph-status", &r.status);
            if enabled {
                jobs.schedule(key, None);
            }
        }
        self.0.1.notify_one();
    }
    pub(crate) fn stop(&self) {
        let mut jobs = self.0.0.lock().unwrap_or_else(|e| e.into_inner());
        jobs.stopping = true;
        for root in jobs.roots.values() {
            root.cancelled.store(true, Ordering::Release);
        }
        self.0.1.notify_one();
    }

    fn run(&self, app: AppHandle) {
        let (lock, wake) = &*self.0;
        loop {
            let job = {
                let jobs = lock.lock().unwrap_or_else(|e| e.into_inner());
                let mut jobs = wake
                    .wait_while(jobs, |j| !j.stopping && j.queue.is_empty())
                    .unwrap_or_else(|e| e.into_inner());
                if jobs.stopping {
                    return;
                }
                let Some(job) = jobs.take() else { continue };
                job
            };
            let key = crate::index::project_key(&job.path);
            let report = |state: &'static str,
                          success: Option<(i64, i64, i64, i64)>,
                          error: Option<&'static str>| {
                let mut jobs = lock.lock().unwrap_or_else(|e| e.into_inner());
                if job.cancelled.load(Ordering::Acquire) {
                    return;
                }
                let pending = jobs.queue.contains(&key);
                let Some(root) = jobs.roots.get_mut(&key) else {
                    return;
                };
                let s = &mut root.status;
                s.state = state;
                s.error = error;
                if let Some((generation, files, symbols, edges)) = success {
                    s.generation = Some(generation);
                    s.files = files;
                    s.symbols = symbols;
                    s.edges = edges;
                    s.updated = Some(
                        std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_millis() as u64,
                    );
                    if pending {
                        s.state = "updating";
                    }
                } else if matches!(state, "waiting" | "stale" | "failed") {
                    root.full = true;
                    root.changed.clear();
                }
                let status = s.clone();
                drop(jobs);
                let _ = app.emit("code-graph-status", status);
            };
            let status = crate::index::index_status(&job.path);
            if !status.ready {
                report("waiting", None, None);
                // Successful inventory publication schedules a full graph refresh.
                if !job.cancelled.load(Ordering::Acquire)
                    && crate::index::index_project(&app, &job.path).is_err()
                {
                    report(
                        "failed",
                        None,
                        Some("File inventory failed. Retry indexing."),
                    );
                }
                continue;
            }
            if status.truncated {
                report(
                    "stale",
                    None,
                    Some("Inventory truncated. Narrow the project or adjust index exclusions."),
                );
                continue;
            }
            report(if job.full { "indexing" } else { "updating" }, None, None);
            match Store::open(&app,&job.path).and_then(|mut db|{
                let generation=super::indexer::refresh(&mut db,&job.path,(!job.full).then_some(&job.changed),&job.cancelled,job.force,|progress|{
                    let mut jobs=lock.lock().unwrap_or_else(|e|e.into_inner());
                    if !job.cancelled.load(Ordering::Acquire) && let Some(r)=jobs.roots.get_mut(&key){r.status.progress=progress;}
                })?;
                Ok(db.connection().query_row("SELECT (SELECT count(*) FROM files),(SELECT count(*) FROM symbols),(SELECT count(*) FROM edges)",[],|r|{
                    let files:i64=r.get(0)?;
                    Ok((generation,files,r.get::<_,i64>(1)?-files,r.get(2)?))
                })?)
            }){
                Ok(counts)=>report("ready",Some(counts),None),
                Err(_)=>report("failed",None,Some("Check project access and cache space, then rebuild.")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coalesces_and_cancels_on_last_release() {
        let mut jobs = Jobs::default();
        let root = Path::new("src");
        let key = crate::index::project_key(root);
        jobs.attach(root);
        jobs.schedule(key.clone(), None);
        let first = jobs.take().unwrap();
        for _ in 0..5 {
            jobs.schedule(key.clone(), Some(&["file.rs".into()]));
        }
        let update = jobs.take().unwrap();
        assert!(!update.full);
        assert_eq!(update.changed.len(), 1);
        assert!(jobs.take().is_none());
        jobs.schedule(key.clone(), None);
        assert!(first.cancelled.load(Ordering::Acquire));
        let latest = jobs.take().unwrap();
        assert!(!latest.cancelled.load(Ordering::Acquire));
        jobs.detach(&key);
        assert!(latest.cancelled.load(Ordering::Acquire));
        jobs.schedule(key, None);
        assert!(jobs.take().is_none());
    }
}
