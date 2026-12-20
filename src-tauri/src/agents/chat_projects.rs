use super::{AppHandle, Path, PromptRequest};
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Access {
    Read,
    Edit,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ChatProject {
    id: String,
    pub(super) path: String,
    access: Access,
}

pub(super) fn read_only_edit(request: &PromptRequest, call: &serde_json::Value) -> bool {
    if !matches!(call["kind"].as_str(), Some("write" | "edit")) {
        return false;
    }
    ["path", "filePath", "file_path", "directory"].iter().any(|key| {
        call["rawInput"][*key].as_str().is_some_and(|path| {
            let target = Path::new(&request.project).join(path);
            request.additional_projects.iter().any(|row| row.read_only() && target.starts_with(&row.path))
        })
    })
}

impl ChatProject {
    pub(super) fn read_only(&self) -> bool {
        matches!(self.access, Access::Read)
    }

    pub(super) fn allows(&self, target: &Path, write: bool) -> bool {
        let root = Path::new(&self.path);
        if (write && !matches!(self.access, Access::Edit)) || !target.starts_with(root) {
            return false;
        }
        let (Ok(base), Ok(file)) = (root.canonicalize(), target.canonicalize()) else {
            return false;
        };
        file.strip_prefix(base).is_ok_and(|path| {
            !crate::agent_ignore::is_blocked(root, &path.to_string_lossy(), file.is_dir())
        })
    }
}

pub(super) fn instructions(app: &AppHandle, request: &PromptRequest) -> Result<String, String> {
    if request.additional_projects.is_empty() {
        return Ok(String::new());
    }
    if super::freehand::is(&request.agent) || crate::all_projects::is_workspace_root(&request.project) {
        return Err("Use a local agent chat in one primary project for additional projects.".into());
    }
    let projects = crate::app_settings::app_settings(app)?.projects;
    let mut roots = vec![Path::new(&request.project).canonicalize().map_err(|e| e.to_string())?];
    let mut body = String::from("\nThis chat also includes the following local projects. Extend the primary project's security mode to these exact roots, capped by each access below. Read means no edits. Edit never overrides a read-only mode. Use absolute file paths and set the working directory per command. Request tool approval if the provider requires it. Tasks MCP belongs to the primary project only. Apply each project's rules only within its own directory.\n");
    for row in &request.additional_projects {
        let root = Path::new(&row.path);
        if !projects.iter().any(|p| p.local_path && p.id == row.id && p.path == row.path)
            || !root.is_absolute() || !root.is_dir() || crate::all_projects::is_workspace_root(&row.path)
        {
            return Err(format!("Project unavailable or moved. Remove and re-add {} in the chat project picker.", row.path));
        }
        let resolved = root.canonicalize().map_err(|e| e.to_string())?;
        if roots.iter().any(|p| resolved.starts_with(p) || p.starts_with(&resolved)) {
            return Err("Choose non-overlapping project folders so each has a distinct permission boundary.".into());
        }
        roots.push(resolved);
        let access = match row.access {
            Access::Edit if !matches!(request.permission_mode.as_str(), "read-project-strict" | "deny-all" | "read-project-ask" | "approve-reads") => "Edit",
            _ => "Read",
        };
        body.push_str(&format!("\nProject root ({access}): {}\n", row.path));
        let tasks = crate::project_ade::all_tasks(&row.path).unwrap_or_default();
        if !tasks.is_empty() {
            body.push_str(&format!("Local task names: {}\n", tasks.into_iter().map(|t| t.name).collect::<Vec<_>>().join(", ")));
        }
        let paths = request.rule_paths.iter().filter(|p| Path::new(p).is_absolute()).cloned().collect::<Vec<_>>();
        let (rules, _) = crate::agent_rules::prepend(root, "", &paths);
        body.push_str(&crate::agent_ignore::wrap_prompt(root, &rules));
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn access_is_explicit_and_scoped() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/agents");
        let mut project: ChatProject = serde_json::from_value(serde_json::json!({
            "id":"example", "path":dir, "access":"read"
        })).unwrap();
        let file = dir.join("chat_projects.rs");
        assert!(project.allows(&file, false));
        assert!(!project.allows(&file, true));
        project.access = Access::Edit;
        assert!(project.allows(&file, true));
        assert!(!project.allows(&dir.join("../agents.rs"), true));
        assert!(serde_json::from_str::<ChatProject>(r#"{"id":"x","path":"x","access":"all"}"#).is_err());
    }
}
