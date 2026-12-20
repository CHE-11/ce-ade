//! One ephemeral Codex process. No ACPX session, task bridge or prompt enrichment.
use super::*;
use std::time::Instant;

const LIMIT: usize = 128 * 1024;
const ARGS: &[&str] = &[
    "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
    "--sandbox", "workspace-write",
    "-c", "project_doc_max_bytes=0",
    "-c", "skills.include_instructions=false",
    "-c", "skills.bundled.enabled=false",
    "-c", "skills.max_context_tokens=1",
    "-c", "features.shell_tool=false",
    "-c", "features.unified_exec=false",
    "-c", "features.multi_agent=false",
    "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
    "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
    "-",
];

fn input(request: &PromptRequest) -> Result<String, String> {
    validate_token(&request.agent, "agent")?;
    validate_token(&request.session, "session name")?;
    if !matches!(request.permission_mode.as_str(),
        "edit-project-ask" | "read-anywhere-edit-project" | "full-access" | "approve-all")
        || request.policy_override.is_some()
        || request.always_ask.iter().any(|name| matches!(name.as_str(), "edit" | "write" | "apply_patch" | "write_file"))
    {
        return Err("Simple needs project edit permission without interactive approval. Switch to Agent for this policy.".into());
    }
    if !request.additional_projects.is_empty() || !request.attachments.is_empty() {
        return Err("Simple supports one project and text files only. Switch to Agent for other attachments.".into());
    }
    if request.prompt.trim().is_empty() {
        return Err("Describe the edit first.".into());
    }
    let root = Path::new(&request.project).canonicalize().map_err(|e| e.to_string())?;
    if !root.is_dir() { return Err("Project folder is unavailable.".into()); }
    let mut text = String::from("Make the requested small edit using apply_patch in this project only. Shell commands are unavailable. If context is missing, ask for the relevant file.\n");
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
    text.push_str("\n\n");
    text.push_str(&request.prompt);
    if text.len() > LIMIT {
        return Err("Simple accepts up to 128 KiB. Attach a smaller selection or switch to Agent.".into());
    }
    Ok(crate::agent_ignore::wrap_prompt(&root, &text))
}

fn update(event: &Value) -> Option<Value> {
    if event["type"] != "item.completed" { return None; }
    let item = &event["item"];
    match item["type"].as_str()? {
        "agent_message" => Some(json!({
            "sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":format!("{}\n", item["text"].as_str()?)}
        })),
        "file_change" if item["status"] == "completed" => {
            let locations = item["changes"].as_array()?.iter()
                .filter_map(|change| change["path"].as_str())
                .map(|path| json!({"path":path})).collect::<Vec<_>>();
            Some(json!({
                "sessionUpdate":"tool_call", "kind":"edit", "status":"completed",
                "toolCallId":item["id"].as_str()?, "title":"Apply patch", "locations":locations
            }))
        }
        _ => None,
    }
}

fn drain(mut pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.by_ref().take(LIMIT as u64).read_to_end(&mut bytes);
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        String::from_utf8_lossy(&bytes).trim().to_owned()
    })
}

pub(super) fn run(app: &AppHandle, request: PromptRequest) -> Result<TurnResult, String> {
    let prompt = input(&request)?;
    let program = crate::agent_cli::codex_program().ok_or("Install and sign in to Codex CLI to use Simple mode.")?;
    let mut command = crate::agent_cli::cli_command(&program, ARGS);
    command.current_dir(&request.project).stdin(Stdio::piped())
        .stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut command);
    prompt_stop::check()?;
    let mut child = command.spawn().map_err(|e| format!("Could not start Codex CLI: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let handle = app.clone();
    let turn_id = request.turn_id.clone();
    let events = std::thread::spawn(move || {
        let mut answered = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            let Some(update) = update(&event) else { continue };
            answered |= update["sessionUpdate"] == "agent_message_chunk";
            let _ = crate::windows::emit_turn(&handle, &turn_id, "agent-event", AgentEvent {
                turn_id: &turn_id,
                message: json!({"method":"session/update","params":{"update":update}}),
            });
        }
        answered
    });
    let stderr = drain(child.stderr.take().unwrap());
    let mut stdin = child.stdin.take().unwrap();
    std::thread::spawn(move || { let _ = stdin.write_all(prompt.as_bytes()); });
    let started = Instant::now();
    let timeout = Duration::from_secs(request.timeout_secs as u64);
    // The IPC prompt guard owns cancellation, even before ACPX child registration.
    let status = loop {
        let poll = child.try_wait();
        if let Ok(Some(status)) = poll { break status; }
        if poll.is_err() || prompt_stop::stopped() || (!timeout.is_zero() && started.elapsed() >= timeout) {
            stop_tree(&mut child);
            let _ = child.wait();
            prompt_stop::check()?;
            return Err(poll.err().map_or_else(|| "Simple edit timed out.".into(), |e| e.to_string()));
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let answered = events.join().unwrap_or_default();
    let errors = stderr.join().unwrap_or_default();
    prompt_stop::check()?;
    if !status.success() {
        // Codex stderr can echo the entire input. Only surface its final diagnostic.
        return Err(format!("Codex CLI failed: {}", errors.lines().last().unwrap_or("Check installation and sign-in.")));
    }
    if !answered { return Err("Codex CLI returned no response. Check the project diff.".into()); }
    Ok(TurnResult {
        turn_id: request.turn_id, status: TurnStatus::Done, code: status.code(),
        stop_reason: None, record_id: None, message: None, stderr: String::new(), argv: vec![],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_only_reports_successful_edits() {
        let mut event = json!({"type":"item.completed","item":{"id":"i1","type":"file_change",
            "status":"completed","changes":[{"path":"button.tsx","kind":"update"}]}});
        assert_eq!(update(&event).unwrap()["locations"][0]["path"], "button.tsx");
        event["item"]["status"] = json!("failed");
        assert!(update(&event).is_none());
    }

    #[test]
    fn simple_rejects_read_only_and_oversize_requests() {
        let mut request: PromptRequest = serde_json::from_value(json!({
            "turnId":"test", "project":".", "agent":"codex", "session":"main",
            "permissionMode":"read-project-ask", "prompt":"change color"
        })).unwrap();
        assert!(input(&request).is_err());
        request.permission_mode = "edit-project-ask".into();
        assert!(input(&request).unwrap().ends_with("change color"));
        request.prompt = "x".repeat(LIMIT + 1);
        assert!(input(&request).is_err());
    }
}
