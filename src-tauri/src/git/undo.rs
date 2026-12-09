use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::command::{git, git_stdout};
use super::diff::ensure_repo;
use super::status::{current_branch, is_dirty};

const UNDO_FILE: &str = "ce-git/undo.json";
const PIN_PREFIX: &str = "refs/ce-git/undo/";
const SNAPSHOT_MESSAGE: &str = "ce-git undo";

/// How undo moves the branch back to `head_before`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum HeadReset {
    /// The action did not move the branch.
    #[default]
    None,
    /// `git reset --keep`: uncommitted edits made since stay, or the undo stops.
    Keep,
    /// `git reset --mixed`: the commit comes back and the files stay as they are.
    Mixed,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DroppedStash {
    pub hash: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct FileSnapshot {
    pub path: String,
    /// Blob with the old content. `None` means the file did not exist.
    pub blob: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct UndoRecord {
    pub action: String,
    pub label: String,
    pub branch: Option<String>,
    pub head_before: Option<String>,
    pub head_reset: HeadReset,
    /// Hidden stash commit holding work that was thrown away.
    pub worktree_snapshot: Option<String>,
    /// Visible stash the action made. Undo pops it back if it is still listed.
    pub own_stash: Option<String>,
    /// Oldest first, so storing them in order rebuilds the original list.
    pub dropped_stashes: Vec<DroppedStash>,
    pub file_snapshots: Vec<FileSnapshot>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UndoSummary {
    pub action: String,
    pub label: String,
    pub created_at: i64,
}

impl UndoRecord {
    pub fn new(action: &str, label: impl Into<String>) -> Self {
        Self {
            action: action.to_string(),
            label: label.into(),
            created_at: now_seconds(),
            ..Self::default()
        }
    }

    /// Remember the current branch and commit so undo can move back to them.
    pub fn with_head(mut self, repo: &Path, reset: HeadReset) -> Result<Self, String> {
        let current = current_branch(repo)?;
        self.branch = if current.detached {
            None
        } else {
            Some(current.name)
        };
        self.head_before = Some(head_hash(repo)?);
        self.head_reset = reset;
        Ok(self)
    }
}

pub fn last_undo(repo: &Path) -> Result<Option<UndoSummary>, String> {
    ensure_repo(repo)?;
    Ok(read_record(repo)?.map(|record| UndoSummary {
        action: record.action,
        label: record.label,
        created_at: record.created_at,
    }))
}

/// Save `record` as the one undo step for `repo`, replacing any older one.
pub fn record_undo(repo: &Path, record: &UndoRecord) -> Result<(), String> {
    clear_pins(repo);
    if let Some(hash) = &record.head_before {
        pin(repo, "head", hash)?;
    }
    if let Some(hash) = &record.worktree_snapshot {
        pin(repo, "worktree", hash)?;
    }
    if let Some(hash) = &record.own_stash {
        pin(repo, "own-stash", hash)?;
    }
    for (index, stash) in record.dropped_stashes.iter().enumerate() {
        pin(repo, &format!("stash-{index}"), &stash.hash)?;
    }
    for (index, file) in record.file_snapshots.iter().enumerate() {
        if let Some(blob) = &file.blob {
            pin(repo, &format!("file-{index}"), blob)?;
        }
    }
    let path = undo_path(repo)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not save the undo step: {error}"))?;
    }
    let text = serde_json::to_string_pretty(record)
        .map_err(|error| format!("Could not save the undo step: {error}"))?;
    fs::write(&path, text).map_err(|error| format!("Could not save the undo step: {error}"))
}

pub fn clear_undo(repo: &Path) {
    clear_pins(repo);
    if let Ok(path) = undo_path(repo) {
        let _ = fs::remove_file(path);
    }
}

/// Reverse the last recorded action. Returns a sentence for the activity log.
pub fn undo_last_action(repo: &Path) -> Result<String, String> {
    ensure_repo(repo)?;
    let Some(record) = read_record(repo)? else {
        return Err("There is nothing to undo.".into());
    };

    if record.head_reset != HeadReset::None {
        let Some(head) = record.head_before.as_deref() else {
            return Err("This undo step is missing the commit to go back to.".into());
        };
        let current = current_branch(repo)?;
        let here = if current.detached {
            None
        } else {
            Some(current.name.clone())
        };
        if here != record.branch {
            let name = record.branch.as_deref().unwrap_or("the detached commit");
            return Err(format!("Switch back to {name} to undo this."));
        }
        let mode = match record.head_reset {
            HeadReset::Mixed => "--mixed",
            _ => "--keep",
        };
        git(repo, &["reset", "-q", mode, head]).map_err(|error| {
            if error.to_ascii_lowercase().contains("not uptodate")
                || error.contains("would be overwritten")
            {
                "Your newer changes overlap the files undo would put back. Commit or stash them first."
                    .to_string()
            } else {
                error
            }
        })?;
    }

    for stash in &record.dropped_stashes {
        git(repo, &["stash", "store", "-m", &stash.message, &stash.hash])?;
    }

    if let Some(own) = record.own_stash.as_deref() {
        if let Some(id) = stash_id_for(repo, own) {
            git(repo, &["stash", "pop", &id]).map_err(|error| {
                format!("The branch moved back, but your stash could not be restored: {error}")
            })?;
        }
    }

    if let Some(snapshot) = record.worktree_snapshot.as_deref() {
        git(repo, &["stash", "apply", snapshot]).map_err(|error| {
            format!("The branch moved back, but your discarded work could not be restored: {error}")
        })?;
    }

    for file in &record.file_snapshots {
        restore_file(repo, file)?;
    }

    clear_undo(repo);
    Ok(format!("Undid: {}", record.label))
}

/// Move every uncommitted change, untracked files included, into a hidden stash.
///
/// The worktree ends up clean. Returns `None` when there was nothing to save.
pub fn snapshot_worktree(repo: &Path) -> Result<Option<String>, String> {
    if !is_dirty(repo)? {
        return Ok(None);
    }
    let hash = push_stash(repo, SNAPSHOT_MESSAGE)?;
    if let Some(hash) = &hash {
        if let Some(id) = stash_id_for(repo, hash) {
            git(repo, &["stash", "drop", &id])?;
        }
    }
    Ok(hash)
}

/// Stash every uncommitted change, untracked files included, under `message`.
///
/// Returns the new stash commit, or `None` when there was nothing to stash.
pub fn push_stash(repo: &Path, message: &str) -> Result<Option<String>, String> {
    let before = top_stash(repo);
    git(
        repo,
        &["stash", "push", "--include-untracked", "-m", message],
    )?;
    let after = top_stash(repo);
    if after.is_some() && after != before {
        Ok(after)
    } else {
        Ok(None)
    }
}

/// Save the current worktree content of each path so undo can write it back.
pub fn snapshot_files(repo: &Path, paths: &[String]) -> Result<Vec<FileSnapshot>, String> {
    let mut snapshots = Vec::new();
    for path in paths {
        let full = super::changes::contained_path(repo, path)?;
        let blob = if full.is_file() {
            let full_text = full.to_string_lossy().into_owned();
            Some(
                git(
                    repo,
                    &["hash-object", "-w", "--no-filters", "--", &full_text],
                )?
                .trim()
                .to_string(),
            )
        } else {
            None
        };
        snapshots.push(FileSnapshot {
            path: path.clone(),
            blob,
        });
    }
    Ok(snapshots)
}

pub fn head_hash(repo: &Path) -> Result<String, String> {
    git(repo, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .map(|hash| hash.trim().to_string())
        .map_err(|_| "Make a commit first.".to_string())
}

fn restore_file(repo: &Path, file: &FileSnapshot) -> Result<(), String> {
    let full = super::changes::contained_path(repo, &file.path)?;
    match &file.blob {
        Some(blob) => {
            let bytes = git_stdout(repo, &["cat-file", "blob", blob])?;
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not restore {}: {error}", file.path))?;
            }
            fs::write(&full, bytes)
                .map_err(|error| format!("Could not restore {}: {error}", file.path))
        }
        None => {
            if full.is_file() {
                fs::remove_file(&full)
                    .map_err(|error| format!("Could not remove {}: {error}", file.path))?;
            }
            Ok(())
        }
    }
}

fn top_stash(repo: &Path) -> Option<String> {
    git(repo, &["rev-parse", "-q", "--verify", "refs/stash"])
        .ok()
        .map(|hash| hash.trim().to_string())
        .filter(|hash| !hash.is_empty())
}

/// `stash@{n}` of the listed stash whose commit is `hash`.
fn stash_id_for(repo: &Path, hash: &str) -> Option<String> {
    let output = git(repo, &["stash", "list", "--format=%gd %H"]).ok()?;
    output.lines().find_map(|line| {
        let (id, commit) = line.trim().split_once(' ')?;
        (commit == hash).then(|| id.to_string())
    })
}

fn read_record(repo: &Path) -> Result<Option<UndoRecord>, String> {
    let path = undo_path(repo)?;
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(None);
    };
    // A record this build cannot read is treated as no undo step.
    Ok(serde_json::from_str(&text).ok())
}

fn undo_path(repo: &Path) -> Result<PathBuf, String> {
    let dir = git(repo, &["rev-parse", "--absolute-git-dir"])?;
    Ok(PathBuf::from(dir.trim()).join(UNDO_FILE))
}

fn pin(repo: &Path, name: &str, hash: &str) -> Result<(), String> {
    git(repo, &["update-ref", &format!("{PIN_PREFIX}{name}"), hash]).map(|_| ())
}

fn clear_pins(repo: &Path) {
    let Ok(output) = git(repo, &["for-each-ref", "--format=%(refname)", PIN_PREFIX]) else {
        return;
    };
    for name in output
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let _ = git(repo, &["update-ref", "-d", name]);
    }
}

fn now_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}
