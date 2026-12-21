use super::command::git;
use std::path::{Path, PathBuf};

pub fn head(path: &Path) -> Result<String, String> {
    Ok(git(path, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned())
}

pub fn repository(project: &str, relative: &str) -> Result<PathBuf, String> {
    let root = Path::new(project)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if Path::new(relative).components().any(|c| {
        !matches!(
            c,
            std::path::Component::Normal(_) | std::path::Component::CurDir
        )
    }) {
        return Err("Use a project-relative repository path".into());
    }
    let repo = root
        .join(relative)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !repo.starts_with(&root)
        || !repo.join(".git").exists()
        || !git(&repo, &["rev-parse", "--show-prefix"])?
            .trim()
            .is_empty()
    {
        return Err("Choose one Git repository inside this project".into());
    }
    Ok(crate::files::display_path(&repo))
}

pub(crate) fn same_repository(repo: &Path, checkout: &Path) -> Result<bool, String> {
    let args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    Ok(git(repo, &args)? == git(checkout, &args)?)
}

pub(crate) fn require_empty_checkout(path: &Path) -> Result<(), String> {
    if !git(
        path,
        &[
            "status",
            "--ignored",
            "--porcelain",
            "--untracked-files=all",
        ],
    )?
    .is_empty()
    {
        return Err("Worktree contains local files, including ignored files".into());
    }
    Ok(())
}
