//! Groups of AI changes that can be undone together.
//!
//! A run keeps the exact bytes from before and after. Undo only replaces a note that still has the AI's text.
use super::{DIR, MAX_NOTE_BYTES, relative, trash_folder, under};
use crate::fs_edit;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const KEEP: usize = 40;
const MAX_FILES: usize = 20_000;
const MAX_TOTAL: usize = 256 * 1024 * 1024;
const TRACKED: &[&str] = &["md", "markdown", "mdx", "mdc", "txt", "csv", "canvas"];

/// One writer at a time, so a mark cannot be lost to a finish.
static LOCK: Mutex<()> = Mutex::new(());

/// A file's bytes. Text is stored as text so a run file stays readable and small.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Body(Vec<u8>);

impl Serialize for Body {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match std::str::from_utf8(&self.0) {
            Ok(text) => (0, text).serialize(serializer),
            Err(_) => (1, base64::engine::general_purpose::STANDARD.encode(&self.0)).serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for Body {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let (kind, text) = <(u8, String)>::deserialize(deserializer)?;
        if kind == 0 {
            return Ok(Self(text.into_bytes()));
        }
        base64::engine::general_purpose::STANDARD.decode(text).map(Self).map_err(serde::de::Error::custom)
    }
}

impl Body {
    fn text(&self) -> Option<String> {
        fs_edit::decode(&self.0).map(|(text, _)| text)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Modified,
    Created,
    Deleted,
    Renamed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    kind: Kind,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    yours: bool,
    #[serde(default)]
    undone: bool,
    /// Where a batch put the removed note, so undo does not leave a second copy.
    #[serde(default)]
    trash: Option<String>,
    before: Option<Body>,
    after: Option<Body>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    label: String,
    chat: Option<String>,
    started_at: u64,
    finished_at: Option<u64>,
    #[serde(default)]
    late: bool,
    #[serde(default)]
    partial: bool,
    #[serde(default)]
    yours: HashSet<String>,
    #[serde(default)]
    files: Vec<Entry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunFile {
    pub path: String,
    pub kind: Kind,
    pub from: Option<String>,
    pub yours: bool,
    pub undone: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Run {
    pub id: String,
    pub label: String,
    pub chat: Option<String>,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    pub late: bool,
    pub partial: bool,
    pub files: Vec<RunFile>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Skipped {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Undone {
    pub run: Run,
    pub skipped: Vec<Skipped>,
}

#[derive(Debug, Serialize)]
pub(crate) struct FileText {
    pub before: Option<String>,
    pub after: Option<String>,
    pub current: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Change {
    pub path: String,
    pub expected: Option<String>,
    pub text: Option<String>,
}

impl From<Record> for Run {
    fn from(record: Record) -> Self {
        let files = record.files.into_iter()
            .map(|file| RunFile { path: file.path, kind: file.kind, from: file.from, yours: file.yours, undone: file.undone }).collect();
        Self {
            id: record.id, label: record.label, chat: record.chat, started_at: record.started_at, finished_at: record.finished_at,
            late: record.late, partial: record.partial, files,
        }
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

fn guard() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn record_path(store: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.len() > 100 || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')) {
        return Err("Invalid run ID.".into());
    }
    Ok(store.join(format!("{id}.json")))
}

fn read(path: &Path) -> Result<Option<Record>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| format!("The saved changes could not be read: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("The saved changes could not be read: {error}")),
    }
}

fn write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("The run has no folder.")?).map_err(|error| error.to_string())?;
    fs_edit::atomic_write(path, &serde_json::to_vec(value).map_err(|error| error.to_string())?)
}

/// Text files an AI could reasonably change. Git's ignore files do not apply, because ignored notes need undo too.
fn tracked(path: &str, trash: &str) -> bool {
    let first = path.split('/').next().unwrap_or_default();
    if [".git", "node_modules", "target", ".ce-ade", ".trash"].iter().any(|name| first.eq_ignore_ascii_case(name)) || under(path, trash) {
        return false;
    }
    // Only these two folders of the vault's own data hold text the user writes.
    !under(path, DIR) || path == DIR || under(path, &format!("{DIR}/rules")) || under(path, &format!("{DIR}/skills"))
}

fn is_tracked_file(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, end)| TRACKED.iter().any(|known| end.eq_ignore_ascii_case(known)))
}

type Files = BTreeMap<String, Body>;

fn snapshot(root: &Path) -> (Files, bool) {
    let trash = trash_folder(root);
    let base = root.to_owned();
    let mut files = Files::new();
    let (mut total, mut partial) = (0, false);
    let walk = ignore::WalkBuilder::new(root)
        .standard_filters(false)
        .filter_entry(move |entry| {
            entry.depth() == 0 || !matches!(entry.file_name().to_str(), Some(".git" | "node_modules")) && relative(&base, entry.path()).is_some_and(|path| tracked(&path, &trash))
        })
        .build();
    for entry in walk {
        let Ok(entry) = entry else {
            partial = true;
            continue;
        };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Some(path) = relative(root, entry.path()).filter(|path| is_tracked_file(path)) else { continue };
        if files.len() >= MAX_FILES || total >= MAX_TOTAL || entry.metadata().map_or(true, |meta| meta.len() > MAX_NOTE_BYTES) {
            partial = true;
            continue;
        }
        match std::fs::read(entry.path()) {
            Ok(bytes) => {
                total += bytes.len();
                files.insert(path, Body(bytes));
            }
            Err(_) => partial = true,
        }
    }
    (files, partial)
}

fn before_path(store: &Path, id: &str) -> PathBuf {
    store.join(format!("{id}.before"))
}

pub(super) fn begin(store: &Path, root: &Path, id: &str, label: &str, chat: Option<String>) -> Result<(), String> {
    let path = record_path(store, id)?;
    let _guard = guard();
    if path.exists() {
        return Err("These changes are already being recorded.".into());
    }
    let (files, partial) = snapshot(root);
    write(&before_path(store, id), &files)?;
    write(&path, &Record {
        id: id.into(), label: label.into(), chat, started_at: now(), finished_at: None, late: false, partial, yours: HashSet::new(), files: Vec::new(),
    })
}

fn diff(before: Files, mut after: Files, yours: &HashSet<String>) -> Vec<Entry> {
    let mut files = Vec::new();
    let mut gone = Vec::new();
    for (path, old) in before {
        match after.remove(&path) {
            Some(new) if new == old => {}
            Some(new) => files.push(Entry { yours: yours.contains(&path), path, kind: Kind::Modified, from: None, undone: false, trash: None, before: Some(old), after: Some(new) }),
            None => gone.push((path, old)),
        }
    }
    for (path, new) in after {
        // The same text at a new path is a rename. Empty files say nothing about where they came from.
        let moved = (!new.0.is_empty()).then(|| gone.iter().position(|(_, old)| *old == new)).flatten().map(|at| gone.remove(at));
        let (kind, from, before) = moved.map_or((Kind::Created, None, None), |(from, old)| (Kind::Renamed, Some(from), Some(old)));
        let mine = yours.contains(&path) || from.as_ref().is_some_and(|from| yours.contains(from));
        files.push(Entry { path, kind, from, yours: mine, undone: false, trash: None, before, after: Some(new) });
    }
    files.extend(gone.into_iter().map(|(path, old)| Entry { yours: yours.contains(&path), path, kind: Kind::Deleted, from: None, undone: false, trash: None, before: Some(old), after: None }));
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files
}

/// Compares the vault with how it was when the run began. None when that run was never started.
pub(super) fn finish(store: &Path, root: &Path, id: &str, late: bool) -> Result<Option<Run>, String> {
    let path = record_path(store, id)?;
    let _guard = guard();
    let Some(mut record) = read(&path)? else { return Ok(None) };
    if record.finished_at.is_some() {
        return Ok(Some(record.into()));
    }
    let saved = before_path(store, id);
    let bytes = std::fs::read(&saved).map_err(|error| format!("The notes from before this run could not be read: {error}"))?;
    let before: Files = serde_json::from_slice(&bytes).map_err(|error| format!("The notes from before this run could not be read: {error}"))?;
    let (after, partial) = snapshot(root);
    record.partial |= partial;
    record.late = late;
    record.finished_at = Some(now());
    record.files = diff(before, after, &record.yours);
    if record.files.is_empty() {
        let _ = std::fs::remove_file(&path);
    } else {
        write(&path, &record)?;
    }
    let _ = std::fs::remove_file(saved);
    prune(store);
    Ok(Some(record.into()))
}

pub(super) fn mark(store: &Path, paths: &[String]) -> Result<(), String> {
    let _guard = guard();
    mark_open(store, paths)
}

/// Notes changed by someone other than the running agent. Undoing its run must keep them.
fn mark_open(store: &Path, paths: &[String]) -> Result<(), String> {
    for mut record in records(store) {
        if record.finished_at.is_some() {
            continue;
        }
        record.yours.extend(paths.iter().map(|path| path.replace('\\', "/")));
        write(&record_path(store, &record.id)?, &record)?;
    }
    Ok(())
}

/// Saved runs, newest first. One unreadable file does not hide the others.
fn records(store: &Path) -> Vec<Record> {
    let mut found: Vec<Record> = std::fs::read_dir(store).into_iter().flatten().flatten()
        .filter(|entry| entry.path().extension().is_some_and(|end| end == "json"))
        .filter_map(|entry| read(&entry.path()).ok().flatten())
        .collect();
    found.sort_by_key(|record| std::cmp::Reverse(record.started_at));
    found
}

fn prune(store: &Path) {
    for record in records(store).into_iter().skip(KEEP) {
        if let Ok(path) = record_path(store, &record.id) {
            let _ = std::fs::remove_file(path);
            let _ = std::fs::remove_file(before_path(store, &record.id));
        }
    }
}

pub(super) fn list(store: &Path) -> Result<Vec<Run>, String> {
    Ok(records(store).into_iter().map(Run::from).collect())
}

fn current(root: &Path, path: &str) -> Result<Option<Body>, String> {
    let file = fs_edit::resolve(root, path)?;
    match std::fs::read(&file) {
        Ok(bytes) => Ok(Some(Body(bytes))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {path}: {error}")),
    }
}

fn put(root: &Path, path: &str, body: &Body) -> Result<(), String> {
    let file = fs_edit::resolve(root, path)?;
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("Could not create the folder of {path}: {error}"))?;
    }
    fs_edit::atomic_write(&file, &body.0)
}

fn delete(root: &Path, path: &str) -> Result<(), String> {
    std::fs::remove_file(fs_edit::resolve(root, path)?).map_err(|error| format!("Could not remove {path}: {error}"))
}

/// Puts one note back, or says why it was left alone.
fn restore(root: &Path, file: &Entry) -> Result<(), String> {
    if file.yours {
        return Err("You also edited this note during the run.".into());
    }
    if current(root, &file.path)? != file.after {
        return Err(if file.after.is_none() { "A note with this name exists again." } else { "This note changed after the run." }.into());
    }
    match file.kind {
        // The run keeps the note's text, so nothing is lost.
        Kind::Created => delete(root, &file.path),
        Kind::Modified | Kind::Deleted => {
            put(root, &file.path, file.before.as_ref().ok_or("The earlier text is missing.")?)?;
            if let Some(trash) = &file.trash && current(root, trash).is_ok_and(|copy| copy == file.before) {
                let _ = delete(root, trash);
            }
            Ok(())
        }
        Kind::Renamed => {
            let from = file.from.as_ref().ok_or("The earlier name is missing.")?;
            if current(root, from)?.is_some() {
                return Err(format!("{from} exists again."));
            }
            put(root, from, file.before.as_ref().ok_or("The earlier text is missing.")?)?;
            delete(root, &file.path)
        }
    }
}

pub(super) fn undo(store: &Path, root: &Path, id: &str, paths: Option<&[String]>) -> Result<Undone, String> {
    let path = record_path(store, id)?;
    let _guard = guard();
    let mut record = read(&path)?.filter(|record| record.finished_at.is_some()).ok_or("These changes can no longer be undone.")?;
    let mut skipped = Vec::new();
    let mut touched = Vec::new();
    for file in &mut record.files {
        if file.undone || paths.is_some_and(|paths| !paths.contains(&file.path)) {
            continue;
        }
        match restore(root, file) {
            Ok(()) => {
                file.undone = true;
                touched.push(file.path.clone());
                touched.extend(file.from.clone());
            }
            Err(reason) => skipped.push(Skipped { path: file.path.clone(), reason }),
        }
    }
    write(&path, &record)?;
    mark_open(store, &touched)?;
    Ok(Undone { run: record.into(), skipped })
}

pub(super) fn text(store: &Path, root: &Path, id: &str, path: &str) -> Result<FileText, String> {
    let record = read(&record_path(store, id)?)?.ok_or("These changes are no longer saved.")?;
    let file = record.files.iter().find(|file| file.path == path).ok_or("This note is not part of these changes.")?;
    let shown = |body: Option<&Body>| body.and_then(Body::text);
    Ok(FileText { before: shown(file.before.as_ref()), after: shown(file.after.as_ref()), current: shown(current(root, path)?.as_ref()) })
}

fn unix(text: &str) -> String {
    text.replace("\r\n", "\n")
}

/// Writes a batch as one run. Every note is checked first, and a failure part way puts back what was written.
pub(super) fn apply(store: &Path, root: &Path, id: &str, label: &str, changes: Vec<Change>) -> Result<Run, String> {
    let path = record_path(store, id)?;
    let _guard = guard();
    if path.exists() {
        return Err("These changes were already applied.".into());
    }
    let trash = trash_folder(root);
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for change in changes {
        let name = crate::files::normalize_relative(&change.path)?;
        if !is_tracked_file(&name) || !tracked(&name, &trash) {
            return Err(format!("{name} is not a note in this vault."));
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("{name} is listed twice."));
        }
        let before = current(root, &name)?;
        let decoded = before.as_ref().map(|body| fs_edit::decode(&body.0).ok_or_else(|| format!("{name} cannot be edited as text."))).transpose()?;
        if decoded.as_ref().map(|(text, _)| unix(text)) != change.expected.as_deref().map(unix) {
            return Err(format!("{name} changed since these edits were prepared. Nothing was written."));
        }
        let after = change.text.map(|text| match &decoded {
            Some((old, encoding)) => Body(fs_edit::encode(&text, encoding, fs_edit::detect_eol(old))),
            None => Body(text.into_bytes()),
        });
        let kind = match (&before, &after) {
            (Some(_), Some(_)) => Kind::Modified,
            (None, Some(_)) => Kind::Created,
            (Some(_), None) => Kind::Deleted,
            (None, None) => continue,
        };
        if before == after {
            continue;
        }
        let bin = (kind == Kind::Deleted).then(|| format!("{trash}/{}__{}", now(), name.replace('/', "__")));
        files.push(Entry { path: name, kind, from: None, yours: false, undone: false, trash: bin, before, after });
    }
    if files.is_empty() {
        return Err("There is nothing to change.".into());
    }
    let mut record = Record {
        id: id.into(), label: label.into(), chat: None, started_at: now(), finished_at: Some(now()), late: false, partial: false, yours: HashSet::new(), files,
    };
    // Saved first, so a crash part way can still be undone.
    write(&path, &record)?;
    for at in 0..record.files.len() {
        let file = &record.files[at];
        let written = match &file.after {
            Some(after) => put(root, &file.path, after),
            None => put(root, file.trash.as_ref().unwrap(), file.before.as_ref().unwrap()).and_then(|()| delete(root, &file.path)),
        };
        if let Err(error) = written {
            let stuck: Vec<Entry> = record.files.drain(..at).filter(|file| restore(root, file).is_err()).collect();
            if stuck.is_empty() {
                let _ = std::fs::remove_file(&path);
                return Err(format!("{error} Nothing was changed."));
            }
            let names = stuck.iter().map(|file| file.path.as_str()).collect::<Vec<_>>().join(", ");
            record.files = stuck;
            write(&path, &record)?;
            return Err(format!("{error} These notes were changed and could not be put back: {names}."));
        }
    }
    let touched: Vec<String> = record.files.iter().map(|file| file.path.clone()).collect();
    mark_open(store, &touched)?;
    prune(store);
    Ok(record.into())
}
