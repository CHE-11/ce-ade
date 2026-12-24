use super::*;

#[derive(Clone, Hash, PartialEq, Eq)]
pub(crate) struct Scope {
    project: String,
    session: String,
    policy_revision: u64,
}

// A reviewer may authorize only the exact current operation. Never grant
// session-wide permissions, altered commands or sandbox/network amendments.
pub(crate) enum Review<'a> {
    Command {
        cwd: &'a str,
        command: &'a str,
        item: &'a str,
    },
    Files {
        item: &'a str,
    },
}

fn review_request<'a>(
    packet: &'a Value,
    scope: &Scope,
    thread: &str,
    turn: Option<&str>,
) -> Option<Review<'a>> {
    let p = &packet["params"];
    if p["threadId"] != thread
        || p["turnId"] != turn?
        || !(packet["id"].is_i64() || packet["id"].as_str().is_some_and(|s| !s.trim().is_empty()))
        || !p["proposedExecpolicyAmendment"].is_null()
        || !p["proposedNetworkPolicyAmendments"].is_null()
        || (!p["availableDecisions"].is_null()
            && !p["availableDecisions"]
                .as_array()
                .is_some_and(|options| options.iter().any(|option| option == "accept")))
        || !p["networkApprovalContext"].is_null()
        || !p["additionalPermissions"].is_null()
        || !p["grantRoot"].is_null()
        || !p["environmentId"].is_null()
        || (p.get("kind").is_some() && p["kind"] != "command")
    {
        return None;
    }
    let item = p["itemId"].as_str().filter(|s| !s.is_empty())?;
    match packet["method"].as_str()? {
        "item/commandExecution/requestApproval" if p["cwd"] == scope.project => {
            let command = p["command"].as_str().filter(|s| !s.trim().is_empty())?;
            Some(Review::Command {
                cwd: p["cwd"].as_str()?,
                command,
                item,
            })
        }
        "item/fileChange/requestApproval" => Some(Review::Files { item }),
        _ => None,
    }
}

// Only include user-facing text. Tool arguments, media, metadata and
// structured results may carry private data or duplicate the text.
fn tool_output(item: &Value) -> Option<String> {
    let mut parts = Vec::new();
    let (blocks, tag) = match item["type"].as_str()? {
        "mcpToolCall" => (&item["result"]["content"], "text"),
        "dynamicToolCall" => (&item["contentItems"], "inputText"),
        _ => return item["aggregatedOutput"].as_str().map(str::to_owned),
    };
    for block in blocks.as_array().into_iter().flatten() {
        if block["type"] == tag
            && let Some(text) = block["text"].as_str()
        {
            parts.push(text);
        }
    }
    if let Some(message) = item["error"]["message"].as_str() {
        parts.push(message);
    }
    (!parts.is_empty()).then(|| parts.join("\n"))
}

fn tool_update(method: &str, item: &Value) -> Option<Value> {
    let id = item["id"].as_str().filter(|id| !id.is_empty())?;
    let (kind, title) = match item["type"].as_str()? {
        "commandExecution" => ("execute", item["command"].as_str().unwrap_or("Command")),
        "fileChange" => ("edit", "File changes"),
        "mcpToolCall" | "dynamicToolCall" => ("other", item["tool"].as_str().unwrap_or("Tool")),
        "webSearch" => ("search", "Web search"),
        _ => return None,
    };
    let started = method == "item/started";
    let status = if started {
        "in_progress"
    } else if matches!(
        item["status"].as_str(),
        Some("failed" | "declined" | "cancelled")
    ) || item["exitCode"].as_i64().is_some_and(|code| code != 0)
        || item["success"] == false
        || !item["error"].is_null()
    {
        "failed"
    } else {
        "completed"
    };
    let mut update = json!({
        "sessionUpdate":if started {"tool_call"} else {"tool_call_update"},
        "toolCallId":id,"kind":kind,"title":title,"status":status
    });
    if let Some(output) = tool_output(item) {
        update["content"] = json!([{"type":"content","content":{"type":"text","text":output}}]);
    }
    Some(json!({"method":"session/update","params":{"update":update}}))
}

// Keep tool updates in their original position, even when tools finish out
// of order. Persist display fields only, never raw protocol or approval data.
#[derive(Default)]
struct Transcript {
    rows: Vec<Value>,
    tools: std::collections::HashMap<String, usize>,
    text: String,
}

impl Transcript {
    fn flush(&mut self, turn: &str) {
        if !self.text.is_empty() {
            self.rows.push(
                json!({"kind":"message","id":format!("native-message-{turn}-{}",self.rows.len()),
                "text":std::mem::take(&mut self.text)}),
            );
        }
    }
    fn observe(&mut self, turn: &str, update: &Value) {
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.text.push_str(text);
                }
            }
            Some("tool_call" | "tool_call_update") => {
                let Some(id) = update["toolCallId"].as_str() else {
                    return;
                };
                let index = if let Some(index) = self.tools.get(id) {
                    *index
                } else {
                    self.flush(turn);
                    let n = self.rows.len();
                    self.tools.insert(id.to_owned(), n);
                    self.rows
                        .push(json!({"kind":"tool","id":format!("native-tool-{turn}-{n}"),
                        "title":update["title"],"toolKind":update["kind"],"status":"in_progress"}));
                    n
                };
                let row = &mut self.rows[index];
                if row["status"] != "in_progress" {
                    return;
                }
                row["status"] = update["status"].clone();
                if let Some(output) = update
                    .pointer("/content/0/content/text")
                    .and_then(Value::as_str)
                {
                    row["output"] = json!(output);
                }
            }
            _ => {}
        }
    }
    fn finish(mut self, turn: &str) -> Vec<Value> {
        self.flush(turn);
        for row in &mut self.rows {
            if row["status"] == "in_progress" {
                row["status"] = json!("failed");
            }
        }
        self.rows
    }
}

pub(crate) struct Thread<W> {
    scope: Scope,
    client: Client<W>,
    id: String,
    last_used: Instant,
}

impl<W: Write> Thread<W> {
    fn load(
        mut client: Client<W>,
        scope: Scope,
        resume: Option<&str>,
        deadline: Instant,
    ) -> Result<Self, String> {
        let mut params = json!({"cwd":scope.project,"approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":"read-only"});
        let method = if let Some(id) = resume {
            params["threadId"] = json!(id);
            "thread/resume"
        } else {
            "thread/start"
        };
        let result = client.request(method, params, deadline)?;
        // Validate the effective configuration before a prompt can leave the
        // client. A resumed thread can have inherited different defaults.
        if result["cwd"] != scope.project
            || result["approvalPolicy"] != "on-request"
            || result["approvalsReviewer"] != "user"
            || result["sandbox"]["type"] != "readOnly"
            || result["sandbox"]
                .get("networkAccess")
                .is_some_and(|value| value != false)
        {
            return Err("Codex did not confirm the requested read-only scope.".into());
        }
        let id = result["thread"]["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Missing thread id")?
            .to_owned();
        if resume.is_some_and(|expected| expected != id) {
            return Err("Unexpected resumed thread".into());
        }
        Ok(Self {
            scope,
            client,
            id,
            last_used: Instant::now(),
        })
    }

    fn available(&self, scope: &Scope, viewed: bool, now: Instant) -> bool {
        !self.client.failed
            && &self.scope == scope
            && now.saturating_duration_since(self.last_used)
                < Duration::from_secs(if viewed { 480 } else { 120 })
    }

    #[cfg(test)]
    fn submit(
        &mut self,
        scope: &Scope,
        text: &str,
        model: &str,
        effort: &str,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
        emit: impl FnMut(Value),
    ) -> Result<String, String> {
        self.submit_reviewed(
            scope,
            text,
            model,
            effort,
            deadline,
            cancelled,
            emit,
            |_| Ok(()),
            |_| false,
        )
    }

    fn submit_reviewed(
        &mut self,
        scope: &Scope,
        text: &str,
        model: &str,
        effort: &str,
        deadline: Instant,
        cancelled: impl Fn() -> bool,
        mut emit: impl FnMut(Value),
        mut acknowledge: impl FnMut(&str) -> Result<(), String>,
        mut review: impl FnMut(Review<'_>) -> bool,
    ) -> Result<String, String> {
        if &self.scope != scope || cancelled() {
            return Err("Turn not submitted".into());
        }
        let start=self.client.begin("turn/start",json!({
            "threadId":self.id, "input":[{"type":"text","text":text}],
            "model":model,"effort":effort,"approvalPolicy":"on-request","sandboxPolicy":{"type":"readOnly","networkAccess":false}
        }))?;
        let mut turn = None;
        let mut interrupted = false;
        // Store wire frames until we know which turn owns them. A count
        // alone would permit 128 expanded trees of up to 16 MiB each.
        let mut early = std::collections::VecDeque::<Vec<u8>>::new();
        let mut remaining = 1024 * 1024usize;
        // Some providers send only a final item or omit the last delta.
        // Reconcile by item, since a turn can contain multiple messages.
        let mut messages = std::collections::HashMap::<String, Option<String>>::new();
        loop {
            if let Some(id) = &turn
                && cancelled()
                && !interrupted
            {
                self.client
                    .begin("turn/interrupt", json!({"threadId":self.id,"turnId":id}))?;
                interrupted = true;
            }
            let (packet, line) = if turn.is_some() && !early.is_empty() {
                let line = early.pop_front().unwrap();
                let packet = serde_json::from_slice(&line).map_err(|e| e.to_string())?;
                (packet, line)
            } else {
                let Some(message) = self.client.receive(deadline)? else {
                    continue;
                };
                message
            };
            if packet.get("id").is_some() && packet.get("method").is_some() {
                if !interrupted
                    && let Some(request) = review_request(&packet, scope, &self.id, turn.as_deref())
                    && !cancelled()
                    && review(request)
                    && !cancelled()
                    && Instant::now() < deadline
                {
                    self.client
                        .write(json!({"id":packet["id"],"result":{"decision":"accept"}}))?;
                } else {
                    self.client.reject_request(&packet)?;
                }
                continue;
            }
            if packet["id"] == start && turn.is_none() {
                let Some(id) = packet["result"]["turn"]["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                else {
                    self.client.failed = true;
                    return Err("Unconfirmed turn. Check history before retrying.".into());
                };
                acknowledge(id)?;
                turn = Some(id.to_owned());
                continue;
            }
            let p = &packet["params"];
            if p["threadId"] != self.id {
                continue;
            }
            let Some(id) = &turn else {
                if early.len() >= 128 || line.len() > remaining {
                    self.client.failed = true;
                    return Err("Too many notifications before acknowledgment.".into());
                }
                remaining -= line.len();
                early.push_back(line);
                continue;
            };
            let method = packet["method"].as_str().unwrap_or_default();
            let actual = if method == "turn/completed" {
                &p["turn"]["id"]
            } else {
                &p["turnId"]
            };
            if actual.as_str() != Some(id.as_str()) {
                continue;
            }
            let mut text = p["delta"].as_str().unwrap_or_default();
            let update = match method {
                "item/completed" if p["item"]["type"] == "agentMessage" => {
                    let item = &p["item"];
                    let Some(key) = item["id"].as_str().filter(|key| !key.is_empty()) else {
                        continue;
                    };
                    let Some(prefix) = messages
                        .insert(key.to_owned(), None)
                        .unwrap_or_else(|| Some(String::new()))
                    else {
                        continue;
                    };
                    text = item["text"]
                        .as_str()
                        .and_then(|full| full.strip_prefix(&prefix))
                        .ok_or("Inconsistent Codex message. Check history before retrying.")?;
                    "agent_message_chunk"
                }
                "item/started" | "item/completed" => {
                    if let Some(event) = tool_update(method, &p["item"]) {
                        emit(event);
                    }
                    continue;
                }
                "item/agentMessage/delta" => {
                    if let Some(key) = p["itemId"].as_str().filter(|key| !key.is_empty()) {
                        let Some(prefix) = messages
                            .entry(key.to_owned())
                            .or_insert_with(|| Some(String::new()))
                        else {
                            continue;
                        };
                        prefix.push_str(text);
                    }
                    "agent_message_chunk"
                }
                "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                    "agent_thought_chunk"
                }
                "turn/completed" => {
                    self.last_used = Instant::now();
                    return match p["turn"]["status"].as_str() {
                        Some("completed") => Ok("done".into()),
                        Some("interrupted") => Ok("cancelled".into()),
                        Some("failed") => Ok("failed".into()),
                        _ => Err("Codex turn failed.".into()),
                    };
                }
                _ => continue,
            };
            if !text.is_empty() {
                emit(json!({"method":"session/update","params":{"update":{
                    "sessionUpdate":update,"content":{"type":"text","text":text}
                }}}));
            }
        }
    }
}

// Require an authoritative binding before warm reuse. Persist the new ID
// before sending any text so a lost acknowledgement cannot fork the chat.
fn run_scoped<W: Write + Send + 'static>(
    pool: &lifecycle::Pool<Scope, Thread<W>>,
    scope: Scope,
    binding: Option<&str>,
    viewed: bool,
    deadline: Instant,
    connect: impl FnOnce() -> Result<Client<W>, String>,
    bind: impl FnOnce(&str) -> Result<(), String>,
    run: impl FnOnce(&mut Thread<W>) -> Result<String, String>,
) -> Result<String, String> {
    let mut lease = pool.acquire(scope.clone())?;
    if let Some(thread) = &lease.runtime {
        if binding != Some(thread.id.as_str()) {
            return Err("Conversation binding changed. Refresh history.".into());
        }
        if !thread.available(&scope, viewed, Instant::now()) {
            lease.runtime = None;
        }
    }
    if lease.runtime.is_none() {
        let thread = Thread::load(connect()?, scope, binding, deadline)?;
        if binding.is_none() {
            bind(&thread.id)?;
        }
        lease.runtime = Some(thread);
    }
    let thread = lease.runtime.as_mut().unwrap();
    let outcome = run(thread)?;
    if !thread.client.failed {
        lease.release();
    }
    Ok(outcome)
}

fn recovered_rows(
    snapshot: &Value,
    thread: &str,
    provider: &str,
    local: &str,
) -> Result<Vec<Value>, String> {
    let error = "Native turn is not confirmed. No prompt was sent.";
    if snapshot["thread"]["id"] != thread {
        return Err(error.into());
    }
    let mut matches = snapshot["thread"]["turns"]
        .as_array()
        .ok_or(error)?
        .iter()
        .filter(|t| t["id"] == provider);
    let turn = matches.next().ok_or(error)?;
    if matches.next().is_some()
        || !matches!(
            turn["status"].as_str(),
            Some("completed" | "interrupted" | "failed")
        )
    {
        return Err(error.into());
    }
    let mut transcript = Transcript::default();
    for item in turn["items"].as_array().ok_or(error)? {
        if item["type"] == "agentMessage" {
            transcript
                .text
                .push_str(item["text"].as_str().ok_or(error)?);
            transcript.flush(local);
        } else if let Some(event) = tool_update("item/completed", item) {
            transcript.observe(local, &event["params"]["update"]);
        }
    }
    Ok(transcript.finish(local))
}

pub(crate) fn dispatch<W: Write + Send + 'static>(
    pool: &lifecycle::Pool<Scope, Thread<W>>,
    path: &std::path::Path,
    request: &crate::agents::PromptRequest,
    input: &str,
    deadline: Instant,
    connect: impl FnOnce() -> Result<Client<W>, String>,
    cancelled: impl Fn() -> bool,
    mut emit: impl FnMut(Value),
    review: impl FnMut(Review<'_>) -> bool,
) -> Result<String, String> {
    if !crate::agents::native::select(request, true) {
        return Err("Unsupported native conversation scope.".into());
    }
    let record = request
        .record_id
        .as_deref()
        .ok_or("Missing native record.")?;
    let model = request.model.as_deref().ok_or("Missing native model.")?;
    let effort = request
        .thinking
        .as_deref()
        .ok_or("Missing native reasoning level.")?;
    let scope = Scope {
        project: request.project.clone(),
        session: record.to_owned(),
        policy_revision: 1,
    };
    let owner = json!([
        scope.project,
        request.agent,
        request.session,
        request.permission_mode,
        scope.policy_revision,
        request.work_mode
    ])
    .to_string();
    let mut db = bindings::Bindings::open(path)?;
    if let Some((thread, local, provider, question)) = db.recovery(record, &owner)? {
        // Hold the same exclusive lease as normal dispatch. Never treat a
        // recovery attempt as permission to submit the incoming prompt.
        let _lease = pool.acquire(scope.clone())?;
        if cancelled() {
            return Err("Recovery cancelled.".into());
        }
        let mut loaded = Thread::load(connect()?, scope, Some(&thread), deadline)?;
        let snapshot = loaded.client.request(
            "thread/read",
            json!({"threadId":thread,"includeTurns":true}),
            deadline,
        )?;
        let rows = recovered_rows(&snapshot, &thread, &provider, &local)?;
        db.complete_rows(record, &local, &question, rows)?;
        return Err("Recovered the previous native turn. Reopen the chat to review it. Your new prompt was not sent.".into());
    }
    let binding = db.lookup(record, &owner)?;
    if cancelled() {
        return Err("Turn cancelled before startup.".into());
    }
    run_scoped(
        pool,
        scope.clone(),
        binding.as_deref(),
        true,
        deadline,
        connect,
        // Claim the binding and turn together below for both new and resumed threads.
        |_| Ok(()),
        |thread| {
            if cancelled() || Instant::now() >= deadline {
                return Err("Turn stopped before dispatch.".into());
            }
            db.claim(
                record,
                &owner,
                &thread.id,
                &request.turn_id,
                binding.is_none(),
            )?;
            let mut transcript = Transcript::default();
            let result = thread.submit_reviewed(
                &scope,
                &request.prompt,
                model,
                effort,
                deadline,
                cancelled,
                |message| {
                    transcript.observe(&request.turn_id, &message["params"]["update"]);
                    emit(message);
                },
                |id| db.acknowledge(record, &request.turn_id, id, input),
                review,
            )?;
            db.complete_rows(
                record,
                &request.turn_id,
                input,
                transcript.finish(&request.turn_id),
            )?;
            if result == "failed" {
                return Err("Codex reported a failed turn. Check history before retrying.".into());
            }
            Ok(result)
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn acknowledged_disconnect_recovers_exact_terminal_turn_without_replay() {
        let dir = tempfile::tempdir_in(".").unwrap();
        let path = dir.path().join("interrupted.sqlite");
        let req:crate::agents::PromptRequest=serde_json::from_value(json!({
            "turnId":"local","project":"fixture","agent":"codex","session":"main","recordId":"r",
            "prompt":"question","permissionMode":"read-project-ask","model":"example","thinking":"low","workMode":"simple"
        })).unwrap();
        let pool = lifecycle::Pool::start(1).unwrap();
        let run = |result: Value| {
            let mut frames = setup();
            frames.push(json!({"id":3,"result":result}));
            dispatch(
                &pool,
                &path,
                &req,
                "question",
                deadline(),
                || Ok(connect(frames)),
                || false,
                |_| panic!("unexpected event"),
                |_| false,
            )
            .unwrap_err()
        };
        run(json!({"turn":{"id":"ack"}}));
        for (thread, id, status) in [
            ("other", "ack", "completed"),
            ("one", "wrong", "completed"),
            ("one", "ack", "inProgress"),
        ] {
            assert!(
                run(json!({"thread":{"id":thread,"turns":[{"id":id,"status":status,"items":[]}]}}))
                    .contains("not confirmed")
            );
        }
        assert!(run(json!({"thread":{"id":"one","turns":[{"id":"ack","status":"completed","items":[
            {"type":"userMessage","text":"hidden"},{"type":"agentMessage","text":"recovered"}
        ]}]}})).contains("not sent"));
        let history = bindings::history(&path, "r", "fixture", "main", None, None)
            .unwrap()
            .unwrap();
        assert_eq!(history["entries"][1]["text"], "recovered");
        assert!(!history.to_string().contains("hidden"));
        pool.shutdown();
    }
    #[test]
    fn refuse_mismatched_effective_policy_on_start_and_resume() {
        for resume in [None, Some("one")] {
            for (key, value) in [
                ("cwd", json!("another")),
                ("approvalPolicy", json!("never")),
                ("approvalsReviewer", json!("auto_review")),
                ("sandbox", json!({"type":"workspaceWrite"})),
                ("sandbox", json!({"type":"readOnly","networkAccess":true})),
                ("sandbox", Value::Null),
            ] {
                let mut frames = setup();
                frames[1]["result"][key] = value;
                assert!(Thread::load(connect(frames), scope(), resume, deadline()).is_err());
            }
        }
    }

    #[test]
    fn simulated_mixed_turn_reopens_in_order_and_defers_output() {
        let dir = tempfile::tempdir_in(".").unwrap();
        let path = dir.path().join("native.sqlite");
        let mut req:crate::agents::PromptRequest=serde_json::from_value(json!({
            "turnId":"mixed","project":"fixture","agent":"codex","session":"main","recordId":"r",
            "prompt":"question","permissionMode":"read-project-ask","model":"example","thinking":"low","workMode":"simple"
        })).unwrap();
        let pool = lifecycle::Pool::start(1).unwrap();
        req.work_mode = Some("agent".into());
        assert!(
            dispatch::<Vec<u8>>(
                &pool,
                &path,
                &req,
                "question",
                deadline(),
                || panic!("unexpected launch"),
                || false,
                |_| {},
                |_| false
            )
            .is_err()
        );
        assert!(!path.exists());
        req.work_mode = Some("simple".into());
        let mut frames = setup();
        let output = "x".repeat(9000);
        let item = |method: &str, id: &str, code: i64, text: &str| {
            json!({"method":method,"params":{
            "threadId":"one","turnId":"t","item":{"id":id,"type":"commandExecution","command":"example",
            "exitCode":code,"aggregatedOutput":text,"private":"omit-me"}}})
        };
        let delta = |s: &str| json!({"method":"item/agentMessage/delta","params":{"threadId":"one","turnId":"t","delta":s}});
        frames.extend([
            json!({"id":3,"result":{"turn":{"id":"t"}}}),
            delta("before"),item("item/started","a",0,""),item("item/started","b",0,""),
            item("item/completed","b",1,"failure"),delta("after"),item("item/completed","a",0,&output),
            item("item/completed","a",0,"duplicate"),delta("!"),
            json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}})
        ]);
        dispatch(
            &pool,
            &path,
            &req,
            "question",
            deadline(),
            || Ok(connect(frames)),
            || false,
            |_| {},
            |_| false,
        )
        .unwrap();
        pool.shutdown();
        let page = bindings::history(&path, "r", "fixture", "main", None, None)
            .unwrap()
            .unwrap();
        let rows = page["entries"].as_array().unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[1]["text"], "before");
        assert_eq!(rows[3]["status"], "failed");
        assert_eq!(rows[3]["output"], "failure");
        assert_eq!(rows[4]["text"], "after!");
        assert!(!page.to_string().contains("omit-me"));
        assert!(rows[2].get("output").is_none());
        let mut pointer = rows[2]["deferred"].clone();
        let read = |project: &str, p: &Value| bindings::detail(&path, "r", project, "main", p);
        assert_eq!(
            read("fixture", &pointer).unwrap().unwrap()["entries"][0]["output"],
            output
        );
        assert!(read("other", &pointer).is_err());
        pointer["id"] = json!("stale");
        assert!(read("fixture", &pointer).is_err());
    }
    #[test]
    fn durable_dispatch_resumes_after_eviction_and_stops_after_lost_ack() {
        let dir = tempfile::tempdir_in(".").unwrap();
        let path = dir.path().join("threads.sqlite");
        let mut req:crate::agents::PromptRequest = serde_json::from_value(json!({
        "turnId":"first","project":"fixture","agent":"codex","session":"main","recordId":"rec",
        "prompt":"question","permissionMode":"read-project-ask","model":"example","thinking":"low","workMode":"simple"
    })).unwrap();
        let pool = lifecycle::Pool::start(1).unwrap();
        pool.configure(Duration::ZERO);
        let mut frames = setup();
        frames.extend([
        json!({"id":3,"result":{"turn":{"id":"t"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"one","turnId":"t","delta":"answer"}}),
        json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}}),
    ]);
        let run = |req: &crate::agents::PromptRequest, frames: Option<Vec<Value>>| {
            dispatch(
                &pool,
                &path,
                req,
                "question",
                deadline(),
                || Ok(connect(frames.expect("unexpected launch"))),
                || false,
                |_| {},
                |_| false,
            )
        };
        assert_eq!(run(&req, Some(frames)).unwrap(), "done");
        let text = bindings::history(&path, "rec", "fixture", "main", None, Some(2))
            .unwrap()
            .unwrap();
        assert_eq!(text["entries"][1]["text"], "answer");
        req.turn_id = "second".into();
        req.project = "other".into();
        assert!(run(&req, None).is_err());
        req.project = "fixture".into();
        assert!(run(&req, Some(setup())).is_err());
        req.turn_id = "third".into();
        assert!(run(&req, None).unwrap_err().contains("Unconfirmed"));
        pool.shutdown();
    }

    #[test]
    fn pooled_turns_require_binding_and_retire_uncertain_connections() {
        let pool = lifecycle::Pool::start(1).unwrap();
        pool.configure(Duration::from_secs(300));
        let mut frames = setup();
        for id in 3..5 {
            frames.extend([
            json!({"id":id,"result":{"turn":{"id":"t"}}}),
            json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}}),
        ]);
        }
        let mut frames = Some(frames);
        let bound = std::cell::Cell::new(false);
        for i in 0..3 {
            let result = run_scoped(
                &pool,
                scope(),
                (i != 0).then_some("one"),
                true,
                deadline(),
                || Ok(connect(frames.take().expect("duplicate launch"))),
                |id| {
                    assert_eq!(id, "one");
                    assert!(!bound.replace(true));
                    Ok(())
                },
                |thread| {
                    assert!(bound.get());
                    assert!(pool.acquire(scope()).is_err());
                    thread.submit(
                        &scope(),
                        "question",
                        "model",
                        "low",
                        deadline(),
                        || false,
                        |_| {},
                    )
                },
            );
            assert_eq!(result.is_ok(), i < 2);
        }
        assert!(pool.acquire(scope()).unwrap().runtime.is_none());
        let result = run_scoped(
            &pool,
            scope(),
            None,
            true,
            deadline(),
            || Ok(connect(setup())),
            |_| Err("binding failed".into()),
            |_| panic!("submitted without binding"),
        );
        assert_eq!(result.unwrap_err(), "binding failed");
        pool.shutdown();
    }

    #[test]
    fn tool_text_survives_recovery_without_private_payloads() {
        let items = json!([
            {"type":"mcpToolCall","id":"a","tool":"lookup","result":{"content":[
                {"type":"text","text":"one"},{"type":"image","data":"private"},
                {"type":"text","text":"two"}],"structuredContent":{"token":"private"}}},
            {"type":"dynamicToolCall","id":"b","tool":"preview","success":false,
             "contentItems":[{"type":"inputImage","imageUrl":"private"},{"type":"inputText","text":"bad input"}]},
            {"type":"mcpToolCall","id":"c","tool":"lookup","error":{"message":"offline","data":"private"}}
        ]);
        let snapshot =
            json!({"thread":{"id":"one","turns":[{"id":"t","status":"completed","items":items}]}});
        let rows = recovered_rows(&snapshot, "one", "t", "local").unwrap();
        assert_eq!(rows[0]["output"], "one\ntwo");
        assert_eq!(rows[1]["output"], "bad input");
        assert_eq!(rows[1]["status"], "failed");
        assert_eq!(rows[2]["output"], "offline");
        assert!(!json!(rows).to_string().contains("private"));
    }

    #[test]
    fn final_messages_fill_missing_deltas_once_per_item() {
        let mut frames = setup();
        let complete = |key: &str, text: &str| {
            json!({"method":"item/completed","params":{
            "threadId":"one","turnId":"t","item":{"type":"agentMessage","id":key,"text":text}}})
        };
        let delta = json!({"method":"item/agentMessage/delta","params":{
            "threadId":"one","turnId":"t","itemId":"a","delta":"café"}});
        frames.extend([
            json!({"id":3,"result":{"turn":{"id":"t"}}}),delta.clone(),
            complete("a","café!"),complete("a","café!"),delta,complete("b","done"),
            json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}})
        ]);
        let mut thread = Thread::load(connect(frames), scope(), None, deadline()).unwrap();
        let mut chunks = Vec::new();
        thread
            .submit(
                &scope(),
                "q",
                "model",
                "low",
                deadline(),
                || false,
                |e| chunks.push(e["params"]["update"]["content"]["text"].clone()),
            )
            .unwrap();
        assert_eq!(json!(chunks), json!(["café", "!", "done"]));
    }

    #[test]
    fn early_notification_budget_retires_connection_without_replay() {
        for (count, size) in [(129, 1), (2, 524288)] {
            let mut frames = setup();
            frames.extend((0..count).map(|_| {
                json!({"method":"item/agentMessage/delta",
                "params":{"threadId":"one","turnId":"t","delta":"a".repeat(size)}})
            }));
            let mut thread = Thread::load(connect(frames), scope(), None, deadline()).unwrap();
            let error = thread
                .submit(
                    &scope(),
                    "q",
                    "model",
                    "low",
                    deadline(),
                    || false,
                    |_| panic!(),
                )
                .unwrap_err();
            assert!(error.contains("before acknowledgment"));
            assert!(thread.client.failed);
            assert_eq!(
                sent(&thread)
                    .iter()
                    .filter(|v| v["method"] == "turn/start")
                    .count(),
                1
            );
        }
    }

    #[test]
    fn reviews_are_turn_scoped_and_tools_keep_their_identity() {
        let mut frames = setup();
        let approval = json!({"id":3,"method":"item/commandExecution/requestApproval",
        "params":{"threadId":"one","turnId":"t","itemId":"cmd","command":"example","cwd":"fixture"}});
        frames.push(approval.clone());
        frames.push(json!({"id":3,"result":{"turn":{"id":"t"}}}));
        for key in [
            "threadId",
            "turnId",
            "cwd",
            "additionalPermissions",
            "networkApprovalContext",
            "kind",
            "environmentId",
        ] {
            let mut wrong = approval.clone();
            wrong["params"][key] = json!("other");
            frames.push(wrong);
        }
        frames.push(approval);
        frames.push(json!({"id":9,"method":"item/fileChange/requestApproval",
        "params":{"threadId":"one","turnId":"t","itemId":"edit"}}));
        for method in ["item/started", "item/completed"] {
            frames.push(
                json!({"method":method,"params":{"threadId":"one","turnId":"t",
            "item":{"type":"commandExecution","id":"cmd","command":"example","exitCode":1}}}),
            );
        }
        frames.push(json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}}));
        let mut thread = Thread::load(connect(frames), scope(), None, deadline()).unwrap();
        let mut events = Vec::new();
        let mut reviews = 0;
        thread
            .submit_reviewed(
                &scope(),
                "question",
                "model",
                "low",
                deadline(),
                || false,
                |e| events.push(e["params"]["update"].clone()),
                |_| Ok(()),
                |request| {
                    reviews += 1;
                    match request {
                        Review::Command { cwd, command, item } => {
                            assert_eq!((cwd, command, item), ("fixture", "example", "cmd"));
                            true
                        }
                        Review::Files { item } => {
                            assert_eq!(item, "edit");
                            false
                        }
                    }
                },
            )
            .unwrap();
        assert_eq!(reviews, 2);
        let packets = sent(&thread);
        assert_eq!(
            packets
                .iter()
                .filter(|p| p["result"]["decision"] == "accept")
                .count(),
            1
        );
        assert_eq!(
            packets
                .iter()
                .filter(|p| p["result"]["decision"] == "decline")
                .count(),
            9
        );
        assert_eq!(events.len(), 2);
        assert!(events.iter().all(|e| e["toolCallId"] == "cmd"));
        assert_eq!(events[0]["status"], "in_progress");
        assert_eq!(events[1]["status"], "failed");
    }

    fn scope() -> Scope {
        Scope {
            project: "fixture".into(),
            session: "test".into(),
            policy_revision: 1,
        }
    }
    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }
    fn connect(frames: Vec<Value>) -> Client<Vec<u8>> {
        let mut input = String::new();
        for frame in frames {
            input.push_str(&format!("{frame}\n"));
        }
        Client::connect(
            Vec::new(),
            std::io::Cursor::new(input.into_bytes()),
            deadline(),
        )
        .unwrap()
    }
    fn setup() -> Vec<Value> {
        vec![
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"thread":{"id":"one"},"cwd":"fixture","approvalPolicy":"on-request",
                "approvalsReviewer":"user","sandbox":{"type":"readOnly","networkAccess":false}}}),
        ]
    }
    fn sent(thread: &Thread<Vec<u8>>) -> Vec<Value> {
        std::str::from_utf8(&thread.client.input)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }
    #[test]
    fn reuse_and_correlate_even_before_turn_ack() {
        let mut frames = setup();
        for n in 3..5 {
            frames.extend([
            json!({"method":"item/agentMessage/delta","params":{"threadId":"other","turnId":"t","delta":"wrong"}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"one","turnId":"old","delta":"late"}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"one","turnId":"t","delta":"hello"}}),
            json!({"id":n,"method":"item/commandExecution/requestApproval","params":{}}),
            json!({"id":n,"result":{"turn":{"id":"t"}}}),
            json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"t","status":"completed"}}}),
        ]);
        }
        let mut thread = Thread::load(connect(frames), scope(), None, deadline()).unwrap();
        let mut events = vec![];
        for _ in 0..2 {
            assert_eq!(
                thread
                    .submit(
                        &scope(),
                        "question",
                        "model",
                        "low",
                        deadline(),
                        || false,
                        |e| events.push(e)
                    )
                    .unwrap(),
                "done"
            );
        }
        assert_eq!(events.len(), 2);
        assert!(
            events
                .iter()
                .all(|v| v["params"]["update"]["content"]["text"] == "hello")
        );
        let out = sent(&thread);
        assert_eq!(
            out.iter().filter(|p| p["method"] == "initialize").count(),
            1
        );
        assert_eq!(
            out.iter().filter(|p| p["method"] == "thread/start").count(),
            1
        );
        assert_eq!(
            out.iter().filter(|p| p["method"] == "turn/start").count(),
            2
        );
        assert_eq!(
            out.iter()
                .filter(|p| p["result"]["decision"] == "decline")
                .count(),
            2
        );
        assert!(thread.available(&scope(), true, thread.last_used + Duration::from_secs(300)));
        assert!(!thread.available(&scope(), false, thread.last_used + Duration::from_secs(120)));
        assert!(!thread.available(&scope(), true, thread.last_used + Duration::from_secs(480)));
    }
    #[test]
    fn resume_and_cancel_only_acknowledged_turn() {
        let mut frames = setup();
        frames.extend([
        json!({"id":3,"result":{"turn":{"id":"our-turn"}}}),
        json!({"method":"turn/completed","params":{"threadId":"one","turn":{"id":"our-turn","status":"interrupted"}}}),
    ]);
        let mut thread = Thread::load(connect(frames), scope(), Some("one"), deadline()).unwrap();
        let flag = std::cell::Cell::new(false);
        assert_eq!(
            thread
                .submit(
                    &scope(),
                    "question",
                    "model",
                    "low",
                    deadline(),
                    || flag.replace(true),
                    |_| {}
                )
                .unwrap(),
            "cancelled"
        );
        let out = sent(&thread);
        assert_eq!(out[2]["method"], "thread/resume");
        assert_eq!(out.last().unwrap()["params"]["turnId"], "our-turn");
    }
    #[test]
    fn reject_scope_changes_and_never_replay_after_disconnect() {
        let mut thread = Thread::load(connect(setup()), scope(), None, deadline()).unwrap();
        for other in [
            Scope {
                project: "different".into(),
                ..scope()
            },
            Scope {
                policy_revision: 2,
                ..scope()
            },
        ] {
            assert!(
                thread
                    .submit(
                        &other,
                        "question",
                        "model",
                        "low",
                        deadline(),
                        || false,
                        |_| {}
                    )
                    .is_err()
            );
        }
        for _ in 0..2 {
            assert!(
                thread
                    .submit(
                        &scope(),
                        "question",
                        "model",
                        "low",
                        deadline(),
                        || false,
                        |_| {}
                    )
                    .is_err()
            );
        }
        assert_eq!(
            sent(&thread)
                .iter()
                .filter(|p| p["method"] == "turn/start")
                .count(),
            1
        );
        assert!(!thread.available(&scope(), true, Instant::now()));
    }
}
