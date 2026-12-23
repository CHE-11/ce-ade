//! One managed worker per desktop process. Its stdin lifetime is the lease.
use super::{Report, launch, parse, script};
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Status,
    Start,
    Reconnect,
    Stop,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum State {
    Stopped,
    Starting,
    Connected,
    Reconnecting,
    Unavailable,
    Stopping,
    Failed,
}

#[derive(Serialize)]
pub struct Status {
    state: State,
    catalog: Option<Report>,
    error: Option<String>,
}

struct Worker {
    state: State,
    catalog: Option<Report>,
    error: Option<String>,
    jobs: std::collections::HashMap<String, std::sync::mpsc::Sender<serde_json::Value>>,
    input: Option<ChildStdin>,
    updated: Instant,
}
type Shared = Arc<Mutex<Worker>>;
static CURRENT: LazyLock<Mutex<Option<Shared>>> = LazyLock::new(Default::default);
const LOST: &str = "Paseo worker unavailable.";

impl Worker {
    fn new(input: Option<ChildStdin>) -> Self {
        Self {
            state: State::Starting,
            catalog: None,
            error: None,
            jobs: Default::default(),
            input,
            updated: Instant::now(),
        }
    }
    fn receive(&mut self, bytes: &[u8]) -> Result<(), String> {
        let frame: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| LOST)?;
        if let Some(job) = frame["job"].as_str() {
            if let Some(tx) = self.jobs.get(job) {
                let _ = tx.send(frame);
            }
            return Ok(());
        }
        let state = match frame.get("state").and_then(|s| s.as_str()) {
            Some("stopped") if self.state == State::Stopping => State::Stopped,
            Some(_) if self.state == State::Stopping => return Ok(()),
            Some("connected") if self.catalog.is_some() => State::Connected,
            Some("reconnecting") if self.catalog.is_some() => State::Reconnecting,
            Some("unavailable") if self.catalog.is_some() => State::Unavailable,
            None => {
                let catalog = parse(bytes)?;
                if self.state == State::Stopping {
                    return Ok(());
                }
                if self.state != State::Starting {
                    return Err(LOST.into());
                }
                self.catalog = Some(catalog);
                State::Connected
            }
            _ => return Err(LOST.into()),
        };
        self.updated = Instant::now();
        self.state = state;
        Ok(())
    }
    fn status(&self) -> Status {
        let state = if matches!(self.state, State::Connected | State::Reconnecting)
            && self.updated.elapsed() > Duration::from_secs(10)
        {
            State::Unavailable
        } else {
            self.state
        };
        Status {
            state,
            catalog: if state == State::Connected {
                self.catalog.clone()
            } else {
                None
            },
            error: self.error.clone(),
        }
    }
    fn stop(&mut self) {
        if self.input.take().is_some() {
            self.state = State::Stopping;
            self.updated = Instant::now();
        }
    }
}

fn supervise(mut child: Child, shared: Shared) {
    let stdout = child.stdout.take().expect("piped worker");
    let reader = shared.clone();
    let listener = std::thread::spawn(move || -> Result<(), String> {
        let mut lines = BufReader::new(stdout);
        loop {
            let mut frame = Vec::new();
            let size = (&mut lines)
                .take(16 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut frame)
                .map_err(|_| LOST)?;
            if size == 0 {
                return Ok(());
            }
            if size > 16 * 1024 * 1024 {
                return Err(LOST.into());
            }
            reader.lock().map_err(|_| LOST)?.receive(&frame)?;
        }
    });
    let success = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break exit.success(),
            Ok(None) => {}
            Err(_) => break false,
        }
        {
            let mut worker = shared.lock().unwrap_or_else(|e| e.into_inner());
            if worker.state == State::Stopping && worker.updated.elapsed() > Duration::from_secs(60)
            {
                crate::agent_cli::stop_tree(&mut child);
                break false;
            }
            if listener.is_finished() || worker.updated.elapsed() > Duration::from_secs(155) {
                worker.stop();
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    let result = listener.join().unwrap_or_else(|_| Err(LOST.into()));
    let mut worker = shared.lock().unwrap_or_else(|e| e.into_inner());
    worker.jobs.clear();
    worker.input = None;
    worker.catalog = None;
    if !success || result.is_err() || worker.state != State::Stopped {
        worker.state = State::Failed;
        worker.error=Some(result.err().unwrap_or_else(||"Paseo exited without confirming shutdown. Check the managed profile before restarting.".into()));
    }
}

pub fn control(app: &tauri::AppHandle, action: Action) -> Result<Status, String> {
    let mut current = CURRENT.lock().map_err(|_| LOST)?;
    if matches!(action, Action::Start)
        && current.as_ref().is_none_or(|w| {
            w.lock()
                .is_ok_and(|worker| matches!(worker.state, State::Stopped | State::Failed))
        })
    {
        let root = crate::app_settings::state_folder().join("paseo-managed");
        let (mut child, _) = launch(script(app)?, root, true)?;
        let shared = Arc::new(Mutex::new(Worker::new(child.stdin.take())));
        *current = Some(shared.clone());
        std::thread::spawn(move || supervise(child, shared));
    }
    apply(current.as_ref(), action)
}

fn apply(shared: Option<&Shared>, action: Action) -> Result<Status, String> {
    let Some(shared) = shared else {
        return Ok(Status {
            state: State::Stopped,
            catalog: None,
            error: None,
        });
    };
    let mut worker = shared.lock().map_err(|_| LOST)?;
    match action {
        Action::Stop | Action::Reconnect if !worker.jobs.is_empty() => {
            return Err("Wait for Paseo requests to finish first.".into());
        }
        Action::Stop => worker.stop(),
        Action::Reconnect if matches!(worker.state, State::Connected | State::Unavailable) => {
            worker
                .input
                .as_mut()
                .ok_or(LOST)?
                .write_all(b"reconnect\n")
                .map_err(|_| LOST)?;
            worker.state = State::Reconnecting;
            worker.updated = Instant::now();
        }
        _ => {}
    }
    Ok(worker.status())
}

type Profiles = std::collections::HashMap<String, Shared>;
static PROFILES: LazyLock<Mutex<Profiles>> = LazyLock::new(Default::default);

pub(crate) struct Job {
    worker: Shared,
    id: String,
    pub rx: std::sync::mpsc::Receiver<serde_json::Value>,
}
impl Job {
    pub fn send(&self, mut frame: serde_json::Value) -> Result<(), String> {
        frame["job"] = self.id.clone().into();
        let line = format!("{frame}\n");
        let mut w = self.worker.lock().map_err(|_| LOST)?;
        w.input
            .as_mut()
            .ok_or(LOST)?
            .write_all(line.as_bytes())
            .map_err(|_| LOST.into())
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut w) = self.worker.lock() {
            w.jobs.remove(&self.id);
        }
    }
}

pub(crate) fn job(app: &tauri::AppHandle, project: &str) -> Result<Job, String> {
    use sha2::{Digest, Sha256};
    let key = format!("{:x}", Sha256::digest(project.as_bytes()));
    let worker = {
        let mut profiles = PROFILES.lock().map_err(|_| LOST)?;
        if profiles.get(&key).is_none_or(|w| {
            w.lock()
                .is_ok_and(|w| matches!(w.state, State::Stopped | State::Failed))
        }) {
            let root = crate::app_settings::state_folder()
                .join("paseo-chats")
                .join(&key);
            let (mut child, _) = super::launch_worker(script(app)?, root, true, Some(project))?;
            let shared = Arc::new(Mutex::new(Worker::new(child.stdin.take())));
            profiles.insert(key.clone(), shared.clone());
            std::thread::spawn(move || supervise(child, shared));
        }
        profiles[&key].clone()
    };
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    let start = Instant::now();
    loop {
        super::super::prompt_stop::check()?;
        {
            let mut w = worker.lock().map_err(|_| LOST)?;
            match w.status().state {
                State::Connected => {
                    w.jobs.insert(id.clone(), tx);
                    break;
                }
                State::Starting if start.elapsed() < Duration::from_secs(155) => {}
                _ => return Err(w.error.clone().unwrap_or_else(|| LOST.into())),
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(Job { worker, id, rx })
}

pub(crate) fn models(
    app: &tauri::AppHandle,
    project: Option<&str>,
    refresh: bool,
) -> Result<Vec<super::super::SessionModelCatalog>, String> {
    let Some(project) = project.filter(|p| !p.is_empty()) else {
        return Ok(Vec::new());
    };
    if !std::path::Path::new(project).is_absolute() || !std::path::Path::new(project).is_dir() {
        return Err("Choose a local Paseo project.".into());
    }
    let worker = job(app, project)?;
    let ids = if refresh {
        worker.send(serde_json::json!({"op":"models"}))?;
        let frame = worker
            .rx
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| LOST)?;
        serde_json::from_value::<Vec<String>>(frame["models"].clone())
            .map_err(|_| "Paseo model refresh failed.")?
    } else {
        worker
            .worker
            .lock()
            .map_err(|_| LOST)?
            .catalog
            .as_ref()
            .ok_or(LOST)?
            .models
            .clone()
    };
    Ok(vec![super::super::SessionModelCatalog {
        agent: "codex".into(),
        session: "paseo".into(),
        cwd: project.into(),
        models: ids
            .into_iter()
            .map(|id| super::super::AdvertisedModel {
                name: id.clone(),
                id,
                fast: false,
            })
            .collect(),
    }])
}

pub fn project_control(
    app: &tauri::AppHandle,
    project: Option<&str>,
    action: Action,
) -> Result<Status, String> {
    use sha2::{Digest, Sha256};
    if let Some(project) = project.filter(|p| !p.is_empty()) {
        if matches!(action, Action::Start) {
            if !std::path::Path::new(project).is_absolute()
                || !std::path::Path::new(project).is_dir()
            {
                return Err("Open a project to start Paseo.".into());
            }
            drop(job(app, project)?);
        }
        let key = format!("{:x}", Sha256::digest(project.as_bytes()));
        let worker = PROFILES.lock().map_err(|_| LOST)?.get(&key).cloned();
        return apply(worker.as_ref(), action);
    }
    let profiles = PROFILES.lock().map_err(|_| LOST)?;
    let mut active = profiles
        .values()
        .filter(|w| w.lock().is_ok_and(|w| !matches!(w.state, State::Stopped)));
    let one = active.next();
    if active.next().is_some() {
        return Err("Select a project to manage its Paseo daemon.".into());
    }
    if one.is_none() && !matches!(action, Action::Status) {
        return Err("Open a project to start Paseo.".into());
    }
    apply(one, action)
}

pub fn release_project(project: &str) {
    use sha2::{Digest, Sha256};
    let key = format!("{:x}", Sha256::digest(project.as_bytes()));
    if let Ok(profiles) = PROFILES.lock()
        && let Some(worker) = profiles.get(&key)
        && let Ok(mut w) = worker.lock()
        && w.jobs.is_empty()
    {
        w.stop();
    }
}

pub fn shutdown() {
    if let Ok(profiles) = PROFILES.lock() {
        for worker in profiles.values() {
            if let Ok(mut w) = worker.lock() {
                w.stop();
            }
        }
    }
    if let Ok(current) = CURRENT.lock()
        && let Some(shared) = current.as_ref()
        && let Ok(mut worker) = shared.lock()
    {
        worker.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn heartbeat_requires_valid_catalog_and_stale_data_is_hidden() {
        let mut w = Worker::new(None);
        let heartbeat = br#"{"state":"connected"}"#;
        assert!(w.receive(heartbeat).is_err());
        w.receive(br#"{"version":"0.22.3","models":["codex"],"modes":[]}"#)
            .unwrap();
        assert!(w.status().catalog.is_some());
        w.updated -= Duration::from_secs(20);
        assert_eq!(w.status().state, State::Unavailable);
        assert!(w.status().catalog.is_none());
        w.receive(heartbeat).unwrap();
        assert_eq!(w.status().state, State::Connected);
        assert!(w.receive(br#"{"state":"stopped"}"#).is_err());
        w.state = State::Stopping;
        w.receive(heartbeat).unwrap();
        assert_eq!(w.status().state, State::Stopping);
        w.receive(br#"{"state":"stopped"}"#).unwrap();
    }
}
