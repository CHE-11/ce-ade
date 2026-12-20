use super::*;
use crate::git::command::git;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub repo: String,
    pub check: String,
    #[serde(default)]
    pub install: Option<String>,
    pub auto_merge: bool,
    #[serde(default)]
    pub strategy: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Branch {
    pub name: String,
    pub path: String,
    pub base: String,
    pub commit: String,
    pub diff: String,
    pub checks: Vec<String>,
}

pub struct Run {
    pub repo: PathBuf,
    pub original: String,
    pub base: String,
    pub folder: PathBuf,
    pub settings: Settings,
    pub task: verification::Suite,
}

pub fn head(path: &Path) -> Result<String, String> {
    Ok(git(path, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned())
}

fn current(path: &Path) -> Result<String, String> {
    Ok(git(path, &["symbolic-ref", "--short", "HEAD"])?
        .trim()
        .to_owned())
}

fn clean(path: &Path) -> Result<(), String> {
    let dir = PathBuf::from(git(path, &["rev-parse", "--absolute-git-dir"])?.trim());
    for marker in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
        "index.lock",
    ] {
        if dir.join(marker).try_exists().map_err(|e| e.to_string())? {
            return Err(format!("Git operation in progress: {marker}"));
        }
    }
    if !git(
        path,
        &[
            "status",
            "--porcelain",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )?
    .is_empty()
    {
        return Err(format!("Uncommitted changes in {}", path.display()));
    }
    Ok(())
}

impl Run {
    pub fn restore(&self, branch: &Branch, task: &Task) -> Result<(), String> {
        let path = Path::new(&branch.path);
        let dir = self
            .folder
            .parent()
            .ok_or("Missing managed worktree root")?;
        let relative = path.strip_prefix(dir).map_err(|_| "Foreign worktree")?;
        if relative.components().count() != 2
            || !relative
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
            || branch.name != format!("swarm/{}", relative.to_string_lossy().replace('\\', "/"))
            || !path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(dir.canonicalize().map_err(|e| e.to_string())?)
            || ![&branch.commit, &branch.base]
                .iter()
                .all(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("Invalid worktree checkpoint".into());
        }
        let marker = path.with_extension("json");
        let owner: (PathBuf, String) = serde_json::from_slice(
            &std::fs::read(marker).map_err(|_| "Missing worktree ownership record")?,
        )
        .map_err(|_| "Invalid worktree ownership record")?;
        if owner.0 != self.repo || owner.1 != branch.name {
            return Err("Worktree ownership changed".into());
        }
        branch.verify()?;
        if git(
            path,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )? != git(
            &self.repo,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )? || git(path, &["rev-parse", "HEAD^"])?.trim() != branch.base
            || git(
                path,
                &[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    &branch.base,
                    &branch.commit,
                ],
            )? != branch.diff
            || git(
                path,
                &[
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "-z",
                    &branch.base,
                    &branch.commit,
                ],
            )?
            .split_terminator('\0')
            .any(|p| !task.paths().any(|f| f == p))
        {
            return Err("Saved worktree does not match its original commit".into());
        }
        git(
            path,
            &["merge-base", "--is-ancestor", &self.base, &branch.commit],
        )?;
        Ok(())
    }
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

impl Run {
    pub fn new(project: &str, settings: &Settings) -> Result<Self, String> {
        let repo = repository(project, &settings.repo)?;
        let original = current(&repo)?;
        let base = head(&repo)?;
        clean(&repo)?;
        let task = verification::resolve(&repo, settings)?;
        let folder = crate::app_settings::state_folder()
            .join("swarm-trees")
            .join(uuid::Uuid::new_v4().simple().to_string());
        if folder.starts_with(&repo) {
            return Err("Swarm storage must be outside the repository".into());
        }
        Ok(Self {
            repo,
            original,
            base,
            folder,
            settings: settings.clone(),
            task,
        })
    }

    pub fn create(&self, label: &str, parents: &[String]) -> Result<Branch, String> {
        static CREATE: Mutex<()> = Mutex::new(());
        let _guard = CREATE.lock().map_err(|_| "Worktree lock unavailable")?;
        let path = self.folder.join(label);
        let name = format!(
            "swarm/{}/{}",
            self.folder.file_name().unwrap().to_string_lossy(),
            label
        );
        let dir = path.to_str().ok_or("Invalid worktree path")?;
        let start = parents.first().unwrap_or(&self.base);
        git(&self.repo, &["worktree", "add", "-b", &name, dir, start])?;
        let marker = self.folder.join(format!("{label}.json"));
        crate::fs_edit::atomic_write(
            &marker,
            &serde_json::to_vec(&(&self.repo, &name)).map_err(|e| e.to_string())?,
        )?;
        for sha in parents.iter().skip(1) {
            git(&path, &["merge", "--no-edit", sha])
                .map_err(|e| format!("{name} retained at {dir}: {e}"))?;
        }
        Ok(Branch {
            name,
            path: dir.into(),
            base: head(&path)?,
            commit: String::new(),
            diff: String::new(),
            checks: vec![],
        })
    }

    pub fn promote(&self, branch: &Branch) -> Result<(), String> {
        static PROMOTE: Mutex<()> = Mutex::new(());
        let _guard = PROMOTE.lock().map_err(|_| "Integration lock unavailable")?;
        branch.verify()?;
        clean(&self.repo)?;
        if current(&self.repo)? != self.original || head(&self.repo)? != self.base {
            return Err("Branch or HEAD changed during execution".into());
        }
        git(
            &self.repo,
            &[
                "merge",
                "--ff-only",
                "--no-overwrite-ignore",
                &branch.commit,
            ],
        )?;
        if head(&self.repo)? != branch.commit {
            return Err("Unexpected HEAD after fast-forward".into());
        }
        Ok(())
    }
}

impl Branch {
    pub fn verify(&self) -> Result<(), String> {
        let root = Path::new(&self.path);
        if current(root)? != self.name || head(root)? != self.commit {
            return Err(format!("{} changed outside Swarm", self.name));
        }
        clean(root)
    }

    pub fn capture(&mut self, task: &Task) -> Result<(), String> {
        let root = Path::new(&self.path);
        if head(root)? != self.base || current(root)? != self.name {
            return Err("Worker branch changed".into());
        }
        let mut args = vec!["--literal-pathspecs", "add", "--"];
        for file in task.paths() {
            draft_path(&self.path, file)?;
            if root.join(file).exists()
                || !git(root, &["--literal-pathspecs", "ls-files", "--", file])?.is_empty()
            {
                args.push(file);
            }
        }
        if args.len() == 3 {
            return Err("No assigned changes".into());
        }
        git(root, &args)?;
        let diff = git(
            root,
            &[
                "diff",
                "--cached",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
            ],
        )?;
        if diff.is_empty()
            || diff.len() > 64000
            || diff.contains("GIT binary patch")
            || diff.contains("Binary files ")
        {
            return Err("Expected a reviewable text diff up to 64 KB".into());
        }
        let staged = git(
            root,
            &["diff", "--cached", "--name-only", "--no-renames", "-z"],
        )?;
        if staged
            .split_terminator('\0')
            .any(|p| !task.paths().any(|f| f == p))
        {
            return Err("Unexpected staged file".into());
        }
        let tree = git(root, &["write-tree"])?;
        git(root, &["commit", "-m", &format!("Swarm: {}", task.role)])?;
        if git(root, &["rev-parse", "HEAD^{tree}"])? != tree {
            return Err("Commit changed during capture".into());
        }
        self.commit = head(root)?;
        self.diff = diff;
        self.verify()
    }
}

pub fn cleanup(project: &str, name: &str, commit: &str) -> Result<(), String> {
    let parts = name.split('/').collect::<Vec<_>>();
    if parts.len() != 3
        || parts[0] != "swarm"
        || parts[1].len() != 32
        || !parts[1].bytes().all(|b| b.is_ascii_hexdigit())
        || parts[2].is_empty()
        || !parts[2]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("Invalid Swarm branch".into());
    }
    let folder = crate::app_settings::state_folder()
        .join("swarm-trees")
        .join(parts[1]);
    let path = folder.join(parts[2]);
    let marker = folder.join(format!("{}.json", parts[2]));
    let (repo, saved): (PathBuf, String) =
        serde_json::from_slice(&std::fs::read(&marker).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let canonical = |p: &Path| p.canonicalize().map_err(|e| e.to_string());
    if saved != name
        || !canonical(&repo)?.starts_with(canonical(Path::new(project))?)
        || canonical(&path)? != canonical(&folder)?.join(parts[2])
        || git(
            &repo,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )? != git(
            &path,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?
        || head(&path)? != commit
        || current(&path)? != name
    {
        return Err("Worktree ownership or commit changed".into());
    }
    clean(&path)?;
    if !git(
        &path,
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
    git(&repo, &["merge-base", "--is-ancestor", commit, "HEAD"])
        .map_err(|_| "Branch is not merged into the current checkout")?;
    git(
        &repo,
        &["worktree", "remove", path.to_str().ok_or("Invalid path")?],
    )?;
    git(&repo, &["branch", "-d", "--", name])?;
    std::fs::remove_file(marker).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Fixture, Run) {
        let temp = Fixture(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join(format!("ce-swarm-{}", uuid::Uuid::new_v4())),
        );
        let repo = temp.0.join("project");
        fs::create_dir_all(&repo).unwrap();
        for args in [
            &["init", "-b", "main"][..],
            &["config", "user.name", "Test"],
            &["config", "user.email", "test@example.com"],
            &["config", "commit.gpgsign", "false"],
            &["commit", "--allow-empty", "-m", "initial"],
        ] {
            git(&repo, args).unwrap();
        }
        let run = Run {
            base: head(&repo).unwrap(),
            repo,
            original: "main".into(),
            folder: temp.0.join("trees").join("fixture"),
            settings: Settings {
                repo: String::new(),
                auto_merge: true,
                check: "Test".into(),
                install: None,
                strategy: String::new(),
            },
            task: Default::default(),
        };
        (temp, run)
    }
    fn implement(run: &Run, label: &str, file: &str) -> Branch {
        let mut b = run.create(label, &[]).unwrap();
        let task = Task {
            role: label.into(),
            goal: "Implement".into(),
            file: Some(file.into()),
            files: vec![],
            difficulty: 1,
            after: vec![],
        };
        let root = Path::new(&b.path);
        let files = vec![file.to_owned()];
        assert!(
            edit_owned(
                root,
                &files,
                &json!({"path":"other.rs","before":"","after":"bad"})
            )
            .is_err()
        );
        edit_owned(
            root,
            &files,
            &json!({"path":file,"before":"","after":label}),
        )
        .unwrap();
        b.capture(&task).unwrap();
        b
    }
    #[test]
    fn worktree_tasks_and_drafts_have_distinct_limits() {
        let (_temp, run) = fixture();
        let mut task = Task {
            role: "Feature".into(),
            goal: "Implement".into(),
            difficulty: 2,
            file: None,
            files: (0..16).map(|i| format!("file{i}.rs")).collect(),
            after: vec![],
        };
        assert!(task.claim(&mut HashSet::new()).is_err());
        integration::validate_plan(&run, &[task.clone()]).unwrap();
        task.claim_worktree().unwrap();
        task.files.push("extra.rs".into());
        assert!(task.claim_worktree().is_err());
        task.files.pop();
        task.files[0] = "FILE0.rs".into();
        assert!(task.claim_worktree().is_err());
    }

    #[test]
    fn restore_checks_ownership_content_and_dependency_checkout() {
        let (_temp, run) = fixture();
        let a = implement(&run, "first", "a.rs");
        let task = Task {
            role: "First".into(),
            goal: "Implement".into(),
            difficulty: 2,
            file: Some("a.rs".into()),
            files: vec![],
            after: vec![],
        };
        run.restore(&a, &task).unwrap();
        let child = run
            .create("child", std::slice::from_ref(&a.commit))
            .unwrap();
        assert_eq!(child.base, a.commit);
        assert_eq!(
            fs::read_to_string(Path::new(&child.path).join("a.rs")).unwrap(),
            "first"
        );
        fs::write(Path::new(&a.path).join("a.rs"), "external edit").unwrap();
        assert!(run.restore(&a, &task).is_err());
        fs::write(Path::new(&a.path).join("a.rs"), "first").unwrap();
        fs::write(Path::new(&a.path).with_extension("json"), "[]").unwrap();
        assert!(run.restore(&a, &task).is_err());
    }

    #[test]
    fn task_choices_match_execution_in_nested_repo() {
        let (temp, mut run) = fixture();
        let config = run.repo.join(".ce-ade");
        fs::create_dir_all(&config).unwrap();
        fs::write(config.join("tasks.yml"),"Install Deps:\n  command: pnpm install\nTS Check:\n  command: pnpm ts:check\nPublish:\n  command: pnpm publish\nTest Server:\n  command: pnpm test\n  isBackground: true\n").unwrap();
        let root = temp.0.to_str().unwrap();
        let choices = verification::choices(root, "project").unwrap();
        assert_eq!(
            choices,
            json!({"install":["Install Deps"],"check":["TS Check"]})
        );
        assert!(verification::choices(root, "../project").is_err());
        run.settings.check = "TS Check".into();
        verification::resolve(&run.repo, &run.settings).unwrap();
        run.settings.install = Some("Install Deps".into());
        verification::resolve(&run.repo, &run.settings).unwrap();
        run.settings.install = Some("Publish".into());
        assert!(verification::resolve(&run.repo, &run.settings).is_err());
    }

    #[test]
    fn integration_preserves_dirty_checkout_and_promotes_exact_commit() {
        let (_temp, run) = fixture();
        let a = implement(&run, "first", "a.rs");
        let b = implement(&run, "second", "b.rs");
        assert!(!run.repo.join("a.rs").exists());
        let mut merged = run.create("integration", &[a.commit, b.commit]).unwrap();
        merged.commit = head(Path::new(&merged.path)).unwrap();
        fs::write(run.repo.join("local.txt"), "mine").unwrap();
        assert!(run.promote(&merged).is_err());
        assert_eq!(head(&run.repo).unwrap(), run.base);
        fs::remove_file(run.repo.join("local.txt")).unwrap();
        run.promote(&merged).unwrap();
        assert_eq!(head(&run.repo).unwrap(), merged.commit);
        assert_eq!(fs::read_to_string(run.repo.join("a.rs")).unwrap(), "first");
        assert_eq!(fs::read_to_string(run.repo.join("b.rs")).unwrap(), "second");
        assert!(run.promote(&merged).is_err());
    }
    #[test]
    fn conflicting_branches_leave_main_unchanged() {
        let (_temp, run) = fixture();
        let a = implement(&run, "first", "same.rs");
        let b = implement(&run, "second", "same.rs");
        assert!(run.create("integration", &[a.commit, b.commit]).is_err());
        assert_eq!(head(&run.repo).unwrap(), run.base);
        assert!(!run.repo.join("same.rs").exists());
    }
}
