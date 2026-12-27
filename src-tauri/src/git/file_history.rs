//! Commits that changed one file, and that file's patch in one commit.

use std::path::Path;

use serde::Serialize;

use super::command::git;

const MAX_COMMITS: u32 = 200;
const MAX_PATCH_BYTES: usize = 200 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCommit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    /// The file's path in this commit, from the repository root. It differs before a rename.
    pub path: String,
}

fn split(file: &Path) -> Result<(&Path, String), String> {
    let parent = file.parent().filter(|dir| dir.is_dir()).ok_or("The file's folder does not exist.")?;
    let name = file.file_name().ok_or("Choose a file.")?.to_string_lossy().into_owned();
    Ok((parent, name))
}

/// Newest first, across renames. A file outside a repository, or one that was never committed, has no commits.
pub fn file_history(file: &Path, limit: u32) -> Result<Vec<FileCommit>, String> {
    let (dir, name) = split(file)?;
    if git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        return Ok(Vec::new());
    }
    let count = limit.clamp(1, MAX_COMMITS).to_string();
    let output = git(
        dir,
        &[
            "-c", "core.quotePath=false", "--literal-pathspecs", "log", "--follow", "--name-status", "-n", &count,
            "--format=%x1e%H%x1f%s%x1f%an%x1f%aI", "--", &name,
        ],
    )?;
    Ok(output.split('\u{1e}').filter_map(parse_commit).collect())
}

fn parse_commit(record: &str) -> Option<FileCommit> {
    let mut lines = record.lines().filter(|line| !line.trim().is_empty());
    let mut fields = lines.next()?.split('\u{1f}');
    let (hash, subject, author, date) = (fields.next()?, fields.next()?, fields.next()?, fields.next()?);
    // "M\tpath", or "R090\told\tnew" for a rename.
    let path = lines.next()?.rsplit('\t').next()?;
    Some(FileCommit {
        hash: hash.trim().into(),
        subject: subject.into(),
        author: author.into(),
        date: date.trim().into(),
        path: path.into(),
    })
}

/// What one commit changed in one file. `path` is from the repository root.
pub fn file_commit_patch(file: &Path, hash: &str, path: &str) -> Result<String, String> {
    if hash.len() < 7 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid commit.".into());
    }
    let (dir, _) = split(file)?;
    let spec = format!(":(top,literal){path}");
    let mut patch = git(dir, &["show", "--no-ext-diff", "--no-textconv", "--format=", hash, "--", &spec])?;
    if patch.len() > MAX_PATCH_BYTES {
        let mut end = MAX_PATCH_BYTES;
        while !patch.is_char_boundary(end) {
            end -= 1;
        }
        patch.truncate(end);
        patch.push_str("\n… The rest of this change is not shown.\n");
    }
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn run(dir: &Path, args: &[&str]) {
        git(dir, args).unwrap_or_else(|error| panic!("git {args:?}: {error}"));
    }

    #[test]
    fn follows_one_file_through_a_rename() {
        let dir = std::env::temp_dir().join(format!("ce-ade-file-history-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("notes")).unwrap();
        assert_eq!(file_history(&dir.join("notes/a.md"), 10).unwrap(), Vec::new(), "not a repository");
        run(&dir, &["init", "-b", "main"]);
        run(&dir, &["config", "user.email", "ce-ade@example.com"]);
        run(&dir, &["config", "user.name", "ce-ade"]);
        assert_eq!(file_history(&dir.join("notes/a.md"), 10).unwrap(), Vec::new(), "no commits yet");
        fs::write(dir.join("notes/Ideeën [1].md"), "# One\nfirst line\nsecond line\nthird line\n").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-m", "Add note"]);
        fs::write(dir.join("other.md"), "other\n").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-m", "Unrelated"]);
        fs::rename(dir.join("notes/Ideeën [1].md"), dir.join("notes/Plan.md")).unwrap();
        run(&dir, &["add", "-A"]);
        run(&dir, &["commit", "-m", "Rename note"]);

        let file = dir.join("notes/Plan.md");
        let commits = file_history(&file, 10).unwrap();
        assert_eq!(commits.iter().map(|item| item.subject.as_str()).collect::<Vec<_>>(), ["Rename note", "Add note"]);
        assert_eq!(commits[0].path, "notes/Plan.md");
        assert_eq!(commits[1].path, "notes/Ideeën [1].md");
        let patch = file_commit_patch(&file, &commits[1].hash, &commits[1].path).unwrap();
        assert!(patch.contains("+first line"), "{patch}");
        assert!(!patch.contains("other"));
        assert!(file_commit_patch(&file, "--output=x", "notes/Plan.md").is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
