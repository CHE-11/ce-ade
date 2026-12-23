//! Native file grants. These are deliberately internal, never IPC arguments.
use super::paseo_files::{PolicyVersion, Snapshot, Target, policy_version};
use super::{AppHandle, PromptRequest, prompt_stop, protection, runtime::RuntimeId};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

static GENERATION: AtomicU64 = AtomicU64::new(0);
static COMMIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
const DENIED: &str = "Paseo file access denied or expired.";

// Serialize local policy invalidation with publication, without opening the
// portable settings store during a file operation.
pub(crate) fn invalidate() {
    let _guard = COMMIT.lock().unwrap_or_else(|e| e.into_inner());
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

pub(super) struct Scope<'a> {
    request: &'a PromptRequest,
    roots: Vec<(PathBuf, bool)>,
    generation: u64,
    policy: Vec<(PathBuf, Option<PolicyVersion>)>,
    revoked: std::sync::atomic::AtomicBool,
}

fn editable(mode: &str) -> bool {
    matches!(mode, "edit-project-ask" | "full-access")
}

impl<'a> Scope<'a> {
    pub(super) fn bind(app: &AppHandle, req: &'a PromptRequest) -> Result<Self, String> {
        crate::app_settings::with_paseo_settings(app, |paths, load| {
            let mut policy = Vec::new();
            let mut pins = Vec::new();
            for (index, path) in paths.into_iter().enumerate() {
                let version = policy_version(&path, true)
                    .map_err(|_| DENIED)?
                    .map(|(v, file)| {
                        pins.push(file);
                        v
                    });
                // The portable file must exist and no profile update may be pending.
                if (index == 0 && version.is_none()) || (index == 3 && version.is_some()) {
                    return Err(DENIED.into());
                }
                policy.push((path, version));
            }
            let settings = load()?;
            let mut scope = Self::from_settings(
                req,
                GENERATION.load(Ordering::SeqCst),
                &settings.agents.permission_mode,
                &settings.projects,
            )?;
            scope.policy = policy;
            scope.check_policy(false)?;
            Ok(scope)
        })
        .map_err(|_| DENIED.to_owned())
    }

    fn from_settings(
        req: &'a PromptRequest,
        generation: u64,
        mode: &str,
        projects: &[crate::app_settings::Project],
    ) -> Result<Self, String> {
        if req.runtime != RuntimeId::Paseo
            || req.agent != "codex"
            || req.session.is_empty()
            || req.turn_id.is_empty()
            || req.policy_override.is_some()
            || !matches!(
                req.permission_mode.as_str(),
                "read-project-strict" | "edit-project-ask" | "full-access"
            )
        {
            return Err(DENIED.into());
        }
        if !matches!(
            mode,
            "read-project-strict" | "edit-project-ask" | "full-access"
        ) {
            return Err(DENIED.into());
        }
        let edit = editable(mode)
            && editable(&req.permission_mode)
            && !matches!(req.work_mode.as_deref(), Some("ask" | "plan" | "simple"));
        let mut roots = Vec::new();
        let mut canonical: Vec<PathBuf> = Vec::new();
        let mut add = |path: &str, id: Option<&str>, allow: bool| -> Result<(), String> {
            let root = Path::new(path);
            if !root.is_absolute()
                || crate::all_projects::is_workspace_root(path)
                || !projects
                    .iter()
                    .any(|p| p.local_path && p.path == path && id.is_none_or(|id| p.id == id))
                || protection::sensitive(root)
            {
                return Err(DENIED.into());
            }
            let real = root.canonicalize().map_err(|_| DENIED)?;
            let key = PathBuf::from(real.to_str().ok_or(DENIED)?.to_uppercase());
            if !real.is_dir()
                || canonical
                    .iter()
                    .any(|p| key.starts_with(p) || p.starts_with(&key))
            {
                return Err(DENIED.into());
            }
            canonical.push(key);
            roots.push((root.to_owned(), edit && allow));
            Ok(())
        };
        add(&req.project, None, true)?;
        for project in &req.additional_projects {
            add(&project.path, Some(&project.id), !project.read_only())?;
        }
        Ok(Self {
            request: req,
            roots,
            generation,
            policy: Vec::new(),
            revoked: false.into(),
        })
    }

    fn check_policy(&self, pin: bool) -> Result<Vec<std::fs::File>, String> {
        if self.revoked.load(Ordering::SeqCst) {
            return Err(DENIED.into());
        }
        let mut pinned = Vec::new();
        for (path, expected) in &self.policy {
            match (policy_version(path, pin), expected) {
                (Ok(Some((version, file))), Some(old)) if &version == old => pinned.push(file),
                (Ok(None), None) => (),
                _ => {
                    self.revoked.store(true, Ordering::SeqCst);
                    return Err(DENIED.into());
                }
            }
        }
        Ok(pinned)
    }

    pub(super) fn active(&self) -> bool {
        self.generation == GENERATION.load(Ordering::SeqCst)
            && prompt_stop::owns_live_turn(self.request)
            && self.check_policy(false).is_ok()
    }

    pub(super) fn owner(&self) -> &'a PromptRequest {
        self.request
    }

    #[cfg(test)]
    pub(super) fn for_test(
        req: &'a PromptRequest,
        mode: &str,
        projects: &[crate::app_settings::Project],
    ) -> Result<Self, String> {
        Self::from_settings(req, GENERATION.load(Ordering::SeqCst), mode, projects)
    }

    // The host chooses a root index and a logical name, never an absolute
    // provider path. Hold the directory handles until the grant is consumed.
    pub(super) fn select(
        &self,
        index: usize,
        name: &str,
        create: bool,
    ) -> Result<Selection<'_>, String> {
        let (root, edit) = self.roots.get(index).ok_or(DENIED)?;
        if !self.active() || (create && !edit) || protection::sensitive(Path::new(name)) {
            return Err(DENIED.into());
        }
        let target = Target::resolve(root, name).map_err(|_| DENIED)?;
        if crate::agent_ignore::is_blocked(root, name, false) {
            return Err(DENIED.into());
        }
        let before = if create {
            None
        } else {
            Some(target.snapshot().map_err(|_| DENIED)?)
        };
        if !self.active() {
            return Err(DENIED.into());
        }
        Ok(Selection {
            scope: self,
            index,
            name: name.into(),
            target,
            before,
        })
    }
}

pub(super) struct Selection<'a> {
    scope: &'a Scope<'a>,
    index: usize,
    name: String,
    target: Target,
    before: Option<Snapshot>,
}

impl<'a> Selection<'a> {
    pub(super) fn text(&self) -> Option<&str> {
        self.scope
            .active()
            .then(|| self.before.as_ref().map(|s| s.text.as_str()))
            .flatten()
    }

    pub(super) fn propose(self, replacement: String) -> Result<Proposal<'a>, String> {
        if !self.scope.active() || !self.scope.roots[self.index].1 {
            return Err(DENIED.into());
        }
        Ok(Proposal {
            selected: self,
            replacement,
            expires: Instant::now() + Duration::from_secs(120),
        })
    }
}

pub(super) struct Proposal<'a> {
    selected: Selection<'a>,
    replacement: String,
    expires: Instant,
}

impl Proposal<'_> {
    // A decision consumes the entire proposal, including the exact replacement.
    pub(super) fn decide(self, owner: &PromptRequest, approved: bool) -> Result<(), String> {
        let Selection {
            scope,
            index,
            name,
            target,
            before,
        } = self.selected;
        if !approved || !std::ptr::eq(owner, scope.request) {
            return Err(DENIED.into());
        }
        // Match the lock order used by settings saves. Never hold either
        // lock while waiting for an interactive permission decision.
        let publish = || {
            let _guard = COMMIT.lock().map_err(|_| DENIED)?;
            let _pins = scope.check_policy(true)?;
            let current = || {
                scope.active()
                    && Instant::now() < self.expires
                    && !crate::agent_ignore::is_blocked(&scope.roots[index].0, &name, false)
            };
            target
                .commit(before.as_ref(), &self.replacement, current)
                .map_err(|_| DENIED.into())
        };
        #[cfg(test)]
        if scope.policy.is_empty() {
            return publish();
        }
        crate::app_settings::with_settings_lock(publish).map_err(|_| DENIED.into())
    }
}
