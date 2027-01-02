//! Host-only Git operations. A client can act only on a managed checkout and
//! must return the reviewed branch, index and checkout revision unchanged.
use super::*;
use crate::git::{command::git, worktrees::{comparison_base, comparison_target}};
use super::files::safe_name;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Stage { path: String, revision: String },
    StageDeletion { path: String },
    Unstage { path: String },
    Commit { message: String },
    Merge,
    Publish,
    Fetch,
    Pull,
    Discard,
}

const BLOCKED: &str = "This Git operation is not possible in the current state.";
const LOCAL: &str = "Review this change on the host. It includes protected files, binary data or a large diff.";
const STALE_REVIEW: &str = "The checkout changed. Review the latest changes again.";

// Porcelain v2 gives us the current branch, commit, index blob IDs, modes
// and paths in one invocation. Preserve the NUL framing even for odd names.
struct Snapshot {
    branch: String,
    head: String,
    changes: String,
    staged: bool,
    deleted: Vec<String>,
    staged_deletions: Vec<String>,
}

fn snapshot(path: &Path) -> Result<Snapshot, String> {
    let raw = git(path, &["status", "--porcelain=v2", "--branch", "--no-ahead-behind",
        "--no-renames", "-z", "-uall"])?;
    let mut state = Snapshot {
        branch: String::new(), head: String::new(), changes: String::new(), staged: false,
        deleted: Vec::new(), staged_deletions: Vec::new(),
    };
    for record in raw.split_terminator('\0') {
        if let Some(header) = record.strip_prefix("# ") {
            if let Some(value) = header.strip_prefix("branch.head ") { state.branch = value.into(); }
            if let Some(value) = header.strip_prefix("branch.oid ") { state.head = value.into(); }
            continue;
        }
        if record.starts_with("1 ") {
            let mut fields = record.splitn(9, ' ');
            let status = fields.nth(1).ok_or(LOCAL)?;
            let file = fields.last().ok_or(LOCAL)?;
            state.staged |= !status.starts_with('.');
            if safe_name(file) && !file.contains('\u{fffd}') {
                match status {
                    ".D" if state.deleted.len() < 1000 => state.deleted.push(file.to_string()),
                    "D." if state.staged_deletions.len() < 1000 => state.staged_deletions.push(file.to_string()),
                    _ => {}
                }
            }
        } else if !record.starts_with("? ") {
            // Conflict records and unsupported formats require local review.
            return Err(LOCAL.into());
        }
        state.changes.push_str(record);
        state.changes.push('\0');
    }
    if state.branch.is_empty() || state.branch == "(detached)" ||
        !matches!(state.head.len(), 40 | 64) || !state.head.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(STALE_REVIEW.into());
    }
    Ok(state)
}

fn patch(root: &Path, refs: &[&str]) -> Result<String, String> {
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
    args.extend_from_slice(refs);
    args.extend(["--name-only", "-z", "--"]);
    let names = git(root, &args)?;
    if names.split_terminator('\0').any(|path| !safe_name(path) || path.contains('\u{fffd}')) {
        return Err(LOCAL.into());
    }
    args.truncate(args.len() - 3);
    args.push("--");
    let text = git(root, &args)?;
    if text.len() > 128 * 1024 || text.contains("Binary files ") || text.contains('\u{fffd}') {
        return Err(LOCAL.into());
    }
    Ok(text)
}

impl Share {
    /// The Controller watches these even when another computer is open. No catalog,
    /// chat data, absolute paths or patches, and never enumerate unshared Git worktrees.
    pub(super) fn worktree_summaries(&self) -> Result<Value, String> {
        let spaces = self.spaces.lock().map_err(|_| DENIED)?.clone();
        let mut targets = HashMap::new();
        let mut rows = Vec::new();
        for (index, space) in spaces.iter().enumerate() {
            if !space.git || space.retired { continue; }
            let Ok(root) = self.root(index) else { continue };
            let path = Path::new(&root);
            if !path.join(".git").exists() { continue; }
            let Ok(raw) = git(path, &["status", "--porcelain=v2", "--branch", "--no-ahead-behind",
                "--no-renames", "-z", "-unormal"]) else { continue };
            let mut records = raw.split_terminator('\0');
            let Some(head) = records.clone().find_map(|s| s.strip_prefix("# branch.oid ")) else { continue };
            let Some(branch) = records.clone().find_map(|s| s.strip_prefix("# branch.head ")) else { continue };
            let dirty = records.any(|s| !s.starts_with("# "));
            let target = targets.entry(space.main).or_insert_with(|| comparison_target(path).ok().flatten());
            let ahead = target.as_ref().and_then(|(_, tip)| {
                if head == "(initial)" { return Some(false); }
                comparison_base(path, tip, head).ok().map(|base| base != head)
            });
            let project = spaces[space.main].path.file_name().unwrap_or_default().to_string_lossy();
            let branch = if branch == "(detached)" { head.get(..8).unwrap_or(branch) } else { branch };
            rows.push(json!({"id":space.identity.id, "project":project, "branch":branch,
                "managed":space.managed, "dirty":dirty, "ahead":ahead}));
        }
        Ok(Value::Array(rows))
    }

    pub(super) fn review(&self, id: Uuid, operation: Option<(String, Action)>, access: Access) -> Result<Value, String> {
        // `Request::needs` already checked the action. These only say what the device may offer.
        let (edit, full) = (access >= Access::Edit, access >= Access::Full);
        let path = self.folder(id)?;
        let space = self.spaces.lock().map_err(|_| DENIED)?.iter()
            .find(|s| s.identity.id == id && s.git && !s.retired).cloned().ok_or(BLOCKED)?;
        if !space.managed {
            // A shared project folder can itself be on a topic branch. Only a
            // managed checkout can ever reach an integration action below.
            if operation.is_some() || !path.join(".git").exists() { return Err(BLOCKED.into()); }
            let current = snapshot(&path).map_err(|_| LOCAL)?;
            let mut target = String::new();
            let mut committed = String::new();
            if let Some((name, tip)) = comparison_target(&path).map_err(|_| LOCAL)? {
                let base = comparison_base(&path, &tip, &current.head).map_err(|_| LOCAL)?;
                if base != current.head {
                    target = name;
                    committed = patch(&path, &[&base, &current.head])?;
                }
            }
            return Ok(json!({"revision":"", "branch":current.branch, "target":target, "committed":committed,
                "staged":"", "commit":false, "merge":false, "publish":false}));
        }
        let main = PathBuf::from(self.root(space.main)?);
        let current = snapshot(&path)?;
        if current.branch != space.name || !space.name.starts_with("agent-") { return Err(STALE_REVIEW.into()); }
        let primary = snapshot(&main)?;
        let (branch, tip, status) = (&current.branch, &current.head, &current.changes);
        let (target, base, main_status) = (&primary.branch, &primary.head, &primary.changes);
        let staged = if current.staged { patch(&path, &["--cached", tip])? } else { String::new() };
        let fork = comparison_base(&path, base, tip).map_err(|_| LOCAL)?;
        let committed = if &fork == tip { String::new() } else { patch(&path, &[&fork, tip])? };
        let ready = status.is_empty() && tip != base && !committed.is_empty()
            && git(&path, &["merge-base","--is-ancestor",base.trim(),tip.trim()]).is_ok();
        let tracking = format!("refs/remotes/origin/{}", space.name);
        let remote = if edit { git(&path, &["rev-parse","--verify",&tracking]).ok().map(|s| s.trim().to_owned()) } else { None };
        let pull = status.is_empty() && remote.as_ref().is_some_and(|head| head != tip
            && git(&path, &["merge-base","--is-ancestor",tip.trim(),head.trim()]).is_ok());
        let incoming = if pull { patch(&path, &[tip.trim(), remote.as_ref().unwrap().trim()])? } else { String::new() };
        let discard = edit && status.is_empty()
            && git(&path, &["status","--porcelain=v1","--ignored","-uall"])?.is_empty();
        let review = json!([id,branch,target,base,tip,status,main_status,staged,committed,remote,incoming,discard]);
        let revision = format!("{:x}", Sha256::digest(review.to_string().as_bytes()));
        let Some((expected, action)) = operation else {
            return Ok(json!({"revision":revision,"target":target.trim(),"branch":branch.trim(),
                "sync":edit,"incoming":incoming,"discard":discard,
                "deleted":current.deleted,"stagedDeletions":current.staged_deletions,
                "staged":staged,"committed":committed,"merge":ready && main_status.is_empty() && full,
                "publish":ready && full,"commit":edit}));
        };
        if expected != revision { return Err(STALE_REVIEW.into()); }
        match action {
            Action::Fetch => {
                // Only the current managed branch. Ignore configured wildcard refspecs.
                let spec = format!("refs/heads/{}:{tracking}", space.name);
                git(&path, &["fetch","--no-tags","--no-recurse-submodules","--refmap=","origin",&spec])
                    .map_err(|_| "Cannot fetch this branch from origin. Check host credentials and the published branch.")?;
            }
            Action::Pull if pull && !incoming.is_empty() => {
                self.processes.require_idle(id)?;
                git(&path, &["merge","--ff-only",remote.as_ref().unwrap().trim()])?;
            }
            Action::Discard if discard => self.retire(&space, tip.trim())?,
            Action::Stage { path: file, revision } => {
                if files::open(&path, &file)?["revision"] != revision { return Err(STALE_REVIEW.into()); }
                git(&path, &["--literal-pathspecs","add","--",&file])?;
            }
            Action::StageDeletion { path: file } if current.deleted.contains(&file) => {
                if !matches!(path.join(&file).symlink_metadata(), Err(error) if error.kind() == std::io::ErrorKind::NotFound) {
                    return Err(STALE_REVIEW.into());
                }
                // Only remove the reviewed index entry. Never stage or delete a
                // new file that appears after the missing-file check.
                git(&path, &["--literal-pathspecs", "rm", "--cached", "--", &file])?;
            }
            Action::Unstage { path: file } if safe_name(&file) => {
                git(&path, &["--literal-pathspecs","restore","--staged","--",&file])?;
            }
            Action::Commit { message } if !staged.is_empty() => {
                if message.trim().is_empty() || message.len() > 4096 || message.contains('\0') {
                    return Err("Enter a commit message up to 4 KiB.".into());
                }
                git(&path, &["commit","-m",&message])?;
            }
            Action::Merge if ready && main_status.is_empty() => {
                git(&main, &["merge","--ff-only",tip.trim()])?;
            }
            Action::Publish if ready => {
                // Never publish intermediate commits with unreviewed content.
                if git(&path, &["rev-list","--parents","-1",tip.trim()])?.trim() != format!("{} {}",tip.trim(),base.trim()) {
                    return Err("Review multiple commits locally before publishing.".into());
                }
                let spec = format!("{}:refs/heads/{}", tip.trim(), space.name);
                git(&path, &["push","origin",&spec]).map_err(|_| "Could not publish the reviewed branch to origin.")?;
            }
            _ => return Err(BLOCKED.into()),
        }
        Ok(json!({}))
    }
}
