//! Lightweight input for the shared provider session runner.
use super::*;

const LIMIT: usize = 128 * 1024;

pub(super) fn input(request: &PromptRequest) -> Result<String, String> {
    if !request.additional_projects.is_empty() || !request.attachments.is_empty() {
        return Err("Simple supports one project and text files only. Switch to Agent for other attachments.".into());
    }
    if request.prompt.trim().is_empty() {
        return Err("Describe the edit first.".into());
    }
    let root = Path::new(&request.project).canonicalize().map_err(|e| e.to_string())?;
    if !root.is_dir() { return Err("Project folder is unavailable.".into()); }
    let mut text = String::new();
    for path in &request.rule_paths {
        let file = root.join(path).canonicalize().map_err(|e| format!("Cannot open {path}: {e}"))?;
        let relative = file.strip_prefix(&root).map_err(|_| "Simple only accepts files in this project.")?;
        if !file.is_file() || crate::agent_ignore::is_blocked(&root, &relative.to_string_lossy(), false) {
            return Err(format!("Cannot attach {path} in Simple mode."));
        }
        text.push_str(&format!("\nFile: {path}\n"));
        fs::File::open(file).map_err(|e| e.to_string())?
            .take(LIMIT.saturating_sub(text.len()) as u64 + 1)
            .read_to_string(&mut text).map_err(|_| "Attach a UTF-8 text file or a smaller selection.")?;
        if text.len() > LIMIT { break; }
    }
    if !text.is_empty() {
        let labels = serde_json::to_string(&request.rule_paths).map_err(|e| e.to_string())?;
        text = format!("<!-- ce-ade-attachments -->\n{labels}\n{text}\n<!-- /ce-ade-attachments -->\n\n");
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
