//! Detached comparison checkouts. A caller must retain the run ID on failure.
//! Never infer ownership from a directory name or delete a modified checkout.
use super::{
    command::git,
    worktrees::{head, require_empty_checkout, same_repository},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Baseline {
    repo: PathBuf,
    commit: String,
    id: Uuid,
}

pub(crate) struct Pair {
    folder: PathBuf,
    base: Baseline,
}

#[derive(Clone, Copy)]
pub(crate) enum Side {
    Acpx,
    Paseo,
}

impl Side {
    fn name(self) -> &'static str {
        match self {
            Self::Acpx => "acpx",
            Self::Paseo => "paseo",
        }
    }
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|e| e.to_string())
}

fn read_record(path: &Path) -> Result<String, String> {
    if canonical(path)? != path || !path.is_file() {
        return Err("Comparison record moved or replaced".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

fn save(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut file = fs::File::create_new(path).map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

impl Pair {
    pub(crate) fn prepare(root: &Path, repo: &Path, id: Uuid) -> Result<Self, String> {
        let repo = canonical(repo)?;
        let commit = head(&repo)?;
        let root = canonical(root)?;
        if root.starts_with(&repo) {
            return Err("Comparison storage must be outside the source repository".into());
        }
        let folder = root.join(id.to_string());
        fs::create_dir(&folder).map_err(|e| e.to_string())?;
        let base = Baseline { repo, commit, id };
        save(
            &folder.join("baseline.json"),
            &serde_json::to_vec(&base).map_err(|e| e.to_string())?,
        )?;
        Ok(Self { folder, base })
    }

    pub(crate) fn reopen(root: &Path, repo: &Path, id: Uuid) -> Result<Self, String> {
        let folder = canonical(root)?.join(id.to_string());
        if canonical(&folder)? != folder {
            return Err("Comparison folder changed".into());
        }
        let record = read_record(&folder.join("baseline.json"))?;
        let base: Baseline = serde_json::from_str(&record).map_err(|e| e.to_string())?;
        if base.id != id || base.repo != canonical(repo)? || folder.starts_with(&base.repo) {
            return Err("Comparison repository changed".into());
        }
        Ok(Self { folder, base })
    }

    fn path(&self, side: Side) -> PathBuf {
        // Unique basename also identifies Git's per-worktree administrative directory.
        self.folder
            .join(format!("{}-{}", self.base.id, side.name()))
    }

    fn admin(&self, side: Side) -> Result<PathBuf, String> {
        let path = self.path(side);
        if canonical(&path)? != path || !same_repository(&self.base.repo, &path)? {
            return Err("Foreign comparison checkout".into());
        }
        let admin = canonical(Path::new(
            git(&path, &["rev-parse", "--absolute-git-dir"])?.trim(),
        ))?;
        let common = canonical(Path::new(
            git(
                &self.base.repo,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )?
            .trim(),
        ))?;
        if admin != common.join("worktrees").join(path.file_name().unwrap())
            || canonical(Path::new(read_record(&admin.join("gitdir"))?.trim()))? != path.join(".git")
        {
            return Err("Comparison registration changed".into());
        }
        Ok(admin)
    }

    pub(crate) fn create_pair(&self) -> Result<[PathBuf; 2], String> {
        let left = self.create(Side::Acpx)?;
        match self.create(Side::Paseo) {
            Ok(right) => Ok([left, right]),
            Err(error) => {
                let rollback = self.remove_clean(Side::Acpx);
                Err(format!(
                    "Comparison {} failed during Paseo setup: {error}. ACPX rollback: {rollback:?}. Inspect {} for retained files.",
                    self.base.id,
                    self.folder.display()
                ))
            }
        }
    }

    fn create(&self, side: Side) -> Result<PathBuf, String> {
        let path = self.path(side);
        if canonical(&self.folder)? != self.folder {
            return Err("Comparison folder changed".into());
        }
        if path.try_exists().map_err(|e| e.to_string())? {
            return Err("Checkout already exists".into());
        }
        let ticket = Uuid::new_v4().to_string();
        save(&self.folder.join(side.name()), ticket.as_bytes())?;
        let dest = crate::files::display_path(&path);
        git(
            &self.base.repo,
            &[
                "worktree",
                "add",
                "--detach",
                "--",
                dest.to_str().ok_or("Invalid checkout path")?,
                &self.base.commit,
            ],
        )?;
        // Only a successful add may issue an ownership marker. If interrupted
        // before this write, leave the unmarked checkout for manual inspection.
        save(&self.admin(side)?.join("ce-ade-owner"), ticket.as_bytes())?;
        self.finish_registration(side)?;
        Ok(dest)
    }

    fn verified_ticket(&self, side: Side) -> Result<String, String> {
        let path = self.path(side);
        let admin = self.admin(side)?;
        let ticket = read_record(&self.folder.join(side.name()))?;
        Uuid::parse_str(&ticket).map_err(|e| e.to_string())?;
        if read_record(&admin.join("ce-ade-owner"))? != ticket
            || head(&path)? != self.base.commit
            || !git(&path, &["branch", "--show-current"])?.trim().is_empty()
        {
            return Err("Checkout owner, branch or commit changed".into());
        }
        Ok(ticket)
    }

    pub(crate) fn finish_registration(&self, side: Side) -> Result<(), String> {
        let registered = self.folder.join(format!("{}.registered", side.name()));
        let ticket = self.verified_ticket(side)?;
        save(&registered, ticket.as_bytes())
    }

    pub(crate) fn remove_clean(&self, side: Side) -> Result<(), String> {
        let path = self.path(side);
        let ticket = self.verified_ticket(side)?;
        if read_record(&self.folder.join(format!("{}.registered", side.name())))? != ticket {
            return Err("Comparison registration changed".into());
        }
        require_empty_checkout(&path)?;
        // Status can conceal edits when an index entry is assume-unchanged
        // (lowercase) or skip-worktree (S), even in a detached worktree.
        if git(&path, &["ls-files", "-v", "-z"])?
            .split_terminator('\0')
            .any(|entry| !entry.starts_with("H "))
        {
            return Err("Worktree has hidden or nonstandard index entries".into());
        }
        let dest = crate::files::display_path(&path);
        git(
            &self.base.repo,
            &[
                "worktree",
                "remove",
                "--",
                dest.to_str().ok_or("Invalid checkout path")?,
            ],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detached_pair_preserves_source_and_dirty_checkout() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let repo = root.join("source");
        fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-b", "main"]).unwrap();
        fs::write(repo.join("tracked"), "base").unwrap();
        git(&repo, &["add", "tracked"]).unwrap();
        git(
            &repo,
            &[
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "base",
            ],
        )
        .unwrap();
        fs::write(repo.join("local"), "original").unwrap();
        let id = Uuid::new_v4();
        let run = Pair::prepare(&root, &repo, id).unwrap();
        let [a, b] = run.create_pair().unwrap();
        assert_eq!(head(&a).unwrap(), head(&b).unwrap());
        fs::write(b.join("new"), "test").unwrap();
        assert!(!a.join("new").exists());
        let restored = Pair::reopen(&root, &repo, id).unwrap();
        assert!(restored.remove_clean(Side::Paseo).is_err());
        restored.remove_clean(Side::Acpx).unwrap();
        assert_eq!(fs::read_to_string(repo.join("local")).unwrap(), "original");
        assert!(b.join("new").exists());
        fs::remove_file(b.join("new")).unwrap();
        for flag in ["assume-unchanged", "skip-worktree"] {
            git(&b, &["update-index", &format!("--{flag}"), "tracked"]).unwrap();
            fs::write(b.join("tracked"), "preserve").unwrap();
            assert!(restored.remove_clean(Side::Paseo).is_err());
            assert_eq!(fs::read_to_string(b.join("tracked")).unwrap(), "preserve");
            fs::write(b.join("tracked"), "base").unwrap();
            git(&b, &["update-index", &format!("--no-{flag}"), "tracked"]).unwrap();
        }
        restored.remove_clean(Side::Paseo).unwrap();
        let failed = Pair::prepare(&root, &repo, Uuid::new_v4()).unwrap();
        let occupied = failed.path(Side::Paseo);
        fs::create_dir(&occupied).unwrap();
        fs::write(occupied.join("mine"), "preserve").unwrap();
        assert!(failed.create_pair().is_err());
        assert!(!failed.path(Side::Acpx).exists());
        assert!(occupied.join("mine").exists());
        assert_eq!(fs::read_to_string(repo.join("local")).unwrap(), "original");
        let pending = Pair::prepare(&root, &repo, Uuid::new_v4()).unwrap();
        let side = Side::Acpx;
        pending.create(side).unwrap();
        fs::remove_file(pending.folder.join("acpx.registered")).unwrap();
        assert!(pending.remove_clean(side).is_err());
        let marker = pending.admin(side).unwrap().join("ce-ade-owner");
        let original = read_record(&marker).unwrap();
        fs::remove_file(&marker).unwrap();
        assert!(pending.finish_registration(side).is_err());
        assert!(!marker.exists());
        fs::write(&marker, Uuid::new_v4().to_string()).unwrap();
        assert!(pending.finish_registration(side).is_err());
        fs::write(&marker, original).unwrap();
        pending.finish_registration(side).unwrap();
        assert!(pending.finish_registration(side).is_err());
        pending.remove_clean(side).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
