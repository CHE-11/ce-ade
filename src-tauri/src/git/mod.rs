// Match both legacy target-based and short atomic-write names, including stale files.
const EXCLUDE_ATOMIC_WRITES: &str = ":(exclude,glob)**/.*.ce-ade-[0-9]*-[0-9]*.tmp";

mod branch;
mod changes;
pub(crate) mod command;
pub(crate) mod sync_token;
mod commit;
mod diff;
pub(crate) mod review;
mod discover;
mod github;
mod file_history;
mod graph;
mod history;
mod pull_request;
mod search;
mod settings;
mod stash;
mod status;
mod sync;
mod undo;
pub(crate) mod worktrees;

pub use branch::{
    BranchDeletion, RepoBranch, checkout_branch, create_branch, delete_branch, list_branches,
};
pub use changes::{discard_change, discard_changes, ignore_change, restore_commit};
pub use command::git_available;

pub const DEFAULT_PROJECT_GITIGNORE: &str = "\
# OS
.DS_Store
Thumbs.db
Desktop.ini

# Environment & secrets
.env
.env.*
!.env.example

# Dependencies & build output
node_modules/
dist/
build/
out/
target/
.next/

# Logs
*.log
npm-debug.log*
pnpm-debug.log*
yarn-debug.log*
yarn-error.log*

# Editors & local state
.idea/
.vscode/*
!.vscode/extensions.json
!.vscode/settings.json
*.swp
*.swo
";

pub fn init_repo(path: &std::path::Path) -> Result<(), String> {
    if !path.is_dir() {
        return Err(format!("Folder does not exist: {}", path.display()));
    }
    if discover::is_repository(path) {
        return Err("That folder is already a git repository.".to_string());
    }
    command::git(path, &["init", "-b", "main"])?;
    Ok(())
}

pub fn create_project(parent: &std::path::Path, name: &str) -> Result<std::path::PathBuf, String> {
    if parent.as_os_str().is_empty() {
        return Err("Choose a parent folder.".to_string());
    }
    if !parent.is_dir() {
        return Err(format!("Folder does not exist: {}", parent.display()));
    }

    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a project name.".to_string());
    }
    if name.len() > 100 {
        return Err("Project name must be 100 characters or fewer.".to_string());
    }
    if name == "."
        || name == ".."
        || name.ends_with('.')
        || name.chars().any(|ch| ch.is_control())
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
    {
        return Err("Project name contains invalid characters.".to_string());
    }

    let destination = parent.join(name);
    if destination.exists() {
        return Err(format!(
            "A folder named {name} already exists in that location."
        ));
    }

    std::fs::create_dir(&destination)
        .map_err(|error| format!("Could not create project folder: {error}"))?;

    if let Err(error) = command::git(&destination, &["init", "-b", "main"]) {
        let _ = std::fs::remove_dir_all(&destination);
        return Err(error);
    }

    let gitignore_path = destination.join(".gitignore");
    if let Err(error) = std::fs::write(&gitignore_path, DEFAULT_PROJECT_GITIGNORE) {
        let _ = std::fs::remove_dir_all(&destination);
        return Err(format!("Could not create .gitignore: {error}"));
    }

    Ok(destination)
}

pub fn clone_repo(url: &str, destination: &std::path::Path) -> Result<(), String> {
    let url = url.trim();
    if url.is_empty() || url.chars().any(|ch| ch.is_control()) {
        return Err("Enter a repository URL.".to_string());
    }
    if url.starts_with('-') {
        return Err("Repository URL cannot start with '-'.".to_string());
    }

    let parent = destination
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| "Choose a parent folder.".to_string())?;
    if !parent.is_dir() {
        return Err(format!("Folder does not exist: {}", parent.display()));
    }

    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| "Enter a folder name.".to_string())?;
    if name == "." || name == ".." || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
    {
        return Err("Folder name contains invalid characters.".to_string());
    }

    let destination = parent.join(name);
    if destination.exists() {
        return Err(format!(
            "A folder named {name} already exists in that location."
        ));
    }

    command::git(parent, &["clone", "--", url, name])?;
    if !discover::is_repository(&destination) {
        return Err("Clone finished but the folder is not a git repository.".to_string());
    }
    Ok(())
}
pub use commit::commit_repo;
pub use diff::{
    CommitDiff, FileChange, FilePatch, RepoDiff, collect_ai_context, commit_diff, file_diff,
    repo_diff,
};
pub use discover::{TreeNode, discover};
pub use github::{GithubGists, GithubRepos};
pub(crate) use github::{
    clone_url_for_account, fetch_github_gists, fetch_github_repos, forget_cached_auth,
    prepare_github_repos, publish_gist,
};
pub use file_history::{FileCommit, file_commit_patch, file_history};
pub use graph::{RepoGraph, repo_graph};
pub use history::{
    GoBackPreview, LastCommit, amend_commit, branch_from_commit, cherry_pick, go_back_preview,
    go_to_commit, last_commit, match_remote, uncommit_last,
};
pub use pull_request::{
    GithubIssueList, list_github_issues,
    CreatePullRequestRequest, CreatedPullRequest, MergePullRequestRequest, PullRequestCounts,
    PullRequestDetail, PullRequestList, UpdatePullRequestRequest, checkout_pull_request,
    collect_pull_request_context, comment_pull_request, create_pull_request, list_pull_requests,
    merge_pull_request, pull_request_counts, pull_request_detail, review_pull_request,
    set_pull_request_draft, update_pull_request,
};
pub use search::{RepoSearchResult, search_repos};
pub use settings::{
    GitSettings, git_cancel_sign_in, git_sign_in, git_sign_out, read_git_settings,
    save_git_settings,
};
pub use stash::{
    BulkStashResult, HeadFile, StashEntry, StashFile, StashFileView, StashPatch, apply_stash,
    drop_all_stashes, drop_stash, head_file, keep_stash_file, list_stashes, restore_all_stashes,
    show_stash, stash_file_sides, stash_files, stash_paths,
};
pub use status::{RepoStatus, refresh_status, status_of};
pub use sync::{
    GistPublishOptions, Outcome, PublishOptions, abort_merge, conflict_files, continue_merge,
    publish_repo, pull_default, push_repo,
};
pub use undo::{UndoSummary, last_undo, undo_last_action};

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::command::git;
    use super::discover::{NodeKind, discover};
    use super::status::{is_github_url, refresh_status, status_of};
    use super::sync::{
        GistPublishOptions, Outcome, PublishOptions, abort_merge, continue_merge,
        prepare_gist_publish, publish_repo, pull_default, push_repo,
    };
    use super::{TreeNode, commit_repo};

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
        run_git(repo, &["config", "core.autocrlf", "false"]);
    }

    fn init_repo(path: &Path) {
        fs::create_dir_all(path).unwrap();
        run_git(path, &["init", "-b", "main"]);
        configure(path);
    }

    fn repo_paths(node: &TreeNode) -> Vec<String> {
        let mut paths = Vec::new();
        if node.kind == NodeKind::Repo {
            paths.push(node.path.clone());
        }
        for child in &node.children {
            paths.extend(repo_paths(child));
        }
        paths
    }

    #[test]
    fn discovers_nested_repos_and_skips_node_modules() {
        let root = scratch("discover");
        let alpha = root.join("alpha");
        let beta = root.join("group").join("beta");
        init_repo(&alpha);
        init_repo(&beta);
        fs::write(alpha.join("README.md"), "alpha\n").unwrap();
        run_git(&alpha, &["add", "."]);
        run_git(&alpha, &["commit", "-m", "alpha"]);

        let hidden = alpha.join("node_modules").join("secret");
        fs::create_dir_all(hidden.join(".git")).unwrap();

        let tree = discover(&root).unwrap();
        let paths = repo_paths(&tree);
        assert!(
            paths.iter().any(|path| path.ends_with("alpha")),
            "{paths:?}"
        );
        assert!(paths.iter().any(|path| path.ends_with("beta")), "{paths:?}");
        assert!(
            !paths.iter().any(|path| path.contains("node_modules")),
            "{paths:?}"
        );
        assert!(
            tree.children
                .iter()
                .any(|child| child.name == "group" && child.kind == NodeKind::Folder)
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_git_file_does_not_make_a_repository() {
        let root = scratch("git-file");
        let decoy = root.join("decoy");
        fs::create_dir_all(&decoy).unwrap();
        fs::write(decoy.join(".git"), "gitdir: /nowhere\n").unwrap();
        let real = root.join("real");
        init_repo(&real);

        let tree = discover(&root).unwrap();
        let paths = repo_paths(&tree);
        assert!(paths.iter().any(|path| path.ends_with("real")), "{paths:?}");
        assert!(
            !paths.iter().any(|path| path.ends_with("decoy")),
            "{paths:?}"
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn status_and_commit_a_dirty_repo() {
        let root = scratch("commit");
        let beta = root.join("group").join("beta");
        init_repo(&beta);
        fs::write(beta.join("README.md"), "beta\n").unwrap();
        run_git(&beta, &["add", "."]);
        run_git(&beta, &["commit", "-m", "initial"]);
        fs::write(beta.join("note.txt"), "hello\n").unwrap();

        let agents = beta.join("ai/agents");
        fs::create_dir_all(&agents).unwrap();
        fs::write(agents.join(".a.b.activity.ce-ade-123-456.tmp"), "partial").unwrap();
        fs::write(beta.join(".write.ce-ade-123-789.tmp"), "partial").unwrap();
        let before = status_of(&beta);
        assert!(before.error.is_none(), "{:?}", before.error);
        assert!(before.dirty);
        assert_eq!(before.branch, "main");
        assert_eq!(before.untracked, 1);
        assert_eq!(before.github, None);

        commit_repo(&beta, "chore: add note").unwrap();

        let tracked = git(&beta, &["ls-files"]).unwrap();
        assert!(!tracked.contains(".ce-ade-"), "{tracked}");
        let after = status_of(&beta);
        assert!(!after.dirty, "{:?}", after);
        let subject = git(&beta, &["log", "-1", "--pretty=%s"]).unwrap();
        assert_eq!(subject.trim(), "chore: add note");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn status_reports_branch_ahead_and_behind() {
        let (tmp, seed, clone) = tracking_clone("status-ahead-behind");
        fs::write(clone.join("LOCAL.md"), "local\n").unwrap();
        run_git(&clone, &["add", "."]);
        run_git(&clone, &["commit", "-m", "local"]);

        fs::write(seed.join("REMOTE.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);
        run_git(&clone, &["fetch"]);

        let status = status_of(&clone);
        assert!(status.error.is_none(), "{:?}", status.error);
        assert_eq!(status.branch, "main");
        assert!(!status.detached);
        assert!(status.has_commits);
        assert_eq!(status.upstream.as_deref(), Some("origin/main"));
        assert_eq!(status.ahead, 1);
        assert_eq!(status.behind, 1);
        assert_eq!(status.default_branch.as_deref(), Some("main"));
        assert_eq!(status.github, Some(false));
        assert!(!status.dirty);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn refresh_counts_remote_default_commits_missing_locally() {
        let (tmp, seed, clone) = tracking_clone("refresh-behind-main");
        fs::write(seed.join("REMOTE.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let stale = status_of(&clone);
        assert_eq!(stale.behind, 0, "a status read does not contact the remote");

        let fresh = refresh_status(&clone);
        assert!(fresh.error.is_none(), "{:?}", fresh.error);
        assert_eq!(fresh.branch, "main");
        assert_eq!(fresh.behind, 1);

        run_git(&clone, &["checkout", "-b", "feature"]);
        run_git(&clone, &["push", "-u", "origin", "feature"]);
        let on_feature = refresh_status(&clone);
        assert!(on_feature.error.is_none(), "{:?}", on_feature.error);
        assert_eq!(on_feature.branch, "feature");
        assert_eq!(on_feature.ahead, 0);
        assert_eq!(
            on_feature.behind, 1,
            "local main is still missing the remote commit"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn status_counts_an_untracked_directory_once() {
        let root = scratch("untracked-dir");
        let repo = root.join("repo");
        init_repo(&repo);
        fs::write(repo.join("README.md"), "one\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "initial"]);
        let nested = repo.join("scratch");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("a.txt"), "a\n").unwrap();
        fs::write(nested.join("b.txt"), "b\n").unwrap();

        let status = status_of(&repo);
        assert!(status.error.is_none(), "{:?}", status.error);
        assert!(status.dirty);
        assert_eq!(status.untracked, 1);
        assert_eq!(status.staged, 0);
        assert_eq!(status.unstaged, 0);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn clone_repo_copies_a_local_repository() {
        let tmp = scratch("clone");
        let origin = tmp.join("origin");
        init_repo(&origin);
        fs::write(origin.join("README.md"), "cloned\n").unwrap();
        run_git(&origin, &["add", "."]);
        run_git(&origin, &["commit", "-m", "initial"]);

        let dest = tmp.join("copy");
        super::clone_repo(origin.to_str().unwrap(), &dest).unwrap();
        assert!(dest.join(".git").is_dir());
        let readme = fs::read_to_string(dest.join("README.md")).unwrap();
        assert!(readme.contains("cloned"));

        let again = super::clone_repo(origin.to_str().unwrap(), &dest);
        assert!(
            matches!(again, Err(ref message) if message.contains("already exists")),
            "{again:?}"
        );

        let missing_parent =
            super::clone_repo(origin.to_str().unwrap(), &tmp.join("missing").join("copy"));
        assert!(
            matches!(missing_parent, Err(ref message) if message.contains("does not exist")),
            "{missing_parent:?}"
        );

        let empty = super::clone_repo("  ", &tmp.join("empty"));
        assert!(
            matches!(empty, Err(ref message) if message.contains("URL")),
            "{empty:?}"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_fast_forwards_default_branch_without_switching() {
        let tmp = scratch("pull");
        let bare = tmp.join("origin.git");
        let seed = tmp.join("seed");
        let alpha = tmp.join("alpha");

        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&seed);
        fs::write(seed.join("README.md"), "one\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "initial"]);
        run_git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&seed, &["push", "-u", "origin", "HEAD"]);
        run_git(
            &tmp,
            &[
                "-c",
                "core.autocrlf=false",
                "clone",
                bare.to_str().unwrap(),
                "alpha",
            ],
        );
        configure(&alpha);
        run_git(&alpha, &["checkout", "-b", "feature"]);

        fs::write(seed.join("README.md"), "two\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "second"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&alpha);
        assert!(matches!(outcome, Outcome::Ok(_)), "{outcome:?}");
        let head = git(&alpha, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        assert_eq!(head.trim(), "feature");
        let local_main = git(&alpha, &["rev-parse", "main"]).unwrap();
        let seed_main = git(&seed, &["rev-parse", "main"]).unwrap();
        assert_eq!(local_main.trim(), seed_main.trim());

        fs::write(alpha.join("dirty.txt"), "wip\n").unwrap();
        let skipped = pull_default(&alpha);
        assert!(
            matches!(skipped, Outcome::Skipped(ref message) if message.contains("already up to date")),
            "{skipped:?}"
        );

        fs::write(seed.join("OTHER.md"), "other\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "third"]);
        run_git(&seed, &["push"]);
        let pulled = pull_default(&alpha);
        assert!(matches!(pulled, Outcome::Ok(_)), "{pulled:?}");
        assert_eq!(
            fs::read_to_string(alpha.join("dirty.txt")).unwrap(),
            "wip\n"
        );
        let head = git(&alpha, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        assert_eq!(head.trim(), "feature");
        let local_main = git(&alpha, &["rev-parse", "main"]).unwrap();
        let seed_main = git(&seed, &["rev-parse", "main"]).unwrap();
        assert_eq!(local_main.trim(), seed_main.trim());

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_fast_forwards_checked_out_default_branch() {
        let tmp = scratch("pull-main");
        let bare = tmp.join("origin.git");
        let seed = tmp.join("seed");
        let alpha = tmp.join("alpha");

        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&seed);
        fs::write(seed.join("README.md"), "one\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "initial"]);
        run_git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&seed, &["push", "-u", "origin", "HEAD"]);
        run_git(
            &tmp,
            &[
                "-c",
                "core.autocrlf=false",
                "clone",
                bare.to_str().unwrap(),
                "alpha",
            ],
        );
        configure(&alpha);

        fs::write(seed.join("README.md"), "two\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "second"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&alpha);
        assert!(
            matches!(outcome, Outcome::Ok(ref message) if message.contains("main") && message.contains("1 commit")),
            "{outcome:?}"
        );
        let local_main = git(&alpha, &["rev-parse", "HEAD"]).unwrap();
        let seed_main = git(&seed, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(local_main.trim(), seed_main.trim());

        let again = pull_default(&alpha);
        assert!(
            matches!(again, Outcome::Skipped(ref message) if message.contains("already up to date")),
            "{again:?}"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_keeps_local_edits_the_incoming_commits_do_not_touch() {
        let (tmp, seed, clone) = tracking_clone("pull-dirty-safe");
        fs::write(clone.join("README.md"), "local notes\n").unwrap();
        fs::write(seed.join("OTHER.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Ok(ref message) if message.contains("kept")),
            "{outcome:?}"
        );
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "local notes\n"
        );
        assert_eq!(
            fs::read_to_string(clone.join("OTHER.md")).unwrap(),
            "remote\n"
        );
        let head = git(&clone, &["rev-parse", "HEAD"]).unwrap();
        let remote = git(&seed, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(head.trim(), remote.trim());

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_stashes_overlapping_edits_and_restores_them() {
        let (tmp, seed, clone) = tracking_clone("pull-dirty-overlap");
        fs::write(seed.join("README.md"), "a\nb\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "base"]);
        run_git(&seed, &["push"]);
        let synced = pull_default(&clone);
        assert!(matches!(synced, Outcome::Ok(_)), "{synced:?}");

        fs::write(clone.join("README.md"), "A\nb\n").unwrap();
        fs::write(seed.join("README.md"), "a\nb\nc\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Ok(ref message) if message.contains("restored")),
            "{outcome:?}"
        );
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "A\nb\nc\n"
        );
        let status = git(&clone, &["status", "--porcelain"]).unwrap();
        assert!(status.contains("README.md"), "{status}");
        assert!(git(&clone, &["stash", "list"]).unwrap().trim().is_empty());

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_stash_conflict_can_be_finished_or_aborted() {
        let (tmp, seed, clone) = tracking_clone("pull-dirty-conflict");
        fs::write(clone.join("README.md"), "local\n").unwrap();
        fs::write(seed.join("README.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Conflict(ref message) if message.contains("README.md")),
            "{outcome:?}"
        );
        let unfinished = continue_merge(&clone);
        assert!(
            matches!(unfinished, Err(ref message) if message.contains("conflict markers")),
            "{unfinished:?}"
        );

        fs::write(clone.join("README.md"), "both\n").unwrap();
        let finished = continue_merge(&clone).unwrap();
        assert!(finished.contains("restored"), "{finished}");
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "both\n"
        );
        let head = git(&clone, &["rev-parse", "HEAD"]).unwrap();
        let remote = git(&seed, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(head.trim(), remote.trim());
        assert!(git(&clone, &["stash", "list"]).unwrap().trim().is_empty());

        fs::write(clone.join("README.md"), "local-again\n").unwrap();
        fs::write(seed.join("README.md"), "remote-again\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote again"]);
        run_git(&seed, &["push"]);
        let again = pull_default(&clone);
        assert!(matches!(again, Outcome::Conflict(_)), "{again:?}");
        let aborted = abort_merge(&clone).unwrap();
        assert!(aborted.contains("aborted"), "{aborted}");
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "local-again\n"
        );
        let restored_head = git(&clone, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(restored_head.trim(), remote.trim());
        assert!(git(&clone, &["stash", "list"]).unwrap().trim().is_empty());

        let _ = fs::remove_dir_all(tmp);
    }

    fn tracking_clone(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let tmp = scratch(name);
        let bare = tmp.join("origin.git");
        let seed = tmp.join("seed");
        let clone = tmp.join("clone");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        init_repo(&seed);
        fs::write(seed.join("README.md"), "one\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "initial"]);
        run_git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
        run_git(&seed, &["push", "-u", "origin", "HEAD"]);
        run_git(
            &tmp,
            &[
                "-c",
                "core.autocrlf=false",
                "clone",
                bare.to_str().unwrap(),
                "clone",
            ],
        );
        configure(&clone);
        (tmp, seed, clone)
    }

    #[test]
    fn pull_merges_when_the_checked_out_branch_is_ahead() {
        let (tmp, seed, clone) = tracking_clone("pull-ahead");
        fs::write(clone.join("LOCAL.md"), "local\n").unwrap();
        run_git(&clone, &["add", "."]);
        run_git(&clone, &["commit", "-m", "local"]);

        fs::write(seed.join("REMOTE.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Ok(ref message) if message.contains("Merged") && message.contains("main")),
            "{outcome:?}"
        );
        assert_eq!(
            fs::read_to_string(clone.join("LOCAL.md")).unwrap(),
            "local\n"
        );
        assert_eq!(
            fs::read_to_string(clone.join("REMOTE.md")).unwrap(),
            "remote\n"
        );
        let parents = git(&clone, &["rev-list", "--parents", "-n", "1", "HEAD"]).unwrap();
        assert_eq!(parents.split_whitespace().count(), 3, "{parents}");

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_merges_main_into_an_ahead_feature_branch() {
        let (tmp, seed, clone) = tracking_clone("pull-feature");
        run_git(&clone, &["checkout", "-b", "feature"]);
        fs::write(clone.join("FEATURE.md"), "feature\n").unwrap();
        run_git(&clone, &["add", "."]);
        run_git(&clone, &["commit", "-m", "feature"]);

        fs::write(seed.join("REMOTE.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Ok(ref message) if message.contains("Merged") && message.contains("feature")),
            "{outcome:?}"
        );
        let head = git(&clone, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        assert_eq!(head.trim(), "feature");
        let local_main = git(&clone, &["rev-parse", "main"]).unwrap();
        let seed_main = git(&seed, &["rev-parse", "main"]).unwrap();
        assert_eq!(local_main.trim(), seed_main.trim());
        assert!(clone.join("FEATURE.md").is_file());
        assert!(clone.join("REMOTE.md").is_file());

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_conflict_can_be_finished_after_the_markers_are_gone() {
        let (tmp, seed, clone) = tracking_clone("pull-conflict");
        fs::write(clone.join("README.md"), "local\n").unwrap();
        run_git(&clone, &["add", "."]);
        run_git(&clone, &["commit", "-m", "local"]);
        fs::write(seed.join("README.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(
            matches!(outcome, Outcome::Conflict(ref message) if message.contains("README.md")),
            "{outcome:?}"
        );
        let again = pull_default(&clone);
        assert!(matches!(again, Outcome::Conflict(_)), "{again:?}");

        let unfinished = continue_merge(&clone);
        assert!(
            matches!(unfinished, Err(ref message) if message.contains("conflict markers")),
            "{unfinished:?}"
        );

        fs::write(clone.join("README.md"), "resolved\n").unwrap();
        let finished = continue_merge(&clone).unwrap();
        assert!(finished.contains("Committed"), "{finished}");
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "resolved\n"
        );
        assert!(git(&clone, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err());

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn pull_conflict_can_be_aborted() {
        let (tmp, seed, clone) = tracking_clone("pull-abort");
        fs::write(clone.join("README.md"), "local\n").unwrap();
        run_git(&clone, &["add", "."]);
        run_git(&clone, &["commit", "-m", "local"]);
        fs::write(seed.join("README.md"), "remote\n").unwrap();
        run_git(&seed, &["add", "."]);
        run_git(&seed, &["commit", "-m", "remote"]);
        run_git(&seed, &["push"]);

        let outcome = pull_default(&clone);
        assert!(matches!(outcome, Outcome::Conflict(_)), "{outcome:?}");
        let aborted = abort_merge(&clone).unwrap();
        assert!(aborted.contains("aborted"), "{aborted}");
        assert_eq!(
            fs::read_to_string(clone.join("README.md")).unwrap(),
            "local\n"
        );
        assert!(git(&clone, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err());
        let missing = abort_merge(&clone);
        assert!(
            matches!(missing, Err(ref message) if message.contains("No merge")),
            "{missing:?}"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn unpublished_repos_push_only_to_github() {
        assert!(is_github_url("https://github.com/acme/widget.git"));
        assert!(is_github_url("git@github.com:acme/widget.git"));
        assert!(is_github_url(
            "https://gist.github.com/aaaaaaaaaaaaaaaaaaaa.git"
        ));
        assert!(is_github_url(
            "https://alice@gist.github.com/aaaaaaaaaaaaaaaaaaaa.git"
        ));
        assert!(is_github_url(
            "git@gist.github.com:aaaaaaaaaaaaaaaaaaaa.git"
        ));
        assert!(!is_github_url("https://gitlab.com/acme/widget.git"));

        let tmp = scratch("unpublished");
        let local = tmp.join("local");
        init_repo(&local);
        fs::write(local.join("README.md"), "one\n").unwrap();
        run_git(&local, &["add", "."]);
        run_git(&local, &["commit", "-m", "initial"]);
        let status = status_of(&local);
        assert_eq!(status.github, None);
        assert!(!status.gist);

        let bare = tmp.join("origin.git");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        run_git(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
        let skipped = push_repo(&local);
        assert!(
            matches!(skipped, Outcome::Skipped(ref message) if message.contains("not GitHub")),
            "{skipped:?}"
        );
        let after = status_of(&local);
        assert_eq!(after.github, Some(false));
        assert!(!after.gist);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn gist_origin_counts_as_github() {
        let tmp = scratch("gist-origin");
        let local = tmp.join("local");
        init_repo(&local);
        fs::write(local.join("README.md"), "one\n").unwrap();
        run_git(&local, &["add", "."]);
        run_git(&local, &["commit", "-m", "initial"]);
        run_git(
            &local,
            &[
                "remote",
                "add",
                "origin",
                "https://gist.github.com/aaaaaaaaaaaaaaaaaaaa.git",
            ],
        );
        let status = status_of(&local);
        assert_eq!(status.github, Some(true));
        assert!(status.gist);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn gist_publish_rejects_invalid_repos_before_calling_github() {
        let tmp = scratch("gist-publish");
        let missing = prepare_gist_publish(
            &tmp.join("missing"),
            &GistPublishOptions {
                description: String::new(),
                secret: true,
            },
        );
        assert!(
            matches!(missing, Err(ref message) if message.contains("not a git repository")),
            "{missing:?}"
        );

        let local = tmp.join("local");
        init_repo(&local);
        let empty = prepare_gist_publish(
            &local,
            &GistPublishOptions {
                description: String::new(),
                secret: true,
            },
        );
        assert!(
            matches!(empty, Err(ref message) if message.contains("Commit")),
            "{empty:?}"
        );

        fs::write(local.join("README.md"), "one\n").unwrap();
        run_git(&local, &["add", "."]);
        run_git(&local, &["commit", "-m", "initial"]);
        let long = "a".repeat(257);
        let described = prepare_gist_publish(
            &local,
            &GistPublishOptions {
                description: long,
                secret: false,
            },
        );
        assert!(
            matches!(described, Err(ref message) if message.contains("256")),
            "{described:?}"
        );

        let bare = tmp.join("origin.git");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        run_git(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
        let exists = prepare_gist_publish(
            &local,
            &GistPublishOptions {
                description: "notes".into(),
                secret: true,
            },
        );
        assert!(
            matches!(exists, Err(ref message) if message.contains("origin")),
            "{exists:?}"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    fn publish_options(name: &str, visibility: &str, homepage: &str) -> PublishOptions {
        PublishOptions {
            name: name.into(),
            description: String::new(),
            visibility: visibility.into(),
            homepage: homepage.into(),
        }
    }

    #[test]
    fn publish_rejects_invalid_repos_before_calling_github() {
        let tmp = scratch("publish");
        let missing = publish_repo(
            &tmp.join("missing"),
            &publish_options("widget", "private", ""),
        );
        assert!(
            matches!(missing, Outcome::Failed(ref message) if message.contains("not a git repository")),
            "{missing:?}"
        );

        let local = tmp.join("local");
        init_repo(&local);
        let empty = publish_repo(&local, &publish_options("widget", "private", ""));
        assert!(
            matches!(empty, Outcome::Failed(ref message) if message.contains("Commit")),
            "{empty:?}"
        );

        fs::write(local.join("README.md"), "one\n").unwrap();
        run_git(&local, &["add", "."]);
        run_git(&local, &["commit", "-m", "initial"]);

        let named = publish_repo(&local, &publish_options("bad name", "private", ""));
        assert!(
            matches!(named, Outcome::Failed(ref message) if message.contains("name")),
            "{named:?}"
        );
        let visibility = publish_repo(&local, &publish_options("widget", "secret", ""));
        assert!(
            matches!(visibility, Outcome::Failed(ref message) if message.contains("Visibility")),
            "{visibility:?}"
        );
        let homepage = publish_repo(&local, &publish_options("widget", "public", "example.com"));
        assert!(
            matches!(homepage, Outcome::Failed(ref message) if message.contains("Homepage")),
            "{homepage:?}"
        );

        let bare = tmp.join("origin.git");
        run_git(&tmp, &["init", "--bare", "-b", "main", "origin.git"]);
        run_git(&local, &["remote", "add", "origin", bare.to_str().unwrap()]);
        let exists = publish_repo(&local, &publish_options("widget", "private", ""));
        assert!(
            matches!(exists, Outcome::Failed(ref message) if message.contains("origin")),
            "{exists:?}"
        );

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn search_finds_tracked_and_untracked_text() {
        let root = scratch("search");
        let repo = root.join("alpha");
        init_repo(&repo);
        fs::write(repo.join("README.md"), "alpha needle\n").unwrap();
        run_git(&repo, &["add", "."]);
        run_git(&repo, &["commit", "-m", "alpha"]);
        fs::write(repo.join("note.txt"), "untracked needle\n").unwrap();

        let path = repo.to_string_lossy().into_owned();
        let results = super::search_repos(
            vec![path.clone()],
            "needle".into(),
            false,
            false,
            false,
            String::new(),
        );
        assert_eq!(results.len(), 1);
        assert!(results[0].error.is_none(), "{:?}", results[0].error);
        let files: Vec<_> = results[0]
            .matches
            .iter()
            .map(|hit| hit.path.as_str())
            .collect();
        assert!(files.contains(&"README.md"), "{files:?}");
        assert!(files.contains(&"note.txt"), "{files:?}");

        let markdown = super::search_repos(
            vec![path.clone()],
            "needle".into(),
            false,
            false,
            false,
            "*.md".into(),
        );
        assert!(markdown[0].error.is_none(), "{:?}", markdown[0].error);
        assert!(
            markdown[0]
                .matches
                .iter()
                .all(|hit| hit.path.ends_with(".md")),
            "{:?}",
            markdown[0].matches
        );

        let missing = super::search_repos(
            vec![path],
            "zzznone".into(),
            true,
            false,
            false,
            String::new(),
        );
        assert!(missing[0].error.is_none(), "{:?}", missing[0].error);
        assert!(missing[0].matches.is_empty());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn create_project_initializes_git_and_gitignore() {
        let root = scratch("create-project");
        let created = super::create_project(&root, "my-new-app").expect("create project");
        assert_eq!(created, root.join("my-new-app"));
        assert!(created.join(".git").exists());
        let gitignore = fs::read_to_string(created.join(".gitignore")).expect("read .gitignore");
        assert!(gitignore.contains("node_modules/"));
        assert!(gitignore.contains(".env"));

        let dup = super::create_project(&root, "my-new-app");
        assert!(dup.is_err());

        let bad_name = super::create_project(&root, "../escape");
        assert!(bad_name.is_err());

        let empty_name = super::create_project(&root, "   ");
        assert!(empty_name.is_err());

        let missing_parent = super::create_project(&root.join("does-not-exist"), "ok");
        assert!(missing_parent.is_err());

        let _ = fs::remove_dir_all(root);
    }
}
