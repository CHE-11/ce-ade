use std::path::{Path, PathBuf};

use serde_json::json;

pub fn root() -> PathBuf {
    crate::app_settings::state_folder().join("all-projects")
}

pub fn is_root(path: &str) -> bool {
    match (Path::new(path).canonicalize(), root().canonicalize()) {
        (Ok(path), Ok(root)) => path == root,
        _ => false,
    }
}

pub fn sync(projects: Vec<String>) -> Result<String, String> {
    let root = root();
    std::fs::create_dir_all(&root)
        .map_err(|error| format!("Could not create All Projects workspace: {error}"))?;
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
    refresh_rules()?;
    Ok(root.display().to_string())
}

pub fn roots() -> Vec<PathBuf> {
    let Ok(manifest) = std::fs::read(root().join("projects.json")) else {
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

pub fn refresh_rules() -> Result<(), String> {
    let root = root();
    let projects = roots();
    let mut rules = String::from(
        "This workspace contains independent project roots. Use their absolute paths when reading or changing files. Apply each project's rules and ignore patterns only to that project. The roots can change between turns.\n\n",
    );
    for project in &projects {
        rules.push_str(&format!("- {}\n", project.display()));
    }
    for project in &projects {
        let own_rules = crate::agent_rules::read_rules(project);
        if !own_rules.is_empty() {
            rules.push_str(&format!(
                "\nRules for {}:\n{own_rules}\n",
                project.display()
            ));
        }
        let ignored = project.join(".ce-ade").join(".agentignore");
        if let Ok(lines) = std::fs::read_to_string(ignored) {
            let lines: Vec<&str> = lines
                .lines()
                .filter(|line| !line.trim().is_empty() && !line.trim().starts_with('#'))
                .take(200)
                .collect();
            if !lines.is_empty() {
                rules.push_str(&format!("\nDo not read, search, list, edit, or reveal paths matching these ignore patterns under {}:\n{}\n", project.display(), lines.join("\n")));
            }
        }
    }
    let rules_dir = root.join(".ce-ade");
    std::fs::create_dir_all(&rules_dir).map_err(|error| error.to_string())?;
    crate::fs_edit::atomic_write(&rules_dir.join("rules.md"), rules.as_bytes())?;
    Ok(())
}

pub fn project_for(path: &str) -> Option<(PathBuf, String)> {
    let full = Path::new(path).canonicalize().ok()?;
    for root in roots() {
        if let Ok(relative) = full.strip_prefix(&root) {
            return Some((root, relative.to_string_lossy().replace('\\', "/")));
        }
    }
    None
}
