use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use super::branch::{branch_name, friendly_git_error, ref_exists};
use super::changes::verified_commit;
use super::command::git;
use super::diff::ensure_repo;
use super::status::{current_branch, fetch_origin, is_dirty};
use super::undo::{HeadReset, UndoRecord, head_hash, push_stash, record_undo, snapshot_worktree};

/// The checked-out commit, for the commit box's amend and undo controls.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LastCommit {
    pub hash: String,
    pub message: String,
    /// A remote-tracking branch already has it, so changing it needs a force push.
    pub pushed: bool,
    /// It has exactly one parent, so undoing it leaves its changes uncommitted.
    pub can_uncommit: bool,
}

pub fn last_commit(repo: &Path) -> Result<Option<LastCommit>, String> {
    ensure_repo(repo)?;
    let Ok(hash) = head_hash(repo) else {
        return Ok(None);
    };
    let message = git(repo, &["log", "-1", "--format=%B", &hash])?
        .trim_end()
        .to_string();
    let parents = parent_count(repo, &hash)?;
    Ok(Some(LastCommit {
        pushed: is_pushed(repo, &hash)?,
        can_uncommit: parents == 1,
        hash,
        message,
    }))
}

/// Most commits listed in a go-back preview. `dropped_total` still counts all of them.
const PREVIEW_LIMIT: usize = 200;

/// A commit that leaves the branch when it goes back.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedCommit {
    pub hash: String,
    pub subject: String,
    /// The branch's upstream has it, so Pull brings it back unless the upstream moves too.
    pub on_remote: bool,
}

/// What going back to a commit would do, shown before anything changes.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoBackPreview {
    pub target: String,
    /// `None` when HEAD is detached.
    pub branch: Option<String>,
    pub is_head: bool,
    /// The target is already part of this branch's history.
    pub on_branch: bool,
    /// Newest first.
    pub dropped: Vec<DroppedCommit>,
    pub dropped_total: usize,
    pub upstream: Option<String>,
    /// How many dropped commits are on the upstream.
    pub on_remote: usize,
}

pub fn go_back_preview(repo: &Path, hash: &str) -> Result<GoBackPreview, String> {
    ensure_repo(repo)?;
    let target = verified_commit(repo, hash)?;
    let head = head_hash(repo)?;
    let current = current_branch(repo)?;
    let upstream = if current.detached {
        None
    } else {
        upstream_name(repo).ok()
    };
    let range = format!("{target}..HEAD");
    let dropped_total = git(repo, &["rev-list", "--count", &range])?
        .trim()
        .parse::<usize>()
        .unwrap_or(0);
    let local_only: HashSet<String> = match upstream {
        Some(_) => git(repo, &["rev-list", "@{upstream}..HEAD"])?
            .lines()
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .collect(),
        None => HashSet::new(),
    };
    let limit = PREVIEW_LIMIT.to_string();
    let log = git(repo, &["log", "--format=%H%x1f%s", "-n", &limit, &range])?;
    let dropped: Vec<DroppedCommit> = log
        .lines()
        .filter_map(|line| {
            let (hash, subject) = line.split_once('\x1f')?;
            let hash = hash.trim().to_string();
            Some(DroppedCommit {
                on_remote: upstream.is_some() && !local_only.contains(&hash),
                subject: subject.trim().to_string(),
                hash,
            })
        })
        .collect();
    let on_remote = if upstream.is_some() {
        dropped_total.saturating_sub(
            git(repo, &["rev-list", "--count", &range, "^@{upstream}"])?
                .trim()
                .parse::<usize>()
                .unwrap_or(0),
        )
    } else {
        0
    };
    Ok(GoBackPreview {
        on_branch: git(repo, &["merge-base", "--is-ancestor", &target, "HEAD"]).is_ok(),
        is_head: head == target,
        branch: (!current.detached).then_some(current.name),
        target,
        dropped,
        dropped_total,
        upstream,
        on_remote,
    })
}

/// Point the current branch at `hash` and make the files match it.
///
/// Uncommitted work goes into a visible stash (`dirty = "stash"`) or a hidden
/// undo snapshot (`dirty = "discard"`). With uncommitted work and no choice, nothing changes.
/// With `update_remote`, the upstream branch is moved to `hash` too, so Pull does not
/// bring the dropped commits back. That push refuses if someone else pushed in the meantime.
pub fn go_to_commit(
    repo: &Path,
    hash: &str,
    dirty: Option<&str>,
    update_remote: bool,
) -> Result<String, String> {
    ensure_repo(repo)?;
    ensure_no_rebase(repo)?;
    let hash = verified_commit(repo, hash)?;
    let short = short(&hash);
    let branch = branch_label(repo)?;
    let mut label = if head_hash(repo)? == hash {
        format!("Discarded uncommitted changes on {branch}")
    } else {
        format!("Moved {branch} back to {short}")
    };
    let remote = if update_remote {
        remote_target(repo, &hash)?
    } else {
        None
    };
    move_branch(
        repo,
        &hash,
        dirty,
        UndoRecord::new("go-to-commit", label.clone()),
        &format!("Before going back to {short}"),
    )?;
    if let Some(remote) = remote {
        let lease = format!("--force-with-lease={}:{}", remote.merge, remote.expected);
        let refspec = format!("HEAD:{}", remote.merge);
        match git(repo, &["push", &lease, &remote.name, &refspec]) {
            Ok(_) => label = format!("{label} and updated {}", remote.upstream),
            Err(error) => {
                label = format!(
                    "{label}, but {} was not updated: {}",
                    remote.upstream,
                    push_error(&error)
                );
            }
        }
    }
    Ok(label)
}

struct RemoteTarget {
    upstream: String,
    name: String,
    merge: String,
    expected: String,
}

/// The upstream to force-push when it has commits past `target`. `None` when it does not.
fn remote_target(repo: &Path, target: &str) -> Result<Option<RemoteTarget>, String> {
    let current = current_branch(repo)?;
    if current.detached {
        return Ok(None);
    }
    let upstream = upstream_name(repo)?;
    let expected = git(repo, &["rev-parse", "--verify", "--quiet", "@{upstream}"])
        .map(|hash| hash.trim().to_string())
        .map_err(|_| format!("{upstream} was not found. Pull once, then try again."))?;
    if git(repo, &["merge-base", "--is-ancestor", &expected, target]).is_ok() {
        return Ok(None);
    }
    let config = |key: &str| {
        git(
            repo,
            &["config", "--get", &format!("branch.{}.{key}", current.name)],
        )
        .map(|value| value.trim().to_string())
        .ok()
        .filter(|value| !value.is_empty())
    };
    let (Some(name), Some(merge)) = (config("remote"), config("merge")) else {
        return Err(format!(
            "{upstream} isn't set up for pushing from this branch."
        ));
    };
    Ok(Some(RemoteTarget {
        upstream,
        name,
        merge,
        expected,
    }))
}

fn push_error(error: &str) -> String {
    let lower = error.to_ascii_lowercase();
    if lower.contains("stale info") || lower.contains("rejected") {
        "someone pushed new commits there. Pull, then go back again.".into()
    } else if lower.contains("protected") {
        "that branch is protected on GitHub.".into()
    } else {
        error.trim().to_string()
    }
}

/// Fetch, then make the current branch and its files match its upstream exactly.
pub fn match_remote(repo: &Path, dirty: Option<&str>) -> Result<String, String> {
    ensure_repo(repo)?;
    ensure_no_rebase(repo)?;
    let upstream = upstream_name(repo)?;
    fetch_origin(repo)?;
    let target = git(repo, &["rev-parse", "--verify", "--quiet", "@{upstream}"])
        .map(|hash| hash.trim().to_string())
        .map_err(|_| format!("{upstream} was not found. Pull once, then try again."))?;
    if head_hash(repo)? == target && !is_dirty(repo)? {
        return Err(format!("This branch already matches {upstream}."));
    }
    let branch = branch_label(repo)?;
    let label = format!("Made {branch} match {upstream}");
    move_branch(
        repo,
        &target,
        dirty,
        UndoRecord::new("match-remote", label.clone()),
        &format!("Before matching {upstream}"),
    )?;
    Ok(label)
}

/// Remove the last commit and keep its changes as uncommitted files.
pub fn uncommit_last(repo: &Path) -> Result<String, String> {
    ensure_repo(repo)?;
    ensure_idle(repo)?;
    let hash = head_hash(repo)?;
    match parent_count(repo, &hash)? {
        0 => {
            return Err(
                "This is the first commit, so there is nothing before it to go back to.".into(),
            );
        }
        1 => {}
        _ => return Err(
            "The last commit is a merge. Use Go back to this commit on an older commit instead."
                .into(),
        ),
    }
    ensure_not_pushed(repo, &hash)?;
    let subject = subject(repo, &hash)?;
    let record = UndoRecord::new("uncommit", format!("Undid commit “{subject}”"))
        .with_head(repo, HeadReset::Mixed)?;
    git(repo, &["reset", "-q", "--mixed", "HEAD~1"])?;
    record_undo(repo, &record)?;
    Ok(record.label)
}

/// Fold every uncommitted change into the last commit and give it `message`.
pub fn amend_commit(repo: &Path, message: &str) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Commit message is empty".into());
    }
    ensure_repo(repo)?;
    ensure_idle(repo)?;
    let hash = head_hash(repo)?;
    ensure_not_pushed(repo, &hash)?;
    let record =
        UndoRecord::new("amend", "Updated the last commit").with_head(repo, HeadReset::Mixed)?;
    git(repo, &["add", "-A", "--", super::EXCLUDE_ATOMIC_WRITES])?;
    let result = match message.split_once("\n\n") {
        Some((subject, body)) if !body.trim().is_empty() => git(
            repo,
            &["commit", "--amend", "-m", subject.trim(), "-m", body.trim()],
        ),
        _ => git(repo, &["commit", "--amend", "-m", message]),
    };
    if let Err(error) = result {
        let _ = git(repo, &["reset", "-q"]);
        return Err(error);
    }
    record_undo(repo, &record)?;
    Ok(record.label)
}

/// Create `name` at `hash` and switch to it. Uncommitted changes come along when they fit.
pub fn branch_from_commit(repo: &Path, name: &str, hash: &str) -> Result<String, String> {
    ensure_repo(repo)?;
    ensure_idle(repo)?;
    let hash = verified_commit(repo, hash)?;
    let name = branch_name(repo, name)?;
    if ref_exists(repo, &format!("refs/heads/{name}")) {
        return Err("A branch with that name already exists.".into());
    }
    git(repo, &["switch", "-c", &name, "--no-track", &hash]).map_err(friendly_git_error)?;
    Ok(format!("Started {name} at {}", short(&hash)))
}

/// Copy the changes from `hash` onto the current branch as a new commit.
///
/// A conflict rolls the copy back, so the branch and files are left as they were.
pub fn cherry_pick(repo: &Path, hash: &str) -> Result<String, String> {
    ensure_repo(repo)?;
    ensure_idle(repo)?;
    let hash = verified_commit(repo, hash)?;
    head_hash(repo)?;
    if git(repo, &["merge-base", "--is-ancestor", &hash, "HEAD"]).is_ok() {
        return Err("That commit is already on this branch.".into());
    }
    let branch = branch_label(repo)?;
    let subject = subject(repo, &hash)?;
    let record = UndoRecord::new("cherry-pick", format!("Copied “{subject}” onto {branch}"))
        .with_head(repo, HeadReset::Keep)?;
    let mut args = vec!["cherry-pick"];
    if parent_count(repo, &hash)? > 1 {
        args.extend(["-m", "1"]);
    }
    args.push(&hash);
    if let Err(error) = git(repo, &args) {
        let _ = git(repo, &["cherry-pick", "--abort"]);
        return Err(cherry_pick_error(&error));
    }
    record_undo(repo, &record)?;
    Ok(record.label)
}

fn move_branch(
    repo: &Path,
    target: &str,
    dirty: Option<&str>,
    record: UndoRecord,
    stash_message: &str,
) -> Result<(), String> {
    let mut record = record.with_head(repo, HeadReset::Keep)?;
    // Conflicted files cannot be stashed. Moving the branch is the way out of that merge.
    let unmerged = has_unmerged(repo)?;
    if is_dirty(repo)? {
        match dirty {
            Some("stash") if unmerged => {
                return Err(
                    "Files with merge conflicts cannot be stashed. Finish or abort the merge, or throw the changes away."
                        .into(),
                );
            }
            Some("stash") => record.own_stash = push_stash(repo, stash_message)?,
            Some("discard") if unmerged => {}
            Some("discard") => record.worktree_snapshot = snapshot_worktree(repo)?,
            _ => {
                return Err(
                    "You have uncommitted changes. Choose to keep them in a stash or throw them away."
                        .into(),
                );
            }
        }
    }
    if let Err(error) = git(repo, &["reset", "-q", "--hard", target]) {
        put_back(repo, &record);
        return Err(error);
    }
    record_undo(repo, &record)
}

/// Return set-aside work after a failed move, so a failure loses nothing.
fn put_back(repo: &Path, record: &UndoRecord) {
    if record.own_stash.is_some() {
        let _ = git(repo, &["stash", "pop"]);
    }
    if let Some(snapshot) = record.worktree_snapshot.as_deref() {
        let _ = git(repo, &["stash", "apply", snapshot]);
    }
}

fn ensure_idle(repo: &Path) -> Result<(), String> {
    let busy = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]
        .iter()
        .any(|name| git(repo, &["rev-parse", "-q", "--verify", name]).is_ok())
        || git_path_exists(repo, "rebase-merge")
        || git_path_exists(repo, "rebase-apply");
    if busy {
        Err("Finish or abort the merge, rebase, cherry-pick, or revert first.".into())
    } else {
        Ok(())
    }
}

fn ensure_no_rebase(repo: &Path) -> Result<(), String> {
    if git_path_exists(repo, "rebase-merge") || git_path_exists(repo, "rebase-apply") {
        Err("Abort the rebase before moving the branch.".into())
    } else {
        Ok(())
    }
}

fn has_unmerged(repo: &Path) -> Result<bool, String> {
    let output = git(repo, &["diff", "--name-only", "--diff-filter=U"])?;
    Ok(output.lines().any(|line| !line.trim().is_empty()))
}

fn git_path_exists(repo: &Path, name: &str) -> bool {
    let Ok(relative) = git(repo, &["rev-parse", "--git-path", name]) else {
        return false;
    };
    let relative = relative.trim();
    !relative.is_empty() && repo.join(relative).exists()
}

fn ensure_not_pushed(repo: &Path, hash: &str) -> Result<(), String> {
    if is_pushed(repo, hash)? {
        Err("This commit is already on GitHub. Changing it would need a force push.".into())
    } else {
        Ok(())
    }
}

fn is_pushed(repo: &Path, hash: &str) -> Result<bool, String> {
    let output = git(repo, &["branch", "-r", "--contains", hash])?;
    Ok(output.lines().any(|line| !line.trim().is_empty()))
}

fn upstream_name(repo: &Path) -> Result<String, String> {
    let name = git(
        repo,
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    )
    .map(|name| name.trim().to_string())
    .unwrap_or_default();
    if name.is_empty() || name == "@{upstream}" {
        Err("This branch isn't on GitHub yet.".into())
    } else {
        Ok(name)
    }
}

fn parent_count(repo: &Path, hash: &str) -> Result<usize, String> {
    let line = git(repo, &["rev-list", "--parents", "-n", "1", hash])?;
    Ok(line.split_whitespace().count().saturating_sub(1))
}

fn subject(repo: &Path, hash: &str) -> Result<String, String> {
    let subject = git(repo, &["log", "-1", "--format=%s", hash])?
        .trim()
        .to_string();
    Ok(if subject.is_empty() {
        short(hash)
    } else {
        subject
    })
}

fn branch_label(repo: &Path) -> Result<String, String> {
    let current = current_branch(repo)?;
    Ok(if current.detached {
        "HEAD".into()
    } else {
        current.name
    })
}

fn short(hash: &str) -> String {
    hash.chars().take(7).collect()
}

fn cherry_pick_error(error: &str) -> String {
    let lower = error.to_ascii_lowercase();
    if lower.contains("would be overwritten") || lower.contains("your local changes") {
        "Your uncommitted changes touch the same files. Commit or stash them, then copy the commit."
            .into()
    } else if lower.contains("conflict") || lower.contains("could not apply") {
        "That commit changes the same lines as this branch, so it was not copied. Nothing changed."
            .into()
    } else if lower.contains("empty") {
        "This branch already has those changes.".into()
    } else {
        error.to_string()
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::super::command::git;
    use super::super::undo::{last_undo, undo_last_action};
    use super::{
        amend_commit, branch_from_commit, cherry_pick, go_back_preview, go_to_commit, last_commit,
        match_remote, uncommit_last,
    };

    fn scratch(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ce-ade-{name}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let result = git(dir, args);
        assert!(
            result.is_ok(),
            "git {args:?} in {} failed: {result:?}",
            dir.display()
        );
    }

    fn configure(repo: &Path) {
        run_git(repo, &["config", "user.email", "ce-ade@example.com"]);
        run_git(repo, &["config", "user.name", "ce-ade"]);
        run_git(repo, &["config", "commit.gpgsign", "false"]);
        run_git(repo, &["config", "core.autocrlf", "false"]);
    }

    fn init_repo(path: &Path) {
        fs::create_dir_all(path).unwrap();
        run_git(path, &["init", "-b", "main"]);
        configure(path);
    }

    fn commit_file(repo: &Path, name: &str, contents: &str, message: &str) -> String {
        fs::write(repo.join(name), contents).unwrap();
        run_git(repo, &["add", name]);
        run_git(repo, &["commit", "-m", message]);
        head_of(repo)
    }

    fn head_of(path: &Path) -> String {
        git(path, &["rev-parse", "HEAD"])
            .unwrap()
            .trim()
            .to_string()
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap().replace("\r\n", "\n")
    }

    fn stash_count(repo: &Path) -> usize {
        git(repo, &["stash", "list"])
            .unwrap()
            .lines()
            .filter(|line| !line.trim().is_empty())
            .count()
    }

    fn porcelain(repo: &Path) -> String {
        git(repo, &["status", "--porcelain"]).unwrap()
    }

    #[test]
    fn go_to_commit_with_stash_keeps_work_and_undo_brings_it_back() {
        let root = scratch("history-stash");
        init_repo(&root);
        let first = commit_file(&root, "a.txt", "one\n", "first");
        let second = commit_file(&root, "a.txt", "two\n", "second");
        fs::write(root.join("a.txt"), "dirty\n").unwrap();
        fs::write(root.join("new.txt"), "untracked\n").unwrap();

        let refused = go_to_commit(&root, &first, None, false).unwrap_err();
        assert!(refused.contains("uncommitted"), "{refused}");
        assert_eq!(head_of(&root), second);

        go_to_commit(&root, &first, Some("stash"), false).unwrap();
        assert_eq!(head_of(&root), first);
        assert_eq!(read(&root.join("a.txt")), "one\n");
        assert!(!root.join("new.txt").exists());
        assert_eq!(stash_count(&root), 1);
        let stashes = git(&root, &["stash", "list"]).unwrap();
        assert!(stashes.contains("Before going back to"), "{stashes}");
        assert!(last_undo(&root).unwrap().is_some());

        undo_last_action(&root).unwrap();
        assert_eq!(head_of(&root), second);
        assert_eq!(read(&root.join("a.txt")), "dirty\n");
        assert_eq!(read(&root.join("new.txt")), "untracked\n");
        assert_eq!(stash_count(&root), 0);
        assert!(last_undo(&root).unwrap().is_none());
        assert!(undo_last_action(&root).is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn go_to_commit_with_discard_hides_work_until_undo() {
        let root = scratch("history-discard");
        init_repo(&root);
        let first = commit_file(&root, "a.txt", "one\n", "first");
        let second = commit_file(&root, "a.txt", "two\n", "second");
        fs::write(root.join("a.txt"), "dirty\n").unwrap();
        fs::write(root.join("new.txt"), "untracked\n").unwrap();

        go_to_commit(&root, &first, Some("discard"), false).unwrap();
        assert_eq!(head_of(&root), first);
        assert_eq!(read(&root.join("a.txt")), "one\n");
        assert!(!root.join("new.txt").exists());
        assert_eq!(stash_count(&root), 0);
        assert_eq!(porcelain(&root).trim(), "");

        run_git(&root, &["gc", "--prune=now", "--quiet"]);

        undo_last_action(&root).unwrap();
        assert_eq!(head_of(&root), second);
        assert_eq!(read(&root.join("a.txt")), "dirty\n");
        assert_eq!(read(&root.join("new.txt")), "untracked\n");

        go_to_commit(&root, &second, Some("discard"), false).unwrap();
        assert_eq!(read(&root.join("a.txt")), "two\n");
        let summary = last_undo(&root).unwrap().unwrap();
        assert!(summary.label.starts_with("Discarded"), "{}", summary.label);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn undo_refuses_on_another_branch() {
        let root = scratch("history-undo-branch");
        init_repo(&root);
        let first = commit_file(&root, "a.txt", "one\n", "first");
        commit_file(&root, "a.txt", "two\n", "second");
        go_to_commit(&root, &first, None, false).unwrap();
        run_git(&root, &["switch", "-c", "other"]);

        let error = undo_last_action(&root).unwrap_err();
        assert!(error.contains("main"), "{error}");
        assert!(last_undo(&root).unwrap().is_some());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn uncommit_keeps_changes_and_undo_restores_the_commit() {
        let root = scratch("history-uncommit");
        init_repo(&root);
        let first = commit_file(&root, "a.txt", "one\n", "first");
        assert!(uncommit_last(&root).unwrap_err().contains("first commit"));
        let second = commit_file(&root, "a.txt", "two\n", "second");

        let info = last_commit(&root).unwrap().unwrap();
        assert_eq!(info.hash, second);
        assert_eq!(info.message, "second");
        assert!(!info.pushed);
        assert!(info.can_uncommit);

        uncommit_last(&root).unwrap();
        assert_eq!(head_of(&root), first);
        assert_eq!(read(&root.join("a.txt")), "two\n");
        assert!(porcelain(&root).contains("a.txt"));

        undo_last_action(&root).unwrap();
        assert_eq!(head_of(&root), second);
        assert_eq!(porcelain(&root).trim(), "");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn amend_updates_the_last_commit_and_can_be_undone() {
        let root = scratch("history-amend");
        init_repo(&root);
        commit_file(&root, "a.txt", "one\n", "first");
        let second = commit_file(&root, "a.txt", "two\n", "second");

        amend_commit(&root, "second, renamed").unwrap();
        let renamed = last_commit(&root).unwrap().unwrap();
        assert_eq!(renamed.message, "second, renamed");
        assert_ne!(renamed.hash, second);

        fs::write(root.join("forgot.txt"), "forgot\n").unwrap();
        amend_commit(&root, "second\n\nwith the forgotten file").unwrap();
        assert_eq!(porcelain(&root).trim(), "");
        let body = git(&root, &["log", "-1", "--format=%b"]).unwrap();
        assert!(body.contains("forgotten"), "{body}");

        undo_last_action(&root).unwrap();
        assert_eq!(head_of(&root), renamed.hash);
        assert!(porcelain(&root).contains("forgot.txt"));

        assert!(amend_commit(&root, "  ").is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn pushed_commits_cannot_be_amended_or_uncommitted() {
        let tmp = scratch("history-pushed");
        let bare = tmp.join("origin.git");
        let repo = tmp.join("repo");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&repo);
        commit_file(&repo, "a.txt", "one\n", "first");
        let second = commit_file(&repo, "a.txt", "two\n", "second");
        run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&repo, &["push", "-u", "origin", "HEAD"]);

        assert!(last_commit(&repo).unwrap().unwrap().pushed);
        assert!(uncommit_last(&repo).unwrap_err().contains("force push"));
        assert!(
            amend_commit(&repo, "new")
                .unwrap_err()
                .contains("force push")
        );
        assert_eq!(head_of(&repo), second);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn match_remote_drops_local_commits_and_changes() {
        let tmp = scratch("history-match");
        let bare = tmp.join("origin.git");
        let repo = tmp.join("repo");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&repo);
        let pushed = commit_file(&repo, "a.txt", "one\n", "first");

        assert!(
            match_remote(&repo, None)
                .unwrap_err()
                .contains("isn't on GitHub")
        );

        run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&repo, &["push", "-u", "origin", "HEAD"]);
        assert!(
            match_remote(&repo, None)
                .unwrap_err()
                .contains("already matches")
        );

        let local = commit_file(&repo, "a.txt", "local\n", "local");
        fs::write(repo.join("a.txt"), "dirty\n").unwrap();

        match_remote(&repo, Some("discard")).unwrap();
        assert_eq!(head_of(&repo), pushed);
        assert_eq!(read(&repo.join("a.txt")), "one\n");

        undo_last_action(&repo).unwrap();
        assert_eq!(head_of(&repo), local);
        assert_eq!(read(&repo.join("a.txt")), "dirty\n");

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn go_back_preview_lists_dropped_commits_and_marks_pushed_ones() {
        let tmp = scratch("history-preview");
        let bare = tmp.join("origin.git");
        let repo = tmp.join("repo");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&repo);
        let first = commit_file(&repo, "a.txt", "one\n", "first");
        let pushed = commit_file(&repo, "a.txt", "two\n", "pushed");
        run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&repo, &["push", "-u", "origin", "HEAD"]);
        let local = commit_file(&repo, "a.txt", "three\n", "local");

        let preview = go_back_preview(&repo, &first).unwrap();
        assert_eq!(preview.branch.as_deref(), Some("main"));
        assert!(preview.on_branch);
        assert!(!preview.is_head);
        assert_eq!(preview.dropped_total, 2);
        assert_eq!(preview.on_remote, 1);
        assert_eq!(preview.upstream.as_deref(), Some("origin/main"));
        assert_eq!(preview.dropped[0].hash, local);
        assert!(!preview.dropped[0].on_remote);
        assert_eq!(preview.dropped[1].hash, pushed);
        assert!(preview.dropped[1].on_remote);

        let at_head = go_back_preview(&repo, &local).unwrap();
        assert!(at_head.is_head);
        assert_eq!(at_head.dropped_total, 0);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn go_to_commit_can_move_the_remote_branch_too() {
        let tmp = scratch("history-go-back-remote");
        let bare = tmp.join("origin.git");
        let repo = tmp.join("repo");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&repo);
        let first = commit_file(&repo, "a.txt", "one\n", "first");
        let second = commit_file(&repo, "a.txt", "two\n", "second");
        run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&repo, &["push", "-u", "origin", "HEAD"]);

        let label = go_to_commit(&repo, &first, None, true).unwrap();
        assert!(label.contains("updated origin/main"), "{label}");
        assert_eq!(head_of(&repo), first);
        assert_eq!(head_of(&bare), first);
        assert_eq!(go_back_preview(&repo, &first).unwrap().on_remote, 0);

        undo_last_action(&repo).unwrap();
        assert_eq!(head_of(&repo), second);
        assert_eq!(head_of(&bare), first);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn go_to_commit_does_not_overwrite_someone_elses_push() {
        let tmp = scratch("history-go-back-lease");
        let bare = tmp.join("origin.git");
        let repo = tmp.join("repo");
        let other = tmp.join("other");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&repo);
        let first = commit_file(&repo, "a.txt", "one\n", "first");
        commit_file(&repo, "a.txt", "two\n", "second");
        run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&repo, &["push", "-u", "origin", "HEAD"]);
        run_git(&tmp, &["clone", "-q", bare.to_str().unwrap(), "other"]);
        configure(&other);
        let theirs = commit_file(&other, "b.txt", "theirs\n", "theirs");
        run_git(&other, &["push"]);

        let label = go_to_commit(&repo, &first, None, true).unwrap();
        assert!(label.contains("was not updated"), "{label}");
        assert_eq!(head_of(&repo), first);
        assert_eq!(head_of(&bare), theirs);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn branch_from_commit_starts_a_branch_there() {
        let root = scratch("history-branch");
        init_repo(&root);
        let first = commit_file(&root, "a.txt", "one\n", "first");
        commit_file(&root, "a.txt", "two\n", "second");

        branch_from_commit(&root, "try-it", &first).unwrap();
        let name = git(&root, &["symbolic-ref", "--short", "HEAD"]).unwrap();
        assert_eq!(name.trim(), "try-it");
        assert_eq!(head_of(&root), first);
        assert!(
            branch_from_commit(&root, "try-it", &first)
                .unwrap_err()
                .contains("already exists")
        );
        assert!(branch_from_commit(&root, "bad name", &first).is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn cherry_pick_copies_a_commit_and_rolls_back_a_conflict() {
        let root = scratch("history-pick");
        init_repo(&root);
        commit_file(&root, "a.txt", "base\n", "base");
        run_git(&root, &["switch", "-c", "side"]);
        let clean = commit_file(&root, "b.txt", "side\n", "add b");
        let clash = commit_file(&root, "a.txt", "side\n", "change a");
        run_git(&root, &["switch", "main"]);
        let main_head = commit_file(&root, "a.txt", "main\n", "main change");

        cherry_pick(&root, &clean).unwrap();
        assert_eq!(read(&root.join("b.txt")), "side\n");
        let picked = head_of(&root);
        assert_ne!(picked, main_head);
        assert!(
            cherry_pick(&root, &picked)
                .unwrap_err()
                .contains("already on this branch")
        );

        let error = cherry_pick(&root, &clash).unwrap_err();
        assert!(error.contains("Nothing changed"), "{error}");
        assert_eq!(head_of(&root), picked);
        assert_eq!(read(&root.join("a.txt")), "main\n");
        assert_eq!(porcelain(&root).trim(), "");
        assert!(git(&root, &["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]).is_err());

        undo_last_action(&root).unwrap();
        assert_eq!(head_of(&root), main_head);
        assert!(!root.join("b.txt").exists());

        let _ = fs::remove_dir_all(root);
    }
}
