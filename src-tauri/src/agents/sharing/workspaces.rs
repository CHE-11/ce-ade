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
    pub main: usize,
    pub name: String,
    pub git: bool,
    pub managed: bool,
    // Keep the slot while other turns still reference higher indices.
    #[serde(skip)]
    pub retired: bool,
}

const UNAVAILABLE: &str = "Workspace unavailable. Refresh the shared projects.";

fn display(path: &Path) -> Result<String, String> {
    crate::files::display_path(path).into_os_string().into_string().map_err(|_| UNAVAILABLE.into())
}

impl Workspace {
    pub fn validate(&self, roots: &[PathBuf]) -> Result<String, String> {
        if self.retired { return Err(UNAVAILABLE.into()); }
        let root = roots.get(self.main).ok_or(UNAVAILABLE)?;
        if canonical(root).as_ref() != Some(root) || canonical(&self.path).as_ref() != Some(&self.path) {
            return Err(UNAVAILABLE.into());
        }
        let path = display(&self.path)?;
        if self.managed {
            worktrees::chat_directory(&display(root)?, &path).map_err(|_| UNAVAILABLE)?;
        } else if root != &self.path {
            return Err(UNAVAILABLE.into());
        }
        Ok(path)
    }
}

fn registry(directory: &Path, project: Uuid) -> PathBuf {
    directory.join(format!("worktrees-{project}.json"))
}

pub(super) fn load(directory: &Path, roots: &[PathBuf], ids: Vec<Identity>, edit: bool) -> Result<Vec<Workspace>, String> {
    if roots.len() != ids.len() { return Err(UNAVAILABLE.into()); }
    let mut spaces = Vec::new();
    let mut managed = Vec::new();
    for (main, (path, identity)) in roots.iter().zip(ids).enumerate() {
        let git = path.join(".git").try_exists().map_err(|_| UNAVAILABLE)?;
        let file = registry(directory, identity.project);
        if edit && git && file.try_exists().map_err(|_| UNAVAILABLE)? {
            let bytes = fs::read(file).map_err(|_| UNAVAILABLE)?;
            let saved: Vec<Workspace> = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
            for mut row in saved {
                row.main = main;
                if row.managed && row.identity.project == identity.project && row.validate(roots).is_ok() {
                    managed.push(row);
                }
            }
        }
        spaces.push(Workspace { identity, path: path.clone(), main, name: "Main".into(), git, managed: false, retired: false });
    }
    spaces.extend(managed);
    Ok(spaces)
}

impl Share {
    pub(super) fn mode(&self, index: usize) -> &'static str {
        let writable = self.edit && self.spaces.lock().ok().is_some_and(|spaces| {
            spaces.get(index).is_some_and(|s| s.managed || (!s.git && !s.path.join(".git").try_exists().unwrap_or(true)))
        });
        if writable { "edit-project-ask" } else { "read-project-strict" }
    }

    pub(super) fn folder(&self, id: Uuid, write: bool) -> Result<PathBuf, String> {
        if self.files == files::Access::None || (write && self.files != files::Access::Write) {
            return Err("File access denied by the host.".into());
        }
        let index = self.spaces.lock().map_err(|_| UNAVAILABLE)?.iter()
            .position(|s| s.identity.id == id).ok_or(UNAVAILABLE)?;
        self.root(index).map(PathBuf::from)
    }

    pub(super) fn chat_workspace(&self, index: usize, expected: Option<Uuid>) -> Result<usize, String> {
        let root = self.root(index)?;
        let space = self.spaces.lock().map_err(|_| UNAVAILABLE)?[index].clone();
        if expected.is_some_and(|id| id != space.identity.id) { return Err(UNAVAILABLE.into()); }
        if !self.edit || space.managed || !space.git { return Ok(index); }
        // Never fall back to running an editing agent in Main after a Git error.
        let id = Uuid::new_v4();
        let name = format!("agent-{}", &id.to_string()[..12]);
        let target = worktrees::create(&root, ".", &name, &name, Some("HEAD".into()))?;
        let project = space.identity.project;
        let row = Workspace {
            identity: Identity { id, project }, path: canonical(Path::new(&target)).ok_or(UNAVAILABLE)?,
            main: index, name, git: true, managed: true, retired: false,
        };
        row.validate(&self.roots)?;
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
