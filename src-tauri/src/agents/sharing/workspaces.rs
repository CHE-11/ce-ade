//! Only checkouts created by this host for this registered project can be shared.
use super::*;
use crate::git::worktrees;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Identity {
    pub id: Uuid,
    pub project: Uuid,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Workspace {
    #[serde(flatten)]
    pub identity: Identity,
    pub path: PathBuf,
    /// The position of the project's own folder in the list. For that folder, its own position.
    pub main: usize,
    pub name: String,
    pub git: bool,
    pub managed: bool,
    // Keep the slot while other turns still reference higher indices.
    #[serde(skip)]
    pub retired: bool,
    /// The links that Git confirmed. Copies of this row share them.
    #[serde(skip)]
    pub confirmed: Arc<Mutex<Option<Links>>>,
}

/// The files that Git follows between a worktree and its repository.
type Links = [Vec<u8>; 4];

fn links(root: &Path, path: &Path) -> Option<Links> {
    let read = |file: &Path| {
        let meta = fs::symlink_metadata(file).ok()?;
        (meta.is_file() && meta.len() < 8192).then(|| fs::read(file).ok()).flatten()
    };
    let own = read(&path.join(".git"))?;
    let entry = path.join(std::str::from_utf8(&own).ok()?.strip_prefix("gitdir: ")?.trim_end());
    let repository = root.join(".git");
    let main = if repository.is_dir() {
        repository.canonicalize().ok()?.into_os_string().into_encoded_bytes()
    } else {
        read(&repository)?
    };
    Some([read(&entry.join("gitdir"))?, read(&entry.join("commondir"))?, own, main])
}

pub(super) const UNAVAILABLE: &str = "Workspace unavailable. Refresh the shared projects.";

fn display(path: &Path) -> Result<String, String> {
    crate::files::display_path(path).into_os_string().into_string().map_err(|_| UNAVAILABLE.into())
}

impl Workspace {
    pub fn validate(&self, root: &Path) -> Result<String, String> {
        if self.retired { return Err(UNAVAILABLE.into()); }
        if canonical(root).as_deref() != Some(root) || canonical(&self.path).as_ref() != Some(&self.path) {
            return Err(UNAVAILABLE.into());
        }
        let path = display(&self.path)?;
        if self.managed {
            // Asking Git takes a third of a second, and every request comes through here. While the
            // links are the ones that Git confirmed, its answer is the same.
            let links = links(root, &self.path);
            let mut confirmed = self.confirmed.lock().map_err(|_| UNAVAILABLE)?;
            if links.is_none() || *confirmed != links {
                *confirmed = None;
                worktrees::chat_directory(&display(root)?, &path).map_err(|_| UNAVAILABLE)?;
                *confirmed = links;
            }
        } else if root != self.path {
            return Err(UNAVAILABLE.into());
        }
        Ok(path)
    }
}

fn registry(directory: &Path, project: Uuid) -> PathBuf {
    directory.join(format!("worktrees-{project}.json"))
}

/// Adds a project and the worktrees that its agents made. A missing folder, such as one on a
/// drive that is not connected, is left out without affecting the others.
pub(super) fn load(directory: &Path, spaces: &mut Vec<Workspace>, project: Uuid, path: &Path) {
    if canonical(path).as_deref() != Some(path) { return; }
    let main = spaces.len();
    let git = path.join(".git").try_exists().unwrap_or(true);
    spaces.push(Workspace { identity: Identity { id: project, project }, path: path.to_owned(), main, name: "Main".into(),
        git, managed: false, retired: false, confirmed: Arc::default() });
    let saved: Vec<Workspace> = fs::read(registry(directory, project)).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    for mut row in saved.into_iter().filter(|_| git) {
        row.main = main;
        if row.managed && row.identity.project == project && row.validate(path).is_ok() {
            spaces.push(row);
        }
    }
}

impl Share {
    /// What an agent may do here for a device with this access. Some providers edit without asking,
    /// so a folder that the device may not change has to be read-only from the start.
    pub(super) fn mode(&self, index: usize, access: Access) -> &'static str {
        let writable = self.spaces.lock().ok().is_some_and(|spaces| {
            spaces.get(index).is_some_and(|s| s.managed
                || (access >= Access::Full && !s.git && !s.path.join(".git").try_exists().unwrap_or(true)))
        });
        if writable { "edit-project-ask" } else { "read-project-strict" }
    }

    pub(super) fn folder(&self, id: Uuid) -> Result<PathBuf, String> {
        let index = self.spaces.lock().map_err(|_| UNAVAILABLE)?.iter()
            .position(|s| s.identity.id == id && !s.retired).ok_or(UNAVAILABLE)?;
        self.root(index).map(PathBuf::from)
    }

    pub(super) fn chat_workspace(&self, index: usize, expected: Option<Uuid>) -> Result<usize, String> {
        let root = self.root(index)?;
        let space = self.spaces.lock().map_err(|_| UNAVAILABLE)?[index].clone();
        let main = space.path.clone();
        if expected.is_some_and(|id| id != space.identity.id) { return Err(UNAVAILABLE.into()); }
        if space.managed || !space.git { return Ok(index); }
        // Never fall back to running an editing agent in Main after a Git error.
        let id = Uuid::new_v4();
        let name = format!("agent-{}", &id.to_string()[..12]);
        let target = worktrees::create(&root, ".", &name, &name, Some("HEAD".into()))?;
        let project = space.identity.project;
        let row = Workspace {
            identity: Identity { id, project }, path: canonical(Path::new(&target)).ok_or(UNAVAILABLE)?,
            main: index, name, git: true, managed: true, retired: false, confirmed: Arc::default(),
        };
        row.validate(&main)?;
        let mut spaces = self.spaces.lock().map_err(|_| UNAVAILABLE)?;
        let rows: Vec<_> = spaces.iter().filter(|s| s.managed && !s.retired && s.identity.project == project)
            .chain(std::iter::once(&row)).collect();
        let bytes = serde_json::to_vec(&rows).map_err(|_| UNAVAILABLE)?;
        crate::fs_edit::atomic_write(&registry(&self.directory, project), &bytes)?;
        spaces.push(row);
        Ok(spaces.len() - 1)
    }

    pub(super) fn retire(&self, space: &Workspace, head: &str) -> Result<(), String> {
        self.processes.require_idle(space.identity.id)?;
        self.watches.forget(space.identity.id);
        let main = self.root(space.main)?;
        let mut spaces = self.spaces.lock().map_err(|_| UNAVAILABLE)?;
        let project = space.identity.project;
        let slot = spaces.iter_mut().find(|s| s.identity.id == space.identity.id && s.managed && !s.retired)
            .ok_or(UNAVAILABLE)?;
        worktrees::discard_managed(&main, &slot.path, &slot.name, head)?;
        slot.retired = true;
        let rows: Vec<_> = spaces.iter().filter(|s| s.managed && !s.retired && s.identity.project == project).collect();
        let bytes = serde_json::to_vec(&rows).map_err(|_| UNAVAILABLE)?;
        crate::fs_edit::atomic_write(&registry(&self.directory, project), &bytes)
    }
}

#[test]
fn a_worktree_is_checked_again_when_its_links_change() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().canonicalize().unwrap();
    let repository = |name: &str| {
        let root = home.join(name);
        fs::create_dir(&root).unwrap();
        for args in [&["init", "-q"][..], &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]] {
            crate::git::command::git(&root, args).unwrap();
        }
        let path = worktrees::create(&display(&root).unwrap(), ".", "agent-1", "agent-1", Some("HEAD".into())).unwrap();
        (root, Path::new(&path).canonicalize().unwrap())
    };
    let ((root, path), (_, other)) = (repository("project"), repository("other"));
    let id = Uuid::new_v4();
    let space = Workspace { identity: Identity { id, project: id }, path: path.clone(), main: 0, name: "agent-1".into(),
        git: true, managed: true, retired: false, confirmed: Arc::default() };
    assert!(space.clone().validate(&root).is_ok());
    assert_eq!(*space.confirmed.lock().unwrap(), links(&root, &path), "the row remembers what its copy confirmed");
    assert!(space.confirmed.lock().unwrap().is_some() && space.validate(&root).is_ok());

    // The folder now claims to belong to another repository.
    let own = fs::read(path.join(".git")).unwrap();
    fs::write(path.join(".git"), fs::read(other.join(".git")).unwrap()).unwrap();
    assert!(space.validate(&root).is_err() && space.confirmed.lock().unwrap().is_none());
    fs::write(path.join(".git"), own).unwrap();
    assert!(space.validate(&root).is_ok());

    // The repository no longer knows the worktree, but its folder is still there.
    let entry = root.join(".git/worktrees/agent-1");
    fs::rename(&entry, home.join("forgotten")).unwrap();
    assert!(space.validate(&root).is_err());
    fs::rename(home.join("forgotten"), &entry).unwrap();
    assert!(space.validate(&root).is_ok());
    crate::git::command::git(&root, &["worktree", "remove", "--force", &display(&path).unwrap()]).unwrap();
    assert!(space.validate(&root).is_err());
}
