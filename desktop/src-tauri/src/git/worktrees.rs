use super::command::git;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    path: String,
    branch: String,
    head: String,
    main: bool,
    locked: Option<String>,
    prunable: Option<String>,
    external: bool,
    missing: bool,
}

fn parse_list(output: &str) -> Vec<Checkout> {
    let mut rows = Vec::new();
    for record in output.split("\0\0") {
        let mut fields = record.split('\0');
        let Some(path) = fields.next().and_then(|s| s.strip_prefix("worktree ")) else { continue };
        let mut row = Checkout { path: path.into(), main: rows.is_empty(), ..Default::default() };
        for field in fields {
            let (key, value) = field.split_once(' ').unwrap_or((field, ""));
            match key {
                "HEAD" => row.head = value.into(),
                "branch" => row.branch = value.trim_start_matches("refs/heads/").into(),
                "locked" => row.locked = Some(value.into()),
                "prunable" => row.prunable = Some(value.into()),
                _ => {}
            }
        }
        rows.push(row);
    }
    rows
}

/// The checkout that a chat works in. Chats with the same `root` share their files.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatCheckout {
    root: String,
    /// The folder name of a linked worktree. The project's own checkout has none.
    worktree: Option<String>,
    /// A short commit ID when no branch is checked out.
    pub branch: String,
}

/// The folder that holds a checkout's own HEAD. Submodules and worktrees point to it with a file.
fn git_dir(root: &Path) -> Option<PathBuf> {
    let entry = root.join(".git");
    if entry.is_dir() {
        return Some(entry);
    }
    let text = std::fs::read_to_string(&entry).ok()?;
    Some(root.join(text.strip_prefix("gitdir:")?.trim()))
}

/// Reads Git's files directly, because the chat list asks again and again for many folders.
pub fn chat_checkout(cwd: &Path) -> Option<ChatCheckout> {
    if !cwd.is_absolute() || !cwd.is_dir() {
        return None;
    }
    let path = cwd.canonicalize().ok()?;
    let root = path.ancestors().find(|dir| dir.join(".git").exists())?;
    let private = git_dir(root)?;
    let head = std::fs::read_to_string(private.join("HEAD")).ok()?;
    let head = head.trim();
    let branch = match head.strip_prefix("ref: ") {
        Some(name) => name.strip_prefix("refs/heads/").unwrap_or(name).to_owned(),
        None => head.chars().take(8).collect(),
    };
    // A submodule can also have a gitfile. Only a linked worktree shares another folder's history.
    let linked = root.join(".git").is_file() && private.join("commondir").is_file();
    Some(ChatCheckout {
        root: crate::files::display_path(root).to_string_lossy().into_owned(),
        worktree: if linked { Some(root.file_name()?.to_string_lossy().into_owned()) } else { None },
        branch,
    })
}

/// Whether `cwd` is a worktree that ce-ade made for this project. It lies outside the project, so
/// its path alone does not say whose it is.
pub(crate) fn managed_for(project: &str, cwd: &str) -> bool {
    let folder = Path::new(cwd).parent();
    if !folder.and_then(Path::parent).is_some_and(|base| base.file_name() == Some("worktrees".as_ref())) {
        return false;
    }
    Path::new(project).canonicalize().is_ok_and(|repo| managed(&crate::files::display_path(&repo), Path::new(cwd)))
}

/// The project that a managed worktree belongs to.
pub(crate) fn managed_project(cwd: &str) -> Option<String> {
    let private = git_dir(Path::new(cwd))?;
    // .git/worktrees/<name>
    let repo = private.parent()?.parent()?.parent()?.canonicalize().ok()?;
    let repo = crate::files::display_path(&repo);
    managed(&repo, Path::new(cwd)).then(|| repo.to_string_lossy().into_owned())
}

// Keep the host path independent of the portable settings and project folders.
pub(crate) fn storage(repo: &Path) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    #[cfg(not(test))]
    let base = crate::app_settings::state_folder();
    #[cfg(test)]
    let base = repo.parent().ok_or("Missing fixture directory")?.join("host");
    let key = Sha256::digest(repo.as_os_str().as_encoded_bytes());
    let folder = base.join("worktrees").join(format!("{key:x}")[..20].to_owned());
    if folder.starts_with(repo) {
        return Err("Host storage must be outside the repository".into());
    }
    Ok(folder)
}

fn managed(repo: &Path, path: &Path) -> bool {
    storage(repo).is_ok_and(|folder| path.parent() == Some(folder.as_path()))
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ProjectGitAccess {
    NotRepository,
    LocalOnly,
    WithRemote,
}

pub fn project_git_access(project: &str) -> Result<ProjectGitAccess, String> {
    // Git would otherwise inherit a parent repository when given a subfolder.
    if !Path::new(project).join(".git").try_exists().map_err(|e| e.to_string())? {
        return Ok(ProjectGitAccess::NotRepository);
    }
    let repo = repository(project, ".")?;
    Ok(if git(&repo, &["remote"])?.trim().is_empty() {
        ProjectGitAccess::LocalOnly
    } else {
        ProjectGitAccess::WithRemote
    })
}

pub fn list(project: &str, relative: &str) -> Result<Vec<Checkout>, String> {
    let repo = repository(project, relative)?;
    let root = Path::new(project).canonicalize().map_err(|e| e.to_string())?;
    let output = git(&repo, &["worktree", "list", "--porcelain", "-z"])?;
    let mut rows = parse_list(&output);
    for row in &mut rows {
        let path = Path::new(&row.path);
        let local = managed(&repo, path);
        row.external = !local && !path.starts_with(crate::files::display_path(&root));
        if !row.external {
            match path.canonicalize() {
                Ok(p) if local => row.external = crate::files::display_path(&p) != path || p.starts_with(&root),
                Ok(p) => row.external = !p.starts_with(&root) || p == root && !row.main,
                Err(_) => row.missing = true,
            }
        }
    }
    Ok(rows)
}

fn authorized(project: &str, relative: &str, expected: &Checkout) -> Result<PathBuf,String> {
    if expected.external || expected.missing || !list(project,relative)?.contains(expected) {
        return Err("Checkout unavailable or changed. Refresh worktrees.".into());
    }
    let path = Path::new(&expected.path);
    let root = Path::new(project).canonicalize().map_err(|e| e.to_string())?;
    let actual = path.canonicalize().map_err(|e| e.to_string())?;
    let repo = repository(project, relative)?;
    if (!actual.starts_with(&root) && !managed(&repo, path)) || crate::files::display_path(&actual) != path
        || !same_repository(&repo,path)? {
        return Err("Checkout is outside the repository or project".into());
    }
    Ok(path.to_owned())
}

// A saved chat can outlive its checkout. Recheck Git membership and containment
// before every launch, even when the folder still exists.
pub(crate) fn chat_directory(project: &str, cwd: &str) -> Result<String, String> {
    let root = Path::new(project).canonicalize().map_err(|e| e.to_string())?;
    let path = Path::new(cwd);
    let unavailable = "Worktree unavailable. Select another worktree or the project folder.";
    let relative = if path.starts_with(crate::files::display_path(&root)) {
        path.strip_prefix(crate::files::display_path(&root))
            .ok().and_then(Path::to_str).ok_or(unavailable)?
    } else {
        "."
    };
    let rows = list(project, relative).map_err(|_| unavailable)?;
    let row = rows.iter().find(|r| Path::new(&r.path) == path && !r.main &&
        !r.external && !r.missing && r.prunable.is_none()).ok_or(unavailable)?;
    let main = rows.first().filter(|r| !r.external && !r.missing).ok_or(unavailable)?;
    let repo = Path::new(&main.path).strip_prefix(crate::files::display_path(&root))
        .ok().and_then(Path::to_str).ok_or(unavailable)?;
    authorized(project, if repo.is_empty() { "." } else { repo }, row)?;
    Ok(row.path.clone())
}

pub use super::diff::CheckoutChange;

pub fn status(project: &str, relative: &str, row: Checkout) -> Result<Vec<CheckoutChange>,String> {
    let path = authorized(project,relative,&row)?;
    super::diff::checkout_changes(&path)
}

/// Resolve local refs only. A worktree's upstream may be its own published branch,
/// so upstream ahead/behind counts don't tell us whether main contains its work.
pub(crate) fn comparison_target(path: &Path) -> Result<Option<(String, String)>, String> {
    let refs = git(path, &["for-each-ref", "--format=%(refname) %(objectname)",
        "refs/heads/main", "refs/remotes/origin/main", "refs/heads/master", "refs/remotes/origin/master",
        "refs/remotes/origin/HEAD"])?;
    for (name, label) in [("refs/heads/main", "main"), ("refs/remotes/origin/main", "origin/main"),
        ("refs/heads/master", "master"), ("refs/remotes/origin/master", "origin/master"),
        ("refs/remotes/origin/HEAD", "origin/HEAD")] {
        if let Some(hash) = refs.lines().filter_map(|line| line.split_once(' '))
            .find_map(|(key, hash)| (key == name).then_some(hash)) {
            return Ok(Some((label.into(), hash.into())));
        }
    }
    Ok(None)
}

/// Only show work introduced on this side of a fork. A behind-only checkout
/// has HEAD as its merge base. Unrelated histories have no common base.
pub(crate) fn comparison_base(path: &Path, target: &str, head: &str) -> Result<String, String> {
    if target == head { return Ok(head.into()); }
    let output = super::command::git_output(path, &["merge-base", target, head])?;
    match output.status {
        Some(0) => Ok(output.stdout.trim().into()),
        Some(1) => Ok(target.into()),
        _ => Err("Unable to compare the worktree with the main branch.".into()),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeReview {
    changes: String,
    committed: String,
    target: Option<String>,
    truncated: bool,
}

pub fn review(project: &str, relative: &str, row: Checkout) -> Result<WorktreeReview, String> {
    use super::diff::{UI_DIFF_LIMIT, truncate_text};
    let path = authorized(project, relative, &row)?;
    let diff = |refs: &[&str]| {
        let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
        args.extend_from_slice(refs);
        args.push("--");
        git(&path, &args)
    };
    let unborn = row.head.bytes().all(|c| c == b'0');
    let mut changes = if unborn { diff(&["--cached"])? + &diff(&[])? } else { diff(&[&row.head])? };
    let untracked = git(&path, &["ls-files", "-z", "--others", "--exclude-standard", "--", super::EXCLUDE_ATOMIC_WRITES])?;
    for file in untracked.split_terminator('\0') {
        if changes.len() > UI_DIFF_LIMIT * 4 { break; }
        let label = file.replace(['\n', '\r'], " ");
        changes.push_str(&format!("diff --git a/{label} b/{label}\nnew file\n"));
        match super::review::disk(&path, file) {
            Ok(Some(text)) => {
                changes.push_str(&format!("@@ -0,0 +1,{} @@\n", text.lines().count()));
                for line in text.lines() { changes.push('+'); changes.push_str(line); changes.push('\n'); }
            }
            _ => changes.push_str("Preview unavailable for this file.\n"),
        }
    }
    let target = comparison_target(&path)?;
    let mut committed = String::new();
    if let Some((_, tip)) = &target && !unborn {
        let base = comparison_base(&path, tip, &row.head)?;
        if base != row.head { committed = diff(&[&base, &row.head])?; }
    }
    let (changes, cut) = truncate_text(&changes, UI_DIFF_LIMIT);
    let (committed, other_cut) = truncate_text(&committed, UI_DIFF_LIMIT);
    Ok(WorktreeReview { changes, committed, target: target.map(|(name, _)| name), truncated: cut || other_cut })
}

static MANAGEMENT: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Only remove the reviewed managed checkout. Keep its branch and commits.
pub(crate) fn discard_managed(project: &str, path: &Path, branch: &str, head: &str) -> Result<(), String> {
    let repo = repository(project, ".")?;
    let entry = list(project, ".")?.into_iter().find(|row| {
        row.branch == branch && row.head == head && !row.main && managed(&repo, Path::new(&row.path))
            && Path::new(&row.path).canonicalize().is_ok_and(|p| p == path)
    }).ok_or("This worktree changed. Refresh the workspace.")?;
    change(project, ".", entry, "remove", "")
}

pub fn change(project: &str, relative: &str, row: Checkout, action: &str, reason: &str) -> Result<(),String> {
    let _guard = MANAGEMENT.lock().map_err(|_| "Worktree operation unavailable")?;
    let repo = repository(project,relative)?;
    let path = authorized(project,relative,&row)?;
    if row.main || row.branch.starts_with("swarm/") || row.prunable.is_some() || repo == path || repo.starts_with(&path) {
        return Err("Protected checkout. Use the owning repository or Swarm controls.".into());
    }
    match action {
        "lock" if row.locked.is_none() => { git(&repo,&["worktree","lock","--reason",reason,"--",&row.path])?; }
        "unlock" if row.locked.is_some() => { git(&repo,&["worktree","unlock","--",&row.path])?; }
        "remove" if row.locked.is_none() && !row.branch.is_empty() => {
            require_empty_checkout(&path)?;
            if crate::agents::project_busy(project) || crate::agents::project_busy(&row.path) {
                return Err("Wait for active agents to finish before removing a checkout".into());
            }
            authorized(project,relative,&row)?;
            git(&repo,&["worktree","remove","--",&row.path])?;
        }
        _ => return Err("Operation unavailable for this checkout".into())
    }
    Ok(())
}

pub fn create(project:&str, relative:&str, destination:&str, branch:&str, base:Option<String>) -> Result<String,String> {
    let _guard = MANAGEMENT.lock().map_err(|_| "Worktree operation unavailable")?;
    let repo = repository(project,relative)?;
    if relative != "." {
        return Err("Open the Git repository itself to create a worktree".into());
    }
    if destination.is_empty() || destination.starts_with('.') || destination.ends_with(['.', ' '])
        || destination.contains(['/', '\\', ':']) || destination.chars().any(char::is_control)
        || Path::new(destination).file_name() != Some(destination.as_ref()) {
        return Err("Choose a single folder name without a path".into());
    }
    let root = storage(&repo)?;
    // Check each existing ancestor before creating anything through a redirect.
    let ancestor = root.ancestors().find(|p| p.exists()).ok_or("Host storage unavailable")?;
    if crate::files::display_path(&ancestor.canonicalize().map_err(|e| e.to_string())?) != ancestor {
        return Err("Host worktree storage is redirected".into());
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let path = root.join(destination);
    if crate::files::display_path(&root.canonicalize().map_err(|e| e.to_string())?) != root {
        return Err("Host worktree storage is redirected".into());
    }
    if path.try_exists().map_err(|e| e.to_string())? || path.is_symlink() {
        return Err("Choose an unused host worktree folder name".into());
    }
    let display = crate::files::display_path(&path);
    let target = display.to_str().ok_or("Invalid destination")?;
    if branch.starts_with("swarm/") || branch.starts_with('-') || branch.starts_with('@') || branch == "HEAD" {
        return Err("Choose a valid local branch".into());
    }
    git(&repo,&["check-ref-format",&format!("refs/heads/{branch}")])?;
    if let Some(base) = base {
        let sha = git(&repo,&["rev-parse","--verify","--end-of-options",&format!("{base}^{{commit}}")])?;
        // Check under MANAGEMENT so parallel chats cannot claim the same local ref.
        if git(&repo, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok() {
            return Err("Choose an unused local branch name".into());
        }
        git(&repo,&["worktree","add","-b",branch,"--",target,sha.trim()])?;
    } else {
        git(&repo,&["show-ref","--verify",&format!("refs/heads/{branch}")])?;
        git(&repo,&["worktree","add","--",target,branch])?;
    }
    Ok(target.to_owned())
}

#[test]
fn sidekick_checkout_lifecycle() {
    let parent = PathBuf::from("target");
    let root = parent.join(format!("sidekick-fixture-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let root = crate::files::display_path(&root.canonicalize().unwrap());
    let project = root.to_str().unwrap();
    let repo = root.join("nested");
    std::fs::create_dir(&repo).unwrap();
    git(&repo,&["init","-b","main"]).unwrap();
    git(&repo,&["-c","user.name=Sidekick","-c","user.email=test@example.invalid","-c","commit.gpgSign=false","commit","--allow-empty","-m","initial"]).unwrap();
    assert!(create(project,"nested","inside","bad",Some("HEAD".into())).is_err());
    assert_eq!(project_git_access(project).unwrap(), ProjectGitAccess::NotRepository);
    let project = repo.to_str().unwrap();
    assert_eq!(project_git_access(project).unwrap(), ProjectGitAccess::LocalOnly);
    git(&repo, &["remote", "add", "upstream", "https://example.invalid/test"]).unwrap();
    assert_eq!(project_git_access(project).unwrap(), ProjectGitAccess::WithRemote);
    git(&repo, &["remote", "remove", "upstream"]).unwrap();
    for invalid in ["../outside", "sub/folder", "sub\\folder", ".", "C:outside"] {
        assert!(create(project,".",invalid,"bad",Some("HEAD".into())).is_err());
    }
    assert!(repository(project,"..").is_err());
    let created = create(project,".","test \u{03bb}","topic",Some("HEAD".into())).unwrap();
    assert!(!Path::new(&created).starts_with(&repo));
    std::thread::scope(|scope| {
        let folder = scope.spawn(|| create(project, ".", "test λ", "different", Some("HEAD".into())));
        let branch = scope.spawn(|| create(project, ".", "other", "topic", Some("HEAD".into())));
        assert_eq!(folder.join().unwrap().unwrap_err(), "Choose an unused host worktree folder name");
        assert_eq!(branch.join().unwrap().unwrap_err(), "Choose an unused local branch name");
    });
    assert_eq!(git(&repo, &["branch", "--show-current"]).unwrap().trim(), "main");
    assert!(!Path::new(&created).with_file_name("other").exists());
    let linked = || list(project,".").unwrap().into_iter().find(|r| !r.main).unwrap();
    let row = linked();
    assert!(!row.external);
    assert_eq!(chat_directory(project, &row.path).unwrap(), row.path);
    assert!(chat_directory(project, repo.to_str().unwrap()).is_err());
    assert!(chat_directory(project, "../outside").is_err());
    let mut fake = row.clone();
    fake.head.clear();
    assert!(review(project, ".", fake.clone()).is_err());
    assert!(change(project,".",fake,"remove","").is_err());
    change(project,".",row.clone(),"lock","test").unwrap();
    assert!(change(project,".",row.clone(),"remove","").is_err());
    change(project,".",linked(),"unlock","").unwrap();
    let dir = Path::new(&row.path);
    let main = chat_checkout(&repo).unwrap();
    assert_eq!((main.worktree, main.branch.as_str()), (None, "main"));
    std::fs::write(dir.join("new.txt"), "checkout only\n").unwrap();
    let preview = review(project, ".", linked()).unwrap();
    assert!(preview.changes.contains("+checkout only") && preview.committed.is_empty());
    assert_eq!(preview.target.as_deref(), Some("main"));
    std::fs::remove_file(dir.join("new.txt")).unwrap();
    let own = chat_checkout(dir).unwrap();
    assert_eq!((own.worktree.as_deref(), own.branch.as_str()), (Some("test λ"), "topic"));
    std::fs::create_dir(dir.join("subfolder")).unwrap();
    assert_eq!(chat_checkout(&dir.join("subfolder")), Some(own));
    assert_eq!(chat_checkout(&dir.join("missing")), None);
    assert!(managed_for(project, &row.path) && !managed_for(root.to_str().unwrap(), &row.path));
    assert!(!managed_for(project, project));
    // The project list shows a chat that a paired device started there, and no other project does.
    let listed = |owner: &str| crate::project_identity::session_owner("chat-of-a-device", &row.path, owner);
    assert!(listed(project) && !listed(root.to_str().unwrap()));
    assert_eq!(managed_project(&row.path).as_deref(), Some(project));
    assert_eq!(managed_project(project), None);
    std::fs::write(dir.join("local"),"keep").unwrap();
    assert!(change(project,".",linked(),"remove","").is_err());
    git(dir,&["add","local"]).unwrap();
    assert!(change(project,".",linked(),"remove","").is_err());
    git(dir,&["-c","user.name=Sidekick","-c","user.email=test@example.invalid","-c","commit.gpgSign=false","commit","-m","tracked"]).unwrap();
    std::fs::write(dir.join("local"),"changed").unwrap();
    assert!(change(project,".",linked(),"remove","").is_err());
    std::fs::write(dir.join("local"),"keep").unwrap();
    std::fs::write(repo.join(".git/info/exclude"),"ignored\n").unwrap();
    std::fs::write(dir.join("ignored"),"keep").unwrap();
    assert!(change(project,".",linked(),"remove","").is_err());
    std::fs::remove_file(dir.join("ignored")).unwrap();
    let outside = root.join("unmanaged");
    git(&repo, &["worktree","add","--detach",outside.to_str().unwrap(),"HEAD"]).unwrap();
    let external = list(project,".").unwrap().into_iter().find(|row| row.external).unwrap();
    assert!(chat_directory(project, &external.path).is_err());
    assert!(change(project,".",external,"remove","").is_err());
    change(project,".",linked(),"remove","").unwrap();
    assert!(chat_directory(project, &created).is_err());
    // Even a new directory at the saved path must not impersonate the removed checkout.
    std::fs::create_dir(&created).unwrap();
    assert!(chat_directory(project, &created).is_err());
    assert!(git(&repo,&["show-ref","--verify","refs/heads/topic"]).is_ok());
}

#[test]
fn checkout_inventory() {
    let rows = parse_list("worktree /a b\0HEAD abc\0branch refs/heads/main\0\0worktree /a b/λ\0detached\0locked review\0\0worktree /gone\0prunable missing\0\0");
    assert_eq!(rows.len(),3);
    assert!(rows[0].main);
    assert_eq!(rows[1].locked.as_deref(),Some("review"));
    assert!(rows[1].branch.is_empty());
    assert!(rows[2].prunable.is_some());
}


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
