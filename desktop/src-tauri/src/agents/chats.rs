//! Saved chats, one JSON file each. The chat list, history, search, rename and delete read them
//! without any agent running. Only the process that runs a turn writes its messages.
use super::*;

/// Who runs a chat. Its record ID and folder say so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Owner {
    Daemon,
}

impl Owner {
    pub(crate) fn of(record_id: &str) -> Option<Self> {
        record_id.starts_with(Self::Daemon.prefix()).then_some(Self::Daemon)
    }

    fn prefix(self) -> &'static str {
        match self { Self::Daemon => "chat-" }
    }

    pub(crate) fn dir(self) -> PathBuf {
        crate::app_settings::state_folder().join(match self { Self::Daemon => "chats" })
    }
}

/// The least time between two saves while a reply streams.
const SAVE_EVERY: Duration = Duration::from_secs(2);

/// The provider's own conversation handle.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(in crate::agents) struct Link {
    pub agent_id: Option<String>,
    pub handle: Option<Value>,
}

// Field order matters. The chat list reads only the start of the file, up to `messages`.
#[derive(Serialize, Deserialize)]
struct Record {
    #[serde(alias = "acpx_record_id", alias = "acpxRecordId", alias = "recordId")]
    record_id: String,
    /// The turn being written. Still set after a crash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    running: Option<String>,
    name: String,
    cwd: String,
    agent_command: String,
    #[serde(default)]
    closed: bool,
    created_at: String,
    last_used_at: String,
    #[serde(default, rename = "orchestratorId", skip_serializing_if = "Option::is_none")]
    orchestrator_id: Option<String>,
    /// Older daemon chats stored the provider handle under `paseo`.
    #[serde(default, alias = "paseo")]
    link: Link,
    #[serde(flatten)]
    extra: Map<String, Value>,
    #[serde(default)]
    messages: Vec<Value>,
}

fn write(path: &Path, record: &Record) -> Result<(), String> {
    let bytes = serde_json::to_vec(record).map_err(|e| e.to_string())?;
    crate::fs_edit::atomic_write(path, &bytes).map_err(|e| format!("Could not save the chat: {e}"))
}

pub(super) fn rewrite_managed(path: &Path, value: Value) -> Result<(), String> {
    let record: Record = serde_json::from_value(value).map_err(|e| e.to_string())?;
    write(path, &record)
}

pub(super) fn create(owner: Owner, dir: &Path, project: &str, agent: &str, name: &str) -> Result<AgentSession, String> {
    create_record(owner, dir, project, agent, name, None)
}

/// A managed identity is written with the first record, never added by a prompt.
pub(super) fn managed(project: &str, agent: &str, parent: Option<&str>, title: &str) -> Result<AgentSession, String> {
    let prefix = if parent.is_some() { "assignment" } else { "orchestrator" };
    let name = format!("{prefix}-{}", uuid::Uuid::new_v4());
    let chat = create_record(Owner::Daemon, &Owner::Daemon.dir(), project, agent, &name, Some((parent, title)))?;
    crate::project_identity::remember_chat(project, &chat.record_id)?;
    Ok(chat)
}

fn create_record(owner: Owner, dir: &Path, project: &str, agent: &str, name: &str, managed: Option<(Option<&str>, &str)>) -> Result<AgentSession, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not save the chat: {e}"))?;
    let id = format!("{}{}", owner.prefix(), uuid::Uuid::new_v4());
    let now = jiff::Timestamp::now().to_string();
    let mut extra = Map::new();
    let orchestrator_id = managed.map(|(parent, title)| {
        let root = parent.unwrap_or(&id).to_owned();
        extra.insert("title".into(), json!(title));
        root
    });
    let record = Record {
        record_id: id.clone(), running: None, name: name.into(), cwd: project.into(),
        agent_command: format!("ce-ade {agent}"),
        closed: false, created_at: now.clone(), last_used_at: now.clone(),
        orchestrator_id: orchestrator_id.clone(), link: Link::default(), extra, messages: Vec::new(),
    };
    write(&dir.join(format!("{id}.json")), &record)?;
    Ok(AgentSession {
        orchestration: None, orchestrator_id, record_id: id, name: name.into(), cwd: project.into(), closed: false,
        last_used_at: Some(now.clone()), created_at: Some(now), title: managed.map(|(_, title)| title.to_owned()), request_summary: None, empty: true,
    })
}

/// The open chat with this name, if there is one.
pub(super) fn find(dir: &Path, project: &str, agent: &str, name: &str) -> Option<AgentSession> {
    local_sessions(dir, project, agent, None).ok()?.into_iter().find(|chat| chat.name == name)
}

/// Copies a leftover chat into the daemon folder so the transcript stays visible.
pub(super) fn adopt(project: &str, agent: &str, name: &str, leftover: &Value) -> Result<AgentSession, String> {
    if let Some(saved) = find(&Owner::Daemon.dir(), project, agent, name) {
        return Ok(saved);
    }
    let chat = create(Owner::Daemon, &Owner::Daemon.dir(), project, agent, name)?;
    let path = Owner::Daemon.dir().join(format!("{}.json", chat.record_id));
    let mut record: Record = serde_json::from_value(read_session_file(&path)?)
        .map_err(|error| format!("Chat record is not valid: {error}"))?;
    if let Some(messages) = leftover["messages"].as_array() {
        record.messages = messages.clone();
    }
    if let Some(cwd) = leftover["cwd"].as_str().filter(|cwd| !cwd.is_empty()) {
        record.cwd = cwd.to_owned();
    }
    write(&path, &record)?;
    Ok(AgentSession {
        orchestration: None, orchestrator_id: None,
        record_id: chat.record_id,
        name: chat.name,
        cwd: record.cwd,
        closed: false,
        last_used_at: chat.last_used_at,
        created_at: chat.created_at,
        title: leftover["title"].as_str().map(str::to_owned),
        request_summary: leftover["requestSummary"].as_str().or_else(|| leftover["request_summary"].as_str()).map(str::to_owned),
        empty: record.messages.is_empty(),
    })
}

/// Prior turns for a chat that has no provider handle yet.
pub(super) fn prior_context(record_id: &str) -> Option<String> {
    let path = Owner::Daemon.dir().join(format!("{record_id}.json"));
    let record = read_session_file(&path).ok()?;
    if record.pointer("/link/handle").is_some_and(|handle| !handle.is_null())
        || record.pointer("/paseo/handle").is_some_and(|handle| !handle.is_null())
    {
        return None;
    }
    let messages = record["messages"].as_array()?;
    let mut lines = Vec::new();
    for message in messages {
        if let Some(parts) = message.pointer("/User/content").and_then(Value::as_array) {
            let text = parts.iter().filter_map(|part| part["Text"].as_str()).collect::<Vec<_>>().join("\n");
            if !text.trim().is_empty() {
                lines.push(format!("User:\n{text}"));
            }
        }
        if let Some(parts) = message.pointer("/Agent/content").and_then(Value::as_array) {
            let text = parts.iter().filter_map(|part| part["Text"].as_str()).collect::<Vec<_>>().join("\n");
            if !text.trim().is_empty() {
                lines.push(format!("Assistant:\n{text}"));
            }
        }
    }
    let text = lines.join("\n\n");
    (!text.trim().is_empty()).then_some(text)
}

#[cfg(test)]
pub(in crate::agents) fn link(path: &Path) -> Link {
    let Ok(mut record) = read_session_file(path) else { return Link::default() };
    let key = if record["link"].is_object() { "link" } else { "paseo" };
    serde_json::from_value(record[key].take()).unwrap_or_default()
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
        Self::begin_with_includes(path, prompt, turn_id, None)
    }

    pub(super) fn begin_with_includes(path: PathBuf, prompt: &str, turn_id: &str, includes: Option<&Value>) -> Result<Self, String> {
        let mut record: Record = serde_json::from_value(read_session_file(&path)?)
            .map_err(|e| format!("Chat record is not valid: {e}"))?;
        let mut user = json!({"id": turn_id, "content": [{"Text": prompt}]});
        if let Some(labels) = includes { user["managedIncludes"] = labels.clone(); }
        record.messages.push(json!({"User": user}));
        record.messages.push(json!({"Agent": {"content": [], "tool_results": {}}}));
        record.running = Some(turn_id.to_owned());
        let mut turn = Self { path, record, saved: Instant::now() };
        turn.save()?;
        Ok(turn)
    }

    pub(super) fn link(&self) -> &Link {
        &self.record.link
    }

    pub(super) fn save(&mut self) -> Result<(), String> {
        self.saved = Instant::now();
        self.record.last_used_at = jiff::Timestamp::now().to_string();
        write(&self.path, &self.record)
    }

    pub(super) fn finish(mut self, link: Option<Link>) -> Result<(), String> {
        if let Some(link) = link {
            self.record.link = link;
        }
        self.record.running = None;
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
    if update["images"].is_array() {
        entry["images"] = update["images"].clone();
    }
    let output: Vec<&str> = blocks.iter().filter_map(|b| b.pointer("/content/text").and_then(Value::as_str)).collect();
    if matches!(update["status"].as_str(), Some("completed" | "failed")) {
        agent["tool_results"][id] = json!({"is_error": update["status"] == "failed", "output": {"formatted_output": output.join("\n")}});
    }
}

/// Marks the turns that a crash cut off. Their prompts are never sent again.
pub(super) fn recover(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        // The marker is one of the first fields, so finished chats are not read in full.
        let mut start = Vec::new();
        let read = fs::File::open(&path).and_then(|file| file.take(1024).read_to_end(&mut start));
        if read.is_err() || !String::from_utf8_lossy(&start).contains("\"running\":\"") {
            continue;
        }
        let record = read_session_file(&path).and_then(|record| serde_json::from_value::<Record>(record).map_err(|e| e.to_string()));
        let Ok(mut record) = record else { continue };
        record.running = None;
        if let Some(content) = record.messages.last_mut().and_then(|message| message["Agent"]["content"].as_array_mut()) {
            content.push(json!({"Text": "\n\n_ce-ade's agents stopped before this reply was finished. Your message was not sent again._"}));
        }
        if let Err(error) = write(&path, &record) {
            eprintln!("{error}");
        }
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
        Temp(Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("chat-records-{}", uuid::Uuid::new_v4())))
    }

    #[test]
    fn tool_images_survive_reopening_without_embedding_bytes_in_history() {
        let dir = temp();
        let chat = create(Owner::Daemon, &dir.0, "/repo", "codex", "main").unwrap();
        let path = dir.0.join(format!("{}.json", chat.record_id));
        let mut turn = Turn::begin(path.clone(), "Screenshot", "turn-shot").unwrap();
        let mut update = json!({"sessionUpdate":"tool_call_update","toolCallId":"a","title":"server.screenshot",
            "status":"completed", "content":[{"type":"content","content":{"type":"image","mimeType":"image/png","data":"AQID"}}]});
        tool_images::prepare(&mut update, Some(&path.with_extension("images")), false);
        let image = url::Url::parse(update["images"][0].as_str().unwrap()).unwrap().to_file_path().unwrap();
        assert_eq!(fs::read(&image).unwrap(), [1, 2, 3]);
        turn.observe(&update);
        turn.observe(&json!({"sessionUpdate":"tool_call_update","toolCallId":"a","status":"completed"}));
        turn.finish(None).unwrap();
        let record = read_session_file(&path).unwrap();
        assert!(!record.to_string().contains("AQID"));
        assert_eq!(transcript_from_record(&record, "/repo", 10)["entries"][1]["images"], update["images"]);
        remove_session_files(&path).unwrap();
        assert!(!image.exists());
    }

    #[test]
    fn a_turn_reads_back_as_the_chat_showed_it() {
        let dir = temp();
        let chat = create(Owner::Daemon, &dir.0, "/repo", "codex", "main").unwrap();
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
    fn worktree_switch_retains_handle_and_history_on_reopen() {
        let dir = temp();
        let chat = create(Owner::Daemon, &dir.0, "/primary", "codex", "main").unwrap();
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
    fn a_turn_that_a_crash_cut_off_is_marked_once() {
        let dir = temp();
        let chat = create(Owner::Daemon, &dir.0, "/repo", "codex", "main").unwrap();
        assert_eq!(Owner::of(&chat.record_id), Some(Owner::Daemon));
        let path = dir.0.join(format!("{}.json", chat.record_id));
        let mut turn = Turn::begin(path.clone(), "Fix it", "turn").unwrap();
        turn.observe(&json!({"sessionUpdate": "agent_message_chunk", "content": {"text": "Half"}}));
        turn.save().unwrap();
        drop(turn);
        recover(&dir.0);
        let after = read_session_file(&path).unwrap();
        assert!(after.get("running").is_none());
        let reply = after["messages"][1]["Agent"]["content"].to_string();
        assert!(reply.contains("Half") && reply.contains("not sent again"), "{reply}");
        recover(&dir.0);
        assert_eq!(read_session_file(&path).unwrap(), after);
    }

    #[test]
    fn chats_are_found_by_project_agent_and_name_until_closed() {
        let dir = temp();
        assert!(find(&dir.0, "/repo", "codex", "main").is_none());
        let chat = create(Owner::Daemon, &dir.0, "/repo", "codex", "main").unwrap();
        assert_eq!(Owner::of(&chat.record_id), Some(Owner::Daemon));
        assert_eq!(find(&dir.0, "/repo", "codex", "main").unwrap().record_id, chat.record_id);
        for (project, agent, name) in [("/other", "codex", "main"), ("/repo", "claude", "main"), ("/repo", "codex", "side")] {
            assert!(find(&dir.0, project, agent, name).is_none());
        }
        fs::write(dir.0.join(format!("{}.ce-ade-closed", chat.record_id)), "true").unwrap();
        assert!(find(&dir.0, "/repo", "codex", "main").is_none());
    }

    #[test]
    fn an_older_chat_file_still_loads_and_saves_the_current_record_id() {
        let dir = temp();
        fs::create_dir_all(&dir.0).unwrap();
        let id = "chat-old";
        let path = dir.0.join(format!("{id}.json"));
        fs::write(&path, json!({
            "acpx_record_id": id, "name": "main", "cwd": "/repo", "agent_command": "ce-ade codex",
            "closed": false, "created_at": "2026-01-01T00:00:00Z", "last_used_at": "2026-01-01T00:00:00Z",
            "messages": []
        }).to_string()).unwrap();
        assert_eq!(read_session_header(&path).unwrap().record_id, id);
        assert_eq!(find(&dir.0, "/repo", "codex", "main").unwrap().record_id, id);
        let turn = Turn::begin(path.clone(), "Hi", "turn").unwrap();
        turn.finish(None).unwrap();
        let saved = read_session_file(&path).unwrap();
        assert_eq!(saved["record_id"], id);
        assert!(saved.get("acpx_record_id").is_none());
        let chat = create(Owner::Daemon, &dir.0, "/repo", "codex", "fresh").unwrap();
        let written = read_session_file(&dir.0.join(format!("{}.json", chat.record_id))).unwrap();
        assert_eq!(written["record_id"], chat.record_id);
        assert!(written.get("acpx_record_id").is_none());
    }

    #[test]
    fn an_older_chat_file_keeps_its_paseo_handle() {
        let dir = temp();
        fs::create_dir_all(&dir.0).unwrap();
        let id = "chat-old-link";
        let path = dir.0.join(format!("{id}.json"));
        let handle = json!({"sessionId": "existing"});
        fs::write(&path, json!({
            "record_id": id, "name": "main", "cwd": "/repo", "agent_command": "ce-ade codex",
            "closed": false, "created_at": "2026-01-01T00:00:00Z", "last_used_at": "2026-01-01T00:00:00Z",
            "paseo": {"agentId": "agent", "handle": handle},
            "messages": []
        }).to_string()).unwrap();
        let turn = Turn::begin(path.clone(), "Hi", "turn").unwrap();
        assert_eq!(turn.link().handle.as_ref(), Some(&handle));
        turn.finish(None).unwrap();
        let saved = read_session_file(&path).unwrap();
        assert_eq!(saved["link"]["handle"], handle);
        assert!(saved.get("paseo").is_none());
        assert_eq!(super::link(&path).handle.as_ref(), Some(&handle));
    }
}
