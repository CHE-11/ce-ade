//! Host-only Git operations. A client can act only on a managed checkout and
//! must return the reviewed branch, index and checkout revision unchanged.
use super::*;
use crate::git::command::git;
use crate::remote_computers::files::safe_name;
use sha2::{Digest, Sha256};

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Grant {
    pub commit: bool,
    pub merge: bool,
    pub publish: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub sync: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub discard: bool,
}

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

const BLOCKED: &str = "This Git operation needs separate host authorization.";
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
    pub(super) fn review(&self, id: Uuid, operation: Option<(String, Action)>, access: access::Access<'_>) -> Result<Value, String> {
        let grant = &self.git;
        if !self.edit || !(grant.commit || grant.merge || grant.publish || grant.sync || grant.discard) { return Err(BLOCKED.into()); }
        let path = self.folder(id, false)?;
        let space = self.spaces.lock().map_err(|_| DENIED)?.iter()
            .find(|s| s.identity.id == id && s.managed).cloned().ok_or(BLOCKED)?;
        let main = PathBuf::from(self.root(space.main)?);
        let current = snapshot(&path)?;
        if current.branch != space.name || !space.name.starts_with("agent-") { return Err(STALE_REVIEW.into()); }
        let primary = snapshot(&main)?;
        let (branch, tip, status) = (&current.branch, &current.head, &current.changes);
        let (target, base, main_status) = (&primary.branch, &primary.head, &primary.changes);
        let staged = if current.staged { patch(&path, &["--cached", tip])? } else { String::new() };
        let committed = if base == tip { String::new() } else { patch(&path, &[base, tip])? };
        let ready = status.is_empty() && tip != base && !committed.is_empty()
            && git(&path, &["merge-base","--is-ancestor",base.trim(),tip.trim()]).is_ok();
        let sync = grant.sync && access.allows("sync");
        let tracking = format!("refs/remotes/origin/{}", space.name);
        let remote = if sync { git(&path, &["rev-parse","--verify",&tracking]).ok().map(|s| s.trim().to_owned()) } else { None };
        let pull = status.is_empty() && remote.as_ref().is_some_and(|head| head != tip
            && git(&path, &["merge-base","--is-ancestor",tip.trim(),head.trim()]).is_ok());
        let incoming = if pull { patch(&path, &[tip.trim(), remote.as_ref().unwrap().trim()])? } else { String::new() };
        let discard = grant.discard && access.allows("discard") && status.is_empty()
            && git(&path, &["status","--porcelain=v1","--ignored","-uall"])?.is_empty();
        let review = json!([id,branch,target,base,tip,status,main_status,staged,committed,remote,incoming,discard]);
        let revision = format!("{:x}", Sha256::digest(review.to_string().as_bytes()));
        let Some((expected, action)) = operation else {
            return Ok(json!({"revision":revision,"target":target.trim(),"branch":branch.trim(),
                "sync":sync,"incoming":incoming,"discard":discard,
                "deleted":current.deleted,"stagedDeletions":current.staged_deletions,
                "staged":staged,"committed":committed,"merge":ready && main_status.is_empty() && grant.merge && access.allows("merge"),
                "publish":ready && grant.publish && access.allows("publish"),"commit":grant.commit && access.allows("commit")}));
        };
        if expected != revision { return Err(STALE_REVIEW.into()); }
        match action {
            Action::Fetch if sync => {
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
            Action::Stage { path: file, revision } if grant.commit => {
                if files::open(&path, &file)?["revision"] != revision { return Err(STALE_REVIEW.into()); }
                git(&path, &["--literal-pathspecs","add","--",&file])?;
            }
            Action::StageDeletion { path: file } if grant.commit && current.deleted.contains(&file) => {
                if !matches!(path.join(&file).symlink_metadata(), Err(error) if error.kind() == std::io::ErrorKind::NotFound) {
                    return Err(STALE_REVIEW.into());
                }
                // Only remove the reviewed index entry. Never stage or delete a
                // new file that appears after the missing-file check.
                git(&path, &["--literal-pathspecs", "rm", "--cached", "--", &file])?;
            }
            Action::Unstage { path: file } if grant.commit && safe_name(&file) => {
                git(&path, &["--literal-pathspecs","restore","--staged","--",&file])?;
            }
            Action::Commit { message } if grant.commit && !staged.is_empty() => {
                if message.trim().is_empty() || message.len() > 4096 || message.contains('\0') {
                    return Err("Enter a commit message up to 4 KiB.".into());
                }
                git(&path, &["commit","-m",&message])?;
            }
            Action::Merge if grant.merge && ready && main_status.is_empty() => {
                git(&main, &["merge","--ff-only",tip.trim()])?;
            }
            Action::Publish if grant.publish && ready => {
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
