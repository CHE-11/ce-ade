//! Exercise the prompt gate without loading the desktop library on Windows.
use serde_json::{Value, json};
use std::path::Path;

#[allow(dead_code)]
#[path = "../src/agent_ignore.rs"]
mod agent_ignore;
#[allow(dead_code)]
#[path = "../src/ignore_files.rs"]
mod ignore_files;

#[path = "../src/agents/protection.rs"]
mod protection;

// Isolate the gate from app settings, provider discovery and desktop state.
mod app_settings {
    pub fn normalize_permission_mode(mode: &str) -> String { mode.to_owned() }
}
mod agent_permissions {
    pub fn is_builtin_question_tool(_: Option<&serde_json::Value>, _: &str) -> bool { false }
    pub fn is_readonly_inspect_tool(_: Option<&serde_json::Value>) -> bool { false }
}
struct Project { path: String }
impl Project {
    fn read_only(&self) -> bool { true }
}
struct ModeSpec { permission: Option<String> }
#[derive(Default)]
struct PromptRequest {
    mode_spec: Option<ModeSpec>,
    permission_mode: String,
    work_mode: Option<String>,
    policy_override: Option<String>,
    policy_json: String,
    attachments: Vec<Project>,
    additional_projects: Vec<Project>,
    agent: String,
    project: String,
    worktree: Option<String>,
}
impl PromptRequest {
    fn cwd(&self) -> &str {
        self.worktree.as_deref().unwrap_or(&self.project)
    }
}
fn project_rg(_: &PromptRequest, _: &Value) -> bool { false }
fn single_file_path(call: &Value) -> Option<&str> { call["rawInput"]["path"].as_str() }
fn in_project(req: &PromptRequest, path: &Path, write: bool) -> bool {
    protection::destination(path, write).unwrap().starts_with(Path::new(&req.project).canonicalize().unwrap())
}

#[test]
fn agent_ignore_migration_preserves_protected_paths() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let hidden = root.join("internal.txt");
    let visible = root.join("public.txt");
    std::fs::create_dir_all(root.join(".ce-ade")).unwrap();
    std::fs::write(root.join(".ce-ade/.agent_ignore"), "internal.txt\n").unwrap();
    std::fs::write(&hidden, "hidden").unwrap();
    std::fs::write(&visible, "visible").unwrap();
    assert!(!protection::readable_tree(&root, &hidden));
    ignore_files::migrate(&root);
    assert!(root.join(".ce-ade/ignore/.agentignore").is_file());
    assert!(!protection::readable_tree(&root, &hidden));
    assert!(protection::readable_tree(&root, &visible));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn mediated_calls_respect_the_mode_before_execution() {
    for mode in ["read-project-strict", "edit-project-ask", "policy", "full-access"] {
        let mut req = PromptRequest {
            project: env!("CARGO_MANIFEST_DIR").into(),
            permission_mode: mode.into(),
            policy_json: json!({"autoApprove":["execute"], "defaultAction":"approve"}).to_string(),
            ..Default::default()
        };
        protection::prepare(&mut req).unwrap();
        if mode == "policy" {
            assert!(!req.policy_json.contains("autoApprove"));
        }
        let blocked = |call| protection::block(&req, Some(&call)).is_some();
        for command in ["npm install", "printenv", "cmd /c set", "op read", "sh script", "Get-ChildItem Env:"] {
            let call = json!({"kind":"execute","rawInput":{"command":command}});
            assert_eq!(blocked(call), mode != "full-access");
        }
        assert!(!blocked(json!({"kind":"read","rawInput":{"path":"Cargo.toml"}})));
        assert!(!blocked(json!({"kind":"read","rawInput":{"path":"missing-plan-skill/SKILL.md"}})));
        assert_eq!(blocked(json!({"kind":"write","rawInput":{"path":"new-file"}})), mode == "read-project-strict");
        assert_eq!(blocked(json!({"kind":"write","rawInput":{"path":".env.local"}})), mode != "full-access");
        req.work_mode = Some("plan".into());
        protection::prepare(&mut req).unwrap();
        assert_eq!(req.permission_mode, "read-project-strict");
    }
}

#[test]
fn invalid_policy_and_read_only_included_project() {
    let mut req = PromptRequest {
        project: env!("CARGO_MANIFEST_DIR").into(),
        permission_mode: "policy".into(),
        additional_projects: vec![Project { path: env!("CARGO_MANIFEST_DIR").into() }],
        ..Default::default()
    };
    assert!(protection::prepare(&mut req).is_err());
    req.policy_json = json!({"defaultAction":"approve"}).to_string();
    protection::prepare(&mut req).unwrap();
    let call = json!({"kind":"write","rawInput":{"path":"new-file","content":"fixture value"}});
    let event = protection::block(&req, Some(&call)).unwrap();
    assert_eq!(event["category"], "scope");
    assert!(!event.to_string().contains("fixture value"));
}
