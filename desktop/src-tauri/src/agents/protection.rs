//! Restrictions for calls routed through the ACP permission prompt.
//! Independent tools in provider processes are outside this boundary.
use super::PromptRequest;
use serde_json::{Value, json};
use std::path::Path;

pub(super) fn prepare(req: &mut PromptRequest) -> Result<(), String> {
    if super::security_test::requested(req) {
        return Err("Security Test requires its isolated review pipeline.".into());
    }
    req.permission_mode = crate::app_settings::normalize_permission_mode(&req.permission_mode);
    if let Some(permission) = req.mode_spec.as_ref().and_then(|spec| spec.permission.as_deref()) {
        req.permission_mode = crate::app_settings::normalize_permission_mode(permission);
    } else if matches!(req.work_mode.as_deref(), Some("plan" | "ask")) {
        req.permission_mode = "read-project-strict".into();
    }
    if req.permission_mode == "full-access" {
        return Ok(());
    }
    req.policy_override = None;
    if req.attachments.iter().any(|a| {
        let path = Path::new(&req.project).join(&a.path);
        sensitive(&path) || !path.canonicalize().is_ok_and(|p| p.is_file() && !sensitive(&p))
    }) {
        return Err("Blocked a protected attachment. Remove it before sending.".into());
    }
    if req.permission_mode == "policy" {
        let invalid = "Invalid Custom Policy. Check the JSON rules in Agent settings.";
        let mut policy: serde_json::Map<String, Value> =
            serde_json::from_str(&req.policy_json).map_err(|_| invalid)?;
        if policy.is_empty() || !policy.iter().all(|(key, value)| match key.as_str() {
            "defaultAction" => matches!(value.as_str(), Some("approve" | "deny" | "escalate")),
            "autoApprove" | "autoDeny" | "escalate" => value.as_array().is_some_and(|list| {
                list.iter().all(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
            }),
            _ => false,
        }) {
            return Err(invalid.into());
        }
        // Keep hard denials in the saved policy. Route approvals through the host first.
        if let Some(Value::Array(approved)) = policy.remove("autoApprove") {
            if let Value::Array(ask) = policy.entry("escalate").or_insert(json!([])) {
                ask.extend(approved);
            }
        }
        if policy.get("defaultAction").and_then(Value::as_str) == Some("approve") {
            policy.insert("defaultAction".into(), json!("escalate"));
        }
        req.policy_json = Value::Object(policy).to_string();
    }
    Ok(())
}

/// The same names as `sensitive`, for a provider that enforces them in its own sandbox.
pub(super) const SECRET_GLOBS: &[&str] = &[
    "**/.env", "**/.env.*", "**/*.env", "**/.ssh/**", "**/.aws/**", "**/.azure/**", "**/.gnupg/**", "**/.docker/**", "**/.kube/**",
    "**/.npmrc", "**/.netrc", "**/.git-credentials", "**/credentials", "**/credentials.json", "**/auth.json",
    "**/id_rsa", "**/id_ed25519", "**/id_ecdsa", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx",
];

#[test]
fn a_sandbox_hides_what_the_rules_call_sensitive() {
    for glob in SECRET_GLOBS {
        assert!(sensitive(Path::new(&glob.replace("**/", "").replace("/**", "/x").replace('*', "x"))), "{glob}");
    }
}

pub(crate) fn sensitive(path: &Path) -> bool {
    path.iter().any(|part| {
        let name = part.to_string_lossy().to_ascii_lowercase();
        let name = name.split(':').next().unwrap_or_default().trim_end_matches([' ', '.']);
        matches!(name, ".env" | ".ssh" | ".aws" | ".azure" | ".gnupg" | ".npmrc"
            | ".netrc" | ".git-credentials" | "credentials" | "credentials.json" | "auth.json"
            | "id_rsa" | "id_ed25519" | "id_ecdsa" | ".docker" | ".kube")
            || name.starts_with(".env.") || name.ends_with(".env")
            || [".pem", ".key", ".p12", ".pfx"].iter().any(|ext| name.ends_with(ext))
    })
}

// A provider search cannot apply ce-ade's exclusions. Only hand it a directory
// when the entire tree can be checked. Bound the work for large repositories.
pub(crate) fn readable_tree(root: &Path, target: &Path) -> bool {
    check_tree(root, target, None)
}

pub(super) fn readable_for_chat(req: &PromptRequest, root: &Path, target: &Path) -> bool {
    // Local ignore rules may be uncommitted and absent from a fresh checkout.
    let original = req.worktree.as_ref().map(|_| Path::new(&req.project));
    check_tree(root, target, original)
}

fn check_tree(root: &Path, target: &Path, original: Option<&Path>) -> bool {
    let Ok(root) = root.canonicalize() else { return false };
    let Ok(real) = target.canonicalize() else { return false };
    if sensitive(target) || !real.starts_with(&root) { return false; }
    let ignored = crate::agent_ignore::matcher(&root);
    let inherited = original.map(crate::agent_ignore::matcher);
    let mut pending = vec![real.clone()];
    let mut remaining = 8192usize;
    while let Some(path) = pending.pop() {
        let Ok(meta) = path.symlink_metadata() else { return false };
        #[cfg(windows)]
        if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
            return false;
        }
        let Ok(relative) = path.strip_prefix(&root) else { return false };
        let relative = relative.to_string_lossy();
        if sensitive(&path) || ignored(&relative, meta.is_dir())
            || inherited.as_ref().is_some_and(|check| check(&relative, meta.is_dir())) {
            return false;
        }
        if meta.is_file() { continue; }
        if !meta.is_dir() { return false; }
        // Generated folders make a normal checkout larger than the walk bound.
        // Skip them unless the agent asked to search that folder itself.
        if path != real && generated_dir(&path) { continue; }
        let Ok(entries) = path.read_dir() else { return false };
        for entry in entries {
            let Ok(entry) = entry else { return false };
            if remaining == 0 { return false; }
            remaining -= 1;
            pending.push(entry.path());
        }
    }
    true
}

fn generated_dir(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()).is_some_and(|name| {
        matches!(name, ".git" | "node_modules" | "target" | "dist")
    })
}

#[test]
fn generated_folders_do_not_block_a_project_search() {
    let root = std::env::temp_dir().join(format!(
        "ce-ade-search-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
    std::fs::write(root.join("src").join("a.rs"), "fn main() {}").unwrap();
    std::fs::write(root.join("node_modules").join("pkg").join("index.js"), "secret").unwrap();
    assert!(readable_tree(&root, &root));
    std::fs::write(root.join("src").join(".env"), "TOKEN=1").unwrap();
    assert!(!readable_tree(&root, &root));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn this_checkout_can_be_searched() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap();
    assert!(readable_tree(root, root), "a plan-mode search of this project must stay possible");
}

pub(super) fn destination(path: &Path, write: bool) -> Option<std::path::PathBuf> {
    if let Ok(real) = path.canonicalize() {
        return Some(real);
    }
    match path.symlink_metadata() {
        Ok(_) => return None,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    // A missing file is still checkable when a real ancestor exists. Plan-mode
    // reads of a guessed skill path must return not-found, not "cannot be verified".
    // A write needs its folder to exist, so nothing can put a link there in between.
    let mut missing = Vec::new();
    let mut current = path;
    loop {
        let name = current.file_name()?;
        if name == ".." || name == "." {
            return None;
        }
        missing.push(name.to_os_string());
        current = current.parent()?;
        if current.as_os_str().is_empty() {
            return None;
        }
        match current.canonicalize() {
            Ok(mut real) => {
                for name in missing.into_iter().rev() {
                    real.push(name);
                }
                return Some(real);
            }
            Err(_) if write || current.symlink_metadata().is_ok() => return None,
            Err(_) => {}
        }
    }
}

pub(super) fn block(req: &PromptRequest, call: Option<&Value>) -> Option<Value> {
    let mode = match req.permission_mode.as_str() {
        "full-access" => return None,
        "edit-project-ask" => "Read and Edit",
        "policy" => "Custom Policy",
        _ => "Read Only",
    };
    let denied = |category: &str, reason: &str| Some(json!({
        "sessionUpdate":"ce_ade_blocked", "provider":req.agent,
        "mode":mode, "category":category, "reason":reason
    }));
    let Some(call) = call else {
        return denied("unknown", "The provider did not supply a verifiable operation.");
    };
    let input = &call["rawInput"];
    let kind = call["kind"].as_str().unwrap_or_default();
    if input.get("command").is_some() || input.get("cmd").is_some() || kind == "execute" {
        if super::project_rg(req, call) {
            return None;
        }
        return denied("command", "This command cannot be verified. Installs, environment access and credentials require Full Access.");
    }
    if matches!(kind, "" | "other" | "question") && (
        crate::agent_permissions::is_builtin_question_tool(Some(call), "")
            || crate::agent_permissions::is_readonly_inspect_tool(Some(call))
    ) {
        return None;
    }
    let write = matches!(kind, "write" | "edit");
    if !write && !matches!(kind, "read" | "search") {
        return denied("tool", "This tool cannot be checked for protected operations.");
    }
    if write && mode == "Read Only" {
        return denied("write", "This turn allows reading only.");
    }
    let Some(path) = super::single_file_path(call) else {
        return denied("path", "The tool did not supply a single verifiable path.");
    };
    let path = Path::new(req.cwd()).join(path);
    let Some(real) = destination(&path, write) else {
        return denied("path", "The destination cannot be verified.");
    };
    if sensitive(&path) || sensitive(&real) {
        return denied("sensitive", "Environment files and credentials require Full Access.");
    }
    if real.is_dir() {
        let cwd = Path::new(req.cwd());
        let readable = if cwd.canonicalize().is_ok_and(|root| real.starts_with(root)) {
            readable_for_chat(req, cwd, &real)
        } else {
            let root = req.additional_projects.iter().map(|p| Path::new(&p.path))
                .find(|root| root.canonicalize().is_ok_and(|dir| real.starts_with(dir)));
            readable_tree(root.unwrap_or(&real), &real)
        };
        if write || !readable {
            return denied("directory", "This directory cannot be checked safely. Select individual files or a smaller folder.");
        }
    }
    if write && req.additional_projects.iter().any(|p| p.read_only() &&
        (path.starts_with(&p.path) || Path::new(&p.path).canonicalize().is_ok_and(|root| real.starts_with(root)))) {
        return denied("scope", "This included project is set to Read.");
    }
    if mode != "Custom Policy" && !super::in_project(req, &path, write) {
        return denied("scope", "The path is outside the permitted project scope.");
    }
    None
}
