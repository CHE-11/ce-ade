//! The one answer to "may this tool call run?". Every backend sends its approval requests here.
use super::{PromptRequest, Value, project_file_request, protection};
use crate::agent_permissions::{AutoDecision, Memory, decide_from, rule_for};
use crate::app_settings::PermissionRule;

#[derive(Debug)]
pub(super) enum Access {
    Allow,
    /// Carries the notice for the chat when a protection rule blocked the call.
    Deny(Option<Value>),
    /// Wait for the user. The request stays pending until someone answers it.
    Ask(PermissionRule),
}

/// `call` is an ACP tool call. Pass `None` when the provider did not describe the operation.
pub(super) fn decide(memory: &Memory, request: &PromptRequest, call: Option<&Value>, preview: &str) -> Access {
    if let Some(notice) = protection::block(request, call) {
        return Access::Deny(Some(notice));
    }
    if call.is_some_and(crate::agent_permissions::is_readonly_inspect_tool_call) {
        return Access::Allow;
    }
    let remembered = decide_from(memory, &request.project, call, preview);
    if remembered == AutoDecision::Deny {
        return Access::Deny(None);
    }
    // A remembered approval in the home project cannot authorize a different root.
    let trusted = request.permission_mode == "full-access" && request.worktree.is_none()
        && request.additional_projects.is_empty();
    if remembered == AutoDecision::Allow && trusted
        || call.is_some_and(|call| project_file_request(request, call))
    {
        return Access::Allow;
    }
    if matches!(request.permission_mode.as_str(), "read-project-strict" | "deny-all") {
        return Access::Deny(None);
    }
    Access::Ask(rule_for(call, preview))
}

/// A list or search by ce-ade's own project reader, which already skips hidden and protected files.
pub(super) fn decide_listing(memory: &Memory, request: &PromptRequest, call: &Value, verdict: super::policy::Verdict) -> Access {
    use super::policy::Verdict;
    match verdict {
        _ if decide_from(memory, &request.project, Some(call), "") == AutoDecision::Deny => Access::Deny(None),
        Verdict::Deny => Access::Deny(None),
        Verdict::Ask => Access::Ask(rule_for(Some(call), "")),
        Verdict::Allow | Verdict::None => Access::Allow,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::{Path, PathBuf};

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    impl Fixture {
        fn new() -> Self {
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("access-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("project/src")).unwrap();
            fs::create_dir_all(root.join("project-other")).unwrap();
            for file in ["project/src/a.rs", "project/.env", "project-other/b.rs", "secret.txt"] {
                fs::write(root.join(file), "x").unwrap();
            }
            Self(crate::files::display_path(&root.canonicalize().unwrap()))
        }
        fn request(&self, mode: &str) -> PromptRequest {
            let mut request: PromptRequest = serde_json::from_value(json!({
                "turnId": "t", "project": self.0.join("project"), "agent": "codex", "session": "s", "prompt": "p",
                "permissionMode": mode, "policyJson": if mode == "policy" { r#"{"defaultAction":"approve"}"# } else { "" }
            })).unwrap();
            protection::prepare(&mut request).unwrap();
            request
        }
    }

    fn file(kind: &str, path: impl AsRef<Path>) -> Value {
        json!({"kind": kind, "title": "Tool", "rawInput": {"path": path.as_ref()}})
    }
    fn answer(request: &PromptRequest, call: &Value) -> &'static str {
        match decide(&Memory::default(), request, Some(call), "") {
            Access::Allow => "allow",
            Access::Deny(_) => "deny",
            Access::Ask(_) => "ask",
        }
    }

    const LIMITED: [&str; 3] = ["read-project-strict", "edit-project-ask", "policy"];

    // Custom Policy may ask the user about a path outside the project. The others refuse.
    fn assert_contained(mode: &str, request: &PromptRequest, call: &Value) {
        let answer = answer(request, call);
        assert!(answer == "deny" || mode == "policy" && answer == "ask", "{mode} answered {answer}: {call}");
    }

    #[test]
    fn each_mode_allows_only_its_own_work() {
        let dir = Fixture::new();
        let read = file("read", "src/a.rs");
        let write = file("edit", "src/a.rs");
        assert_eq!(answer(&dir.request("read-project-strict"), &read), "allow");
        assert_eq!(answer(&dir.request("read-project-strict"), &write), "deny");
        assert_eq!(answer(&dir.request("edit-project-ask"), &write), "allow");
        assert_eq!(answer(&dir.request("policy"), &write), "ask");
        let skill = dir.0.join("library-skills/plan-mode/SKILL.md");
        fs::create_dir_all(skill.parent().unwrap()).unwrap();
        fs::write(&skill, "plan").unwrap();
        let mut request = dir.request("read-project-strict");
        request.skill_roots = vec![dir.0.join("library-skills").to_string_lossy().into_owned()];
        assert_eq!(answer(&request, &file("read", &skill)), "allow");
        assert_eq!(answer(&request, &file("edit", &skill)), "deny");
        assert_eq!(answer(&dir.request("read-project-strict"), &file("read", &skill)), "deny");
    }

    #[test]
    fn worktree_permissions_follow_the_checkout_and_keep_local_ignores() {
        let dir = Fixture::new();
        let mut req = dir.request("edit-project-ask");
        let linked = dir.0.join("project-other");
        req.worktree = Some(linked.to_string_lossy().into_owned());
        assert_eq!(answer(&req, &file("edit", "b.rs")), "allow");
        assert_eq!(answer(&req, &file("edit", linked.join("b.rs"))), "allow");
        assert_eq!(answer(&req, &file("edit", dir.0.join("project/src/a.rs"))), "deny");
        assert_eq!(answer(&req, &file("read", dir.0.join("project/src/a.rs"))), "deny");
        // Not in the checkout. The read finds nothing, and never the home project's file.
        assert_eq!(answer(&req, &file("read", "src/a.rs")), "allow");
        assert_eq!(answer(&req, &file("edit", "src/a.rs")), "deny");
        let search = json!({"kind": "execute", "rawInput": {"command": "rg test b.rs", "cwd": linked}});
        assert_eq!(answer(&req, &search), "allow");
        req.permission_mode = "read-project-strict".into();
        assert_eq!(answer(&req, &file("edit", "b.rs")), "deny");
        assert_eq!(answer(&req, &file("read", "b.rs")), "allow");
        let rules = Path::new(&req.project).join(crate::agent_ignore::RULES);
        fs::create_dir_all(rules.parent().unwrap()).unwrap();
        fs::write(rules, "b.rs\n").unwrap();
        assert_eq!(answer(&req, &file("read", "b.rs")), "deny");
        assert_eq!(answer(&req, &search), "deny");
    }

    #[test]
    fn no_limited_mode_can_be_escaped() {
        let dir = Fixture::new();
        let outside = [
            PathBuf::from("../secret.txt"),
            PathBuf::from("src/../../secret.txt"),
            dir.0.join("secret.txt"),
            // Shares the project's name as a prefix.
            dir.0.join("project-other/b.rs"),
            PathBuf::from(".env"),
            PathBuf::from(".ENV"),
        ];
        let mut calls: Vec<Value> = outside.iter().flat_map(|p| [file("read", p), file("edit", p), file("write", p)]).collect();
        #[cfg(windows)]
        calls.extend([file("read", ".env::$DATA"), file("read", ".env."), file("write", ".env ")]);
        calls.extend([
            json!({"kind": "execute", "rawInput": {"command": "git push"}}),
            // A command dressed up as a read, and a write with a second hidden target.
            json!({"kind": "read", "rawInput": {"path": "src/a.rs", "command": "del src"}}),
            json!({"kind": "edit", "rawInput": {"path": "src/a.rs", "file_path": "../secret.txt"}}),
            json!({"kind": "edit", "rawInput": {"path": ["src/a.rs", "../secret.txt"]}}),
            json!({"kind": "fetch", "rawInput": {"url": "https://example.invalid"}}),
            json!({"kind": "other", "title": "create_agent", "rawInput": {"prompt": "do it for me"}}),
            json!({"title": "Read file"}),
            json!({}),
        ]);
        for mode in LIMITED {
            let request = dir.request(mode);
            for call in &calls {
                assert_contained(mode, &request, call);
            }
            // Nobody can approve these outside Full Access.
            for call in [file("read", ".env"), json!({"kind": "execute", "rawInput": {"command": "git push"}})] {
                assert_eq!(answer(&request, &call), "deny", "{mode}: {call}");
            }
            assert!(matches!(decide(&Memory::default(), &request, None, "Allow this?"), Access::Deny(_)), "{mode}");
        }
    }

    #[test]
    fn links_cannot_lead_out_of_the_project() {
        let dir = Fixture::new();
        let link = dir.0.join("project").join("link");
        #[cfg(windows)]
        let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(dir.0.join("project-other"))
            .output().is_ok_and(|o| o.status.success());
        #[cfg(not(windows))]
        let made = std::os::unix::fs::symlink(dir.0.join("project-other"), &link).is_ok();
        assert!(made);
        for mode in LIMITED {
            for call in [file("read", "link/b.rs"), file("edit", "link/b.rs"), file("write", "link/new.rs")] {
                assert_contained(mode, &dir.request(mode), &call);
            }
        }
    }

    #[test]
    fn plan_and_ask_turns_are_read_only_in_every_mode() {
        let dir = Fixture::new();
        for mode in ["edit-project-ask", "policy", "full-access"] {
            for work in ["plan", "ask"] {
                let mut request = dir.request(mode);
                request.work_mode = Some(work.into());
                protection::prepare(&mut request).unwrap();
                assert_eq!(answer(&request, &file("edit", "src/a.rs")), "deny");
                assert_eq!(answer(&request, &file("read", "src/a.rs")), "allow");
                assert_eq!(answer(&request, &file("read", "missing-plan-skill/SKILL.md")), "allow");
                assert_eq!(answer(&request, &json!({"kind": "execute", "rawInput": {"command": "git push"}})), "deny");
            }
        }
    }

    #[test]
    fn each_provider_can_read_in_plan_mode() {
        let dir = Fixture::new();
        let mut request = dir.request("edit-project-ask");
        request.work_mode = Some("plan".into());
        protection::prepare(&mut request).unwrap();
        let allow = |call: Value| assert_eq!(answer(&request, &call), "allow", "{call}");
        let deny = |call: Value| assert_eq!(answer(&request, &call), "deny", "{call}");
        allow(json!({"kind": "read", "rawInput": {"file_path": "src/a.rs", "offset": 1, "limit": 20}}));
        allow(json!({"kind": "read", "rawInput": {"path": "src/a.rs", "offset": 1, "limit": 20}}));
        allow(json!({"kind": "search", "rawInput": {"pattern": "plan", "path": "src"}}));
        allow(json!({"kind": "other", "rawInput": {"name": "mcp__tasks__task_status", "name_arg": "Run Dev"}}));
        allow(json!({"kind": "other", "rawInput": {"name": "tasks.list_tasks"}}));
        allow(json!({"kind": "other", "rawInput": {"name": "ce-ade.app_status"}}));
        deny(json!({"kind": "read", "rawInput": {"path": "src/a.rs", "StartLine": 1, "EndLine": 20}}));
        deny(json!({"kind": "edit", "rawInput": {"file_path": "src/a.rs", "old_string": "a", "new_string": "b"}}));
        deny(json!({"kind": "execute", "rawInput": {"command": "Get-Content src/a.rs"}}));
        deny(json!({"kind": "other", "rawInput": {"name": "tasks.run_task"}}));
    }

    // The agent can write files in the project, so saved approvals there prove nothing.
    #[test]
    fn a_project_cannot_grant_itself_access() {
        let dir = Fixture::new();
        let call = file("edit", "src/a.rs");
        let project = dir.0.join("project");
        crate::agent_permissions::remember(None, project.to_str().unwrap(), &rule_for(Some(&call), ""), "alwaysProject").unwrap();
        assert_eq!(answer(&dir.request("read-project-strict"), &call), "deny");
        assert_eq!(answer(&dir.request("policy"), &call), "ask");
        crate::agent_permissions::remember(None, project.to_str().unwrap(), &rule_for(Some(&call), ""), "never").unwrap();
        assert_eq!(answer(&dir.request("edit-project-ask"), &call), "deny");
    }
}
