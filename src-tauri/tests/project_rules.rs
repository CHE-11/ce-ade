//! Run the rule engine without loading the native desktop runtime.
#[path = "../src/agent_rules.rs"]
mod agent_rules;

// These fixtures use ordinary project paths, never synthetic workspaces or
// Windows extended-length paths.
mod files {
    pub fn display_path(path: &std::path::Path) -> std::path::PathBuf {
        path.to_owned()
    }
}

mod all_projects {
    pub fn is_workspace_root(_: &str) -> bool {
        false
    }

    pub fn workspace_rules(_: &std::path::Path, _: &[String]) -> String {
        unreachable!()
    }
}
