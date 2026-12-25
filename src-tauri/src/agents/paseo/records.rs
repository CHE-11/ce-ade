//! Saved Paseo chats. They use acpx's record format in a folder of their own, so the chat list,
//! history, search, rename and delete work on them without Paseo running.
use super::super::*;

const PREFIX: &str = "paseo-";
/// The least time between two saves while a reply streams.
const SAVE_EVERY: Duration = Duration::from_secs(2);

pub(crate) fn is(record_id: &str) -> bool {
    record_id.starts_with(PREFIX)
}

pub(crate) fn dir() -> PathBuf {
    crate::app_settings::state_folder().join("paseo-chats")
}

/// The provider's own conversation, and the Paseo agent that last had it open.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(in crate::agents) struct Link {
    pub agent_id: Option<String>,
    pub handle: Option<Value>,
}

// Field order matters. The chat list reads only the start of the file, up to `messages`.
#[derive(Serialize, Deserialize)]
struct Record {
    acpx_record_id: String,
    name: String,
    cwd: String,
    agent_command: String,
    #[serde(default)]
    closed: bool,
    created_at: String,
    last_used_at: String,
    #[serde(default)]
    paseo: Link,
    #[serde(flatten)]
    extra: Map<String, Value>,
    #[serde(default)]
    messages: Vec<Value>,
}

fn write(path: &Path, record: &Record) -> Result<(), String> {
    let bytes = serde_json::to_vec(record).map_err(|e| e.to_string())?;
    crate::fs_edit::atomic_write(path, &bytes).map_err(|e| format!("Could not save the chat: {e}"))
}

pub(super) fn create(dir: &Path, project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not save the chat: {e}"))?;
    let id = format!("{PREFIX}{}", uuid::Uuid::new_v4());
    let now = jiff::Timestamp::now().to_string();
    let record = Record {
        acpx_record_id: id.clone(), name: name.into(), cwd: project.into(), agent_command: format!("paseo {agent}"),
        closed: false, created_at: now.clone(), last_used_at: now.clone(),
        paseo: Link::default(), extra: Map::new(), messages: Vec::new(),
    };
    write(&dir.join(format!("{id}.json")), &record)?;
    Ok(AgentSession {
        record_id: id, name: name.into(), cwd: project.into(), closed: false,
        last_used_at: Some(now.clone()), created_at: Some(now), title: None, request_summary: None, empty: true,
    })
}

/// The open Paseo chat with this name, if there is one.
pub(super) fn find(dir: &Path, project: &str, agent: &str, name: &str) -> Option<AgentSession> {
    local_sessions(dir, project, agent, None).ok()?.into_iter().find(|chat| chat.name == name)
}

pub(in crate::agents) fn link(path: &Path) -> Link {
    read_session_file(path).ok().and_then(|record| serde_json::from_value(record["paseo"].clone()).ok()).unwrap_or_default()
}

/// One turn being written to its chat.
pub(super) struct Turn {
    path: PathBuf,
    record: Record,
    saved: Instant,
}

impl Turn {
    /// Saves the user's message right away, so a crash cannot lose it.
    pub(super) fn begin(path: PathBuf, prompt: &str, turn_id: &str) -> Result<Self, String> {
        let mut record: Record = serde_json::from_value(read_session_file(&path)?)
            .map_err(|e| format!("Chat record is not valid: {e}"))?;
        record.messages.push(json!({"User": {"id": turn_id, "content": [{"Text": prompt}]}}));
        record.messages.push(json!({"Agent": {"content": [], "tool_results": {}}}));
        let mut turn = Self { path, record, saved: Instant::now() };
        turn.save()?;
        Ok(turn)
    }

    pub(super) fn link(&self) -> &Link {
        &self.record.paseo
    }

    pub(super) fn save(&mut self) -> Result<(), String> {
        self.saved = Instant::now();
        self.record.last_used_at = jiff::Timestamp::now().to_string();
        write(&self.path, &self.record)
    }

    pub(super) fn finish(mut self, link: Option<Link>) -> Result<(), String> {
        if let Some(link) = link {
            self.record.paseo = link;
        }
        let empty = self.record.messages.last().is_some_and(|m| m["Agent"]["content"].as_array().is_some_and(Vec::is_empty));
        if empty {
            self.record.messages.pop();
        }
        self.save()
    }

    /// Adds one ACP update to the saved reply.
    pub(super) fn observe(&mut self, update: &Value) {
        let Some(agent) = self.record.messages.last_mut().and_then(|m| m.get_mut("Agent")) else { return };
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" => append(agent, update, |part| part.get_mut("Text"), |text| json!({"Text": text})),
            "agent_thought_chunk" => append(agent, update, |part| part.pointer_mut("/Thinking/text"), |text| json!({"Thinking": {"text": text}})),
            "tool_call" | "tool_call_update" => tool(agent, update),
            _ => return,
        }
        if self.saved.elapsed() >= SAVE_EVERY {
            // The last save of the turn reports a failure.
            let _ = self.save();
        }
    }
}

fn append(agent: &mut Value, update: &Value, current: impl Fn(&mut Value) -> Option<&mut Value>, fresh: impl Fn(&str) -> Value) {
    let Some(text) = update.pointer("/content/text").and_then(Value::as_str) else { return };
    let Some(content) = agent["content"].as_array_mut() else { return };
    if let Some(Value::String(saved)) = content.last_mut().and_then(current) {
        saved.push_str(text);
    } else {
        content.push(fresh(text));
    }
}

fn tool(agent: &mut Value, update: &Value) {
    let Some(id) = update["toolCallId"].as_str() else { return };
    let blocks = update["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut input = update.get("rawInput").cloned().unwrap_or_else(|| json!({}));
    // The history view rebuilds an edit from these fields.
    if let Some(diff) = blocks.iter().find(|b| b["type"] == "diff")
        && let Some(input) = input.as_object_mut()
    {
        if !input.contains_key("path") && !input.contains_key("file_path") && diff["path"].is_string() {
            input.insert("path".into(), diff["path"].clone());
        }
        input.insert("old_string".into(), diff["oldText"].clone());
        input.insert("new_string".into(), diff["newText"].clone());
    }
    let Some(content) = agent["content"].as_array_mut() else { return };
    let entry = match content.iter_mut().find_map(|part| part.get_mut("ToolUse").filter(|tool| tool["id"] == id)) {
        Some(entry) => entry,
        None => {
            content.push(json!({"ToolUse": {"id": id, "name": "Tool call", "input": {}}}));
            &mut content.last_mut().expect("pushed tool")["ToolUse"]
        }
    };
    if let Some(title) = update["title"].as_str().filter(|title| !title.is_empty()) {
        entry["name"] = json!(title);
    }
    if input.as_object().is_some_and(|input| !input.is_empty()) {
        entry["input"] = input;
    }
    let output: Vec<&str> = blocks.iter().filter_map(|b| b.pointer("/content/text").and_then(Value::as_str)).collect();
    if matches!(update["status"].as_str(), Some("completed" | "failed")) {
        agent["tool_results"][id] = json!({"is_error": update["status"] == "failed", "output": {"formatted_output": output.join("\n")}});
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    fn temp() -> Temp {
        Temp(Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("paseo-records-{}", uuid::Uuid::new_v4())))
    }

    #[test]
    fn a_turn_reads_back_as_the_chat_showed_it() {
        let dir = temp();
        let chat = create(&dir.0, "/repo", "codex", "main").unwrap();
        let path = dir.0.join(format!("{}.json", chat.record_id));
        let mut turn = Turn::begin(path.clone(), "Fix the bug", "turn-fix").unwrap();
        // The message is on disk before the agent answers.
        assert_eq!(transcript_from_record(&read_session_file(&path).unwrap(), "/repo", 10)["entries"][0]["text"], "Fix the bug");
        for update in [
            json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "Hm"}}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Loo"}}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "king"}}),
            json!({"sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit", "title": "Edit a.rs", "status": "in_progress", "rawInput": {"path": "a.rs"},
                "content": [{"type": "diff", "path": "a.rs", "oldText": "1", "newText": "2"}]}),
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "a", "status": "completed"}),
            json!({"sessionUpdate": "tool_call", "toolCallId": "b", "kind": "execute", "title": "cargo test", "status": "failed", "rawInput": {"command": "cargo test"},
                "content": [{"type": "content", "content": {"type": "text", "text": "boom"}}]}),
            json!({"sessionUpdate": "usage_update", "used": 1, "size": 2}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Done"}}),
        ] {
            turn.observe(&update);
        }
        let link = Link { agent_id: Some("agent".into()), handle: Some(json!({"provider": "codex", "sessionId": "s"})) };
        turn.finish(Some(link.clone())).unwrap();
        let entries = transcript_from_record(&read_session_file(&path).unwrap(), "/repo", 10)["entries"].clone();
        let shown: Vec<_> = entries.as_array().unwrap().iter()
            .map(|e| (e["kind"].as_str().unwrap(), e["text"].as_str().or(e["title"].as_str()).unwrap())).collect();
        assert_eq!(shown, [("user", "Fix the bug"), ("thought", "Hm"), ("message", "Looking"), ("tool", "Edit a.rs"), ("tool", "cargo test"), ("message", "Done")]);
        assert_eq!(entries[3]["input"]["new_string"], "2");
        assert_eq!((entries[4]["status"].as_str(), entries[4]["output"].as_str()), (Some("failed"), Some("boom")));
        assert_eq!(super::link(&path), link);
    }

    #[test]
    fn worktree_switch_retains_paseo_handle_and_history_on_reopen() {
        let dir = temp();
        let chat = create(&dir.0, "/primary", "codex", "main").unwrap();
        let file = dir.0.join(format!("{}.json", chat.record_id));
        let link = Link { agent_id: Some("agent".into()), handle: Some(json!({"sessionId":"existing"})) };
        let mut first = Turn::begin(file.clone(), "First prompt", "turn-first").unwrap();
        first.observe(&json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"First answer"}}));
        first.finish(Some(link.clone())).unwrap();

        write_chat_directory(&file, "main", &chat.record_id, "/linked").unwrap();
        let next = Turn::begin(file.clone(), "Follow-up", "turn-next").unwrap();
        assert_eq!(next.link(), &link);
        next.finish(None).unwrap();

        let header = read_session_header(&file).unwrap();
        assert_eq!(header.record_id, chat.record_id);
        assert_eq!(header.cwd, "/linked");
        assert_eq!(super::link(&file), link);
        let record = read_session_file(&file).unwrap();
        let history = transcript_from_record(&record, "/primary", 10);
        assert_eq!(history["entries"][0]["id"], "turn-first");
        assert_eq!(history["entries"][2]["id"], "turn-next");
        assert_eq!(history["entries"][0]["text"], "First prompt");
        assert_eq!(history["entries"][1]["text"], "First answer");
        assert_eq!(history["entries"][2]["text"], "Follow-up");
    }

    #[test]
    fn chats_are_found_by_project_agent_and_name_until_closed() {
        let dir = temp();
        assert!(find(&dir.0, "/repo", "codex", "main").is_none());
        let chat = create(&dir.0, "/repo", "codex", "main").unwrap();
        assert!(is(&chat.record_id));
        assert_eq!(find(&dir.0, "/repo", "codex", "main").unwrap().record_id, chat.record_id);
        for (project, agent, name) in [("/other", "codex", "main"), ("/repo", "claude", "main"), ("/repo", "codex", "side")] {
            assert!(find(&dir.0, project, agent, name).is_none());
        }
        fs::write(dir.0.join(format!("{}.ce-ade-closed", chat.record_id)), "true").unwrap();
        assert!(find(&dir.0, "/repo", "codex", "main").is_none());
    }
}
