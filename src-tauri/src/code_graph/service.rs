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
    roots: HashMap<String, Root>,
    queue: VecDeque<String>,
    stopping: bool,
}
struct Root {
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
        if !self.queue.contains(&key) {
            self.queue.push_back(key);
        }
    }
    fn take(&mut self) -> Option<Root> {
        let key = self.queue.pop_front()?;
        let root = self.roots.get_mut(&key)?;
        Some(Root {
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
            let report = |state: &str, generation: Option<i64>| {
                if !job.cancelled.load(Ordering::Acquire) {
                    let _=app.emit("code-graph-status",serde_json::json!({
                        "project":crate::index::project_key(&job.path),"state":state,"generation":generation
                    }));
                }
            };
            let status = crate::index::index_status(&job.path);
            if !status.ready || status.truncated {
                report(if status.truncated { "stale" } else { "waiting" }, None);
                continue;
            }
            report(if job.full { "indexing" } else { "updating" }, None);
            match Store::open(&app, &job.path).and_then(|mut db| {
                let paths = if job.full { None } else { Some(&job.changed) };
                super::indexer::refresh(&mut db, &job.path, paths, &job.cancelled)
            }) {
                Ok(generation) => report("ready", Some(generation)),
                Err(_) => report("failed", None),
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
