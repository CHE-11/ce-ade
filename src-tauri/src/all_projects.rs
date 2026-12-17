use std::path::{Path, PathBuf};

use serde_json::json;

pub fn root() -> PathBuf {
    crate::app_settings::state_folder().join("all-projects")
}

fn group_root(id: &str) -> Option<PathBuf> {
    if id.is_empty() || id.len() > 120 || !id.chars().all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_') {
        return None;
    }
    Some(crate::app_settings::state_folder().join("project-groups").join(id))
}

fn workspace_root(path: &str) -> Option<PathBuf> {
    let path = Path::new(path).canonicalize().ok()?;
    if root().canonicalize().ok().as_ref() == Some(&path) {
        return Some(path);
    }
    let groups = crate::app_settings::state_folder().join("project-groups").canonicalize().ok()?;
    let parent = path.parent()?;
    (parent == groups && group_root(path.file_name()?.to_str()?).is_some()).then_some(path)
}

pub fn is_workspace_root(path: &str) -> bool {
    workspace_root(path).is_some()
}

pub fn sync(projects: Vec<String>) -> Result<String, String> {
    sync_at(root(), projects)
}

pub fn sync_group(id: &str, projects: Vec<String>) -> Result<String, String> {
    let root = group_root(id).ok_or("Invalid project group id")?;
    sync_at(root, projects)
}

fn sync_at(root: PathBuf, projects: Vec<String>) -> Result<String, String> {
    std::fs::create_dir_all(&root)
        .map_err(|error| format!("Could not create project workspace: {error}"))?;
    let mut paths = Vec::new();
    for project in projects {
        let path = Path::new(&project);
        // The project list is shared across computers. Skip a folder this one does not have.
        if !path.is_dir() {
            continue;
        }
        let path = path
            .canonicalize()
            .map_err(|error| format!("Could not open project {project}: {error}"))?;
        if !path.is_dir() {
            continue;
        }
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    let listed: Vec<String> = paths
        .iter()
        .map(|path| path.display().to_string())
        .collect();
    let manifest = serde_json::to_vec_pretty(&json!({ "projects": listed }))
        .map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(&root.join("projects.json"), &manifest)?;
    refresh_rules_at(&root)?;
    Ok(root.display().to_string())
}

pub fn workspace_roots(path: &str) -> Vec<PathBuf> {
    workspace_root(path).map(|root| roots_at(&root)).unwrap_or_default()
}

fn roots_at(root: &Path) -> Vec<PathBuf> {
    let Ok(manifest) = std::fs::read(root.join("projects.json")) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&manifest) else {
        return Vec::new();
    };
    value
        .get("projects")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.as_str().map(PathBuf::from))
        .collect()
}

pub fn refresh_workspace_rules(path: &str) -> Result<(), String> {
    let root = workspace_root(path).ok_or("Invalid workspace path")?;
    refresh_rules_at(&root)
}

/// Keep canonical paths for filesystem checks. In Markdown, a bare backslash
/// before an underscore would disappear from the rendered project name.
pub(crate) fn prompt_path(project: &Path) -> String {
    let path = crate::files::display_path(project);
    let text = path.to_string_lossy();
    let mut fence = String::from("`");
    while text.contains(&fence) {
        fence.push('`');
    }
    if text.ends_with('`') || text.starts_with('`') {
        format!("{fence} {text} {fence}")
    } else {
        format!("{fence}{text}{fence}")
    }
}

fn refresh_rules_at(root: &Path) -> Result<(), String> {
    let projects = roots_at(root);
    let labels: Vec<_> = projects.iter().map(|project| prompt_path(project)).collect();
    let mut rules = String::from(
        "This workspace contains independent project roots. Use their absolute paths when reading or changing files. Apply each project's rules and ignore patterns only to that project. The roots can change between turns.\n\n",
    );
    for label in &labels {
        rules.push_str(&format!("- {label}\n"));
    }
    for (project, label) in projects.iter().zip(labels) {
        let own_rules = crate::agent_rules::read_rules(project);
        if !own_rules.is_empty() {
            rules.push_str(&format!("\nRules for {label}:\n{own_rules}\n"));
        }
        let ignored = project.join(crate::agent_ignore::RULES);
        if let Ok(lines) = std::fs::read_to_string(ignored) {
            let lines: Vec<&str> = lines
                .lines()
                .filter(|line| {
                    let trimmed = line.trim();
                    !trimmed.is_empty() && !trimmed.starts_with('#') && !trimmed.starts_with('!')
                })
                .take(200)
                .collect();
            if !lines.is_empty() {
                rules.push_str(&format!(
                    "\nDo not read, search, list, edit, or reveal paths matching these {} patterns under {label}:\n{}\n",
                    crate::agent_ignore::RULES,
                    lines.join("\n")
                ));
            }
        }
    }
    let rules_dir = root.join(".ce-ade").join("rules");
    std::fs::create_dir_all(&rules_dir).map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(&rules_dir.join("rules.mdc"), rules.as_bytes())?;
    Ok(())
}

pub fn project_for_workspace(workspace: &str, path: &str) -> Option<(PathBuf, String)> {
    let full = Path::new(path).canonicalize().ok()?;
    for root in workspace_roots(workspace) {
        if let Ok(relative) = full.strip_prefix(&root) {
            return Some((root, relative.to_string_lossy().replace('\\', "/")));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn prompt_paths_preserve_windows_separators_and_unc_shares() {
        for (input, expected) in [
            (r"\\?\C:\Repos\_tauri_desktop_apps_\ce-ade", r"`C:\Repos\_tauri_desktop_apps_\ce-ade`"),
            (r"\\?\C:\Repos\_embedded_\_template_", r"`C:\Repos\_embedded_\_template_`"),
            (r"C:\Repos\ce-cms-app", r"`C:\Repos\ce-cms-app`"),
            (r"\\?\UNC\server\share\_tools_\app", r"`\\server\share\_tools_\app`"),
            ("/work/my `project`", "`` /work/my `project` ``"),
        ] {
            assert_eq!(prompt_path(Path::new(input)), expected);
        }
    }

    #[test]
    fn generated_rules_use_the_same_literal_root_in_every_section() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target")
            .join(format!("workspace-rules-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let project = dir.join("Repos").join("_tools_").join("example");
        let config = project.join(".ce-ade");
        let ignore_dir = config.join("ignore");
        let rules_dir = config.join("rules");
        fs::create_dir_all(&ignore_dir).unwrap();
        fs::create_dir_all(&rules_dir).unwrap();
        fs::write(rules_dir.join("rules.mdc"), "Keep these rules.").unwrap();
        fs::write(config.join(".agentignore"), "legacy-dot/\n").unwrap();
        fs::write(config.join(".agent_ignore"), "legacy-underscore/\n").unwrap();
        fs::write(ignore_dir.join("agent.ignore"), "secrets/\n!public/\n").unwrap();
        let workspace = dir.join("all-projects");
        sync_at(workspace.clone(), vec![project.display().to_string()]).unwrap();
        let canonical = project.canonicalize().unwrap();
        let roots = roots_at(&workspace);
        let prompt = crate::agent_rules::prepend(&workspace, "Hello");
        fs::remove_dir_all(dir).unwrap();

        assert_eq!(roots, [canonical.clone()]);
        let label = format!("`{}`", crate::files::display_path(&canonical).display());
        assert!(prompt.contains(&format!("- {label}\n")));
        assert!(prompt.contains(&format!("Rules for {label}:\n--- rules/rules.mdc ---\nKeep these rules.")));
        assert!(prompt.contains(&format!("matching these {} patterns under {label}:\nsecrets/\n", crate::agent_ignore::RULES)));
        assert!(!prompt.contains("!public/"));
        assert!(!prompt.contains("legacy-dot/"));
        assert!(!prompt.contains("legacy-underscore/"));
        assert!(!prompt.contains(r"\\?\"));
    }
}
