use super::*;
use std::path::{Path, PathBuf};

pub(super) fn identity(path: &str) -> Result<PathBuf, String> {
    let dir = Path::new(path);
    if !dir.is_absolute() || !dir.is_dir() || crate::all_projects::is_workspace_root(path) {
        return Err(format!("Choose an existing local folder: {path}"));
    }
    dir.canonicalize().map_err(|e| format!("{path}: {e}"))
}

pub(super) fn check(app: &AppHandle, target: &Target) -> Result<PathBuf, String> {
    if let Some(id) = &target.project_id {
        if !crate::app_settings::app_settings(app)?
            .projects
            .iter()
            .any(|p| p.local_path && &p.id == id && p.path == target.path)
        {
            return Err(format!("Project moved or unavailable: {}", target.path));
        }
    }
    identity(&target.path)
}

pub(super) fn register(
    roots: &mut BTreeMap<String, PathBuf>,
    path: &str,
    real: PathBuf,
) -> Result<(), String> {
    if let Some(old) = roots.get(path) {
        if *old != real {
            return Err(format!("Folder changed: {path}"));
        }
        return Ok(());
    }
    if roots
        .values()
        .any(|p| p.starts_with(&real) || real.starts_with(p))
    {
        return Err(format!("Choose distinct, non-overlapping folders: {path}"));
    }
    roots.insert(path.into(), real);
    Ok(())
}

pub(super) fn validate(app: &AppHandle, run: &mut Run) -> Result<(), String> {
    let mut ids = HashSet::new();
    let selected = |path: &str| {
        run.config
            .goals
            .iter()
            .any(|g| g.targets.iter().any(|t| t.path == path))
    };
    if run.roots.keys().any(|path| !selected(path)) || run.tasks.iter().any(|t| !selected(&t.path))
    {
        return Err("The saved plan includes an unselected folder.".into());
    }
    if run.config.goals.is_empty() {
        return Err("Add a goal.".into());
    }
    for g in &run.config.goals {
        if g.text.trim().is_empty() || g.targets.is_empty() || g.id.is_empty() || !ids.insert(&g.id)
        {
            return Err("Each goal needs a description and folders.".into());
        }
        let mut paths = HashSet::new();
        for t in &g.targets {
            if !paths.insert(&t.path) {
                return Err("Duplicate folder in goal.".into());
            }
            register(&mut run.roots, &t.path, check(app, t)?)?;
        }
    }
    Ok(())
}
