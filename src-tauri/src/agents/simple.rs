//! Lightweight input for the shared provider session runner.
use super::*;

const LIMIT: usize = 128 * 1024;

pub(super) fn input(request: &PromptRequest) -> Result<String, String> {
    if !request.additional_projects.is_empty() {
        return Err("Simple supports one project. Remove additional projects or switch to Agent.".into());
    }
    if request.prompt.trim().is_empty() && request.attachments.is_empty() {
        return Err("Describe the edit first.".into());
    }
    let root = Path::new(request.cwd()).canonicalize().map_err(|e| e.to_string())?;
    let paths = request.rule_paths.iter().map(|path| {
        if request.worktree.is_some() {
            // Composer references may still be absolute paths in the primary checkout.
            if let Ok(relative) = Path::new(path).strip_prefix(&request.project) {
                return relative.to_string_lossy().into_owned();
            }
        }
        path.clone()
    }).collect::<Vec<_>>();
    if !root.is_dir() { return Err("Project folder is unavailable.".into()); }
    // Media goes through the shared prompt_payload path after the security wrapper.
    let mut text = String::new();
    if !request.rule_paths.is_empty() || !request.attachments.is_empty()
        || request.prompt.starts_with("<!-- ce-ade-attachments -->")
        || request.prompt.contains("[ce-ade UI] ")
    {
        text.push_str("<!-- ce-ade-mode -->\nKeep edits focused. Skip builds and checks unless requested.\n<!-- /ce-ade-mode -->\n\n");
    }
    if !request.rule_paths.is_empty() {
        let labels = serde_json::to_string(&paths).map_err(|e| e.to_string())?;
        text.push_str(&format!("<!-- ce-ade-attachments -->\n{labels}\n"));
    }
    const END: &str = "\n<!-- /ce-ade-attachments -->\n\n";
    let mut remaining = LIMIT.saturating_sub(text.len() + request.prompt.len() + END.len());
    for path in &paths {
        let file = root.join(path).canonicalize().map_err(|e| format!("Cannot open {path}: {e}"))?;
        let relative = file.strip_prefix(&root).map_err(|_| "Simple only accepts files in this project.")?;
        if !file.is_file() || crate::agent_ignore::is_blocked(&root, &relative.to_string_lossy(), false)
            || (request.worktree.is_some() && crate::agent_ignore::is_blocked(Path::new(&request.project), &relative.to_string_lossy(), false))
            || (request.permission_mode != "full-access" && protection::sensitive(&file))
        {
            return Err(format!("Cannot attach {path} in Simple mode."));
        }
        // The labels already provide a verified project path for large or binary files.
        let header = format!("\nFile: {path}\n");
        let budget = remaining.saturating_sub(header.len());
        let input = fs::File::open(file).map_err(|e| e.to_string())?;
        if budget == 0 || input.metadata().map_err(|e| e.to_string())?.len() > budget as u64 { continue; }
        let mut bytes = Vec::new();
        input.take(budget as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() > budget || bytes.contains(&0) { continue; }
        let Ok(content) = std::str::from_utf8(&bytes) else { continue };
        text.push_str(&header);
        text.push_str(content);
        remaining = budget - bytes.len();
    }
    if !request.rule_paths.is_empty() {
        text.push_str(END);
    }
    text.push_str(&request.prompt);
    if text.len() > LIMIT {
        return Err("Simple accepts up to 128 KiB. Attach a smaller selection or switch to Agent.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshot_uses_the_shared_media_payload_with_or_without_a_caption() {
        let mut request: PromptRequest = serde_json::from_value(json!({
            "turnId":"test", "project":".", "agent":"codex", "session":"main",
            "workMode":"simple", "permissionMode":"edit-project-ask", "prompt":"",
            "attachments":[{"path":"icons/StoreLogo.png","name":"StoreLogo.png",
                "kind":"image","mime":"image/png"}]
        })).unwrap();
        protection::prepare(&mut request).unwrap();
        assert_eq!(request.permission_mode, "edit-project-ask");
        for caption in ["", "Move this button"] {
            request.prompt = caption.into();
            let text = input(&request).unwrap();
            assert!(text.ends_with(caption));
            assert!(text.contains("Skip builds and checks unless requested"));
            let payload = prompt_payload(&text, &request.attachments).unwrap();
            let blocks: Value = serde_json::from_str(&payload).unwrap();
            assert_eq!(blocks.as_array().unwrap().len(), 2);
            assert_eq!(blocks[1]["type"], "image");
        }
    }

    #[test]
    fn project_files_are_inlined_only_when_they_fit_and_stay_in_scope() {
        let mut request: PromptRequest = serde_json::from_value(json!({
            "turnId":"test", "project":".", "agent":"codex", "session":"main",
            "workMode":"simple", "prompt":"Change color", "rulePaths":["src/agents/simple.rs"]
        })).unwrap();
        assert!(input(&request).unwrap().contains("File: src/agents/simple.rs"));
        request.prompt = "x".repeat(LIMIT - 512);
        let text = input(&request).unwrap();
        assert!(text.contains("src/agents/simple.rs"));
        assert!(!text.contains("File: src/agents/simple.rs"));
        request.project = "src/agents".into();
        request.rule_paths = vec!["../agents.rs".into()];
        assert!(input(&request).is_err());
    }

    #[test]
    fn simple_rejects_oversize_requests_for_any_provider() {
        let mut request: PromptRequest = serde_json::from_value(json!({
            "turnId":"test", "project":".", "agent":"codex", "session":"main",
            "permissionMode":"read-project-ask", "prompt":"change color"
        })).unwrap();
        assert_eq!(input(&request).unwrap(), "change color");
        request.agent = "claude".into();
        assert_eq!(input(&request).unwrap(), "change color");
        request.prompt = "x".repeat(LIMIT + 1);
        assert!(input(&request).is_err());
    }
}
