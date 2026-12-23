use super::*;
use paseo::managed::job;
use std::sync::{LazyLock, mpsc};

pub(super) fn record_id(record: &Value) -> Option<String> {
    string_field(
        record,
        &["acpxRecordId", "acpx_record_id", "recordId", "id"],
    )
}

// Keep the provider identity outside the portable transcript. Only accept a
// binding after checking ownership of the selected desktop chat record.
pub(super) fn binding(
    project: &str,
    agent: &str,
    name: &str,
    id: &str,
) -> Result<Option<String>, String> {
    let path = selected_record_path(project, agent, name, id)?.with_extension("paseo");
    match std::fs::read_to_string(path) {
        Ok(value) if !value.trim().is_empty() => Ok(Some(value)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("Could not read the Paseo chat identity.".into()),
    }
}

pub(super) fn route(req: &mut PromptRequest) -> Result<(), String> {
    validate_token(&req.session, "session name")?;
    if req.runtime == runtime::RuntimeId::Paseo && req.agent != "codex" {
        return Err("This provider cannot enforce Paseo project permissions. Choose Codex.".into());
    }
    if req.record_id.is_none() {
        req.record_id =
            paseo_records::find(&req.project, &req.agent, &req.session)?.map(|r| r.record_id);
    }
    if let Some(id) = &req.record_id {
        let owned = paseo_records::native(id)
            || binding(&req.project, &req.agent, &req.session, id)?.is_some();
        if owned != (req.runtime == runtime::RuntimeId::Paseo) {
            return Err(if owned {
                "Switch to Paseo to continue this conversation."
            } else {
                "Switch to ACPX to continue this conversation."
            }
            .into());
        }
    }
    Ok(())
}

pub(super) fn history(project: &str, agent_id: &str, limit: u32) -> Result<Value, String> {
    let worker = job(emitter().ok_or("App unavailable")?, project)?;
    worker.send(json!({"op":"history","agentId":agent_id,"limit":limit.clamp(1,500)}))?;
    let frame = worker
        .rx
        .recv_timeout(Duration::from_secs(30))
        .map_err(|_| "Paseo history unavailable.")?;
    let items = frame["history"]
        .as_array()
        .ok_or("Could not read this Paseo timeline.")?;
    let mut entries = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let id = item["timelineId"]
            .as_str()
            .map(|key| format!("paseo-{key}"))
            .unwrap_or_else(|| format!("paseo-{index}"));
        let text = item["text"].as_str().unwrap_or_default();
        match item["type"].as_str() {
            Some("user_message")=>{
                let (text,rules,skills)=display_user_message(text);
                entries.push(json!({"kind":"user","id":id,"text":text,"rules":rules,"skills":skills}));
            }
            Some("assistant_message")=>entries.push(json!({"kind":"message","id":id,"text":text})),
            Some("reasoning")=>entries.push(json!({"kind":"thought","id":id,"text":text})),
            Some("tool_call")=>entries.push(json!({"kind":"tool","id":item["callId"],"title":item["name"],"status":item["status"],"rawInput":item["detail"]})),
            _=>{}
        }
    }
    Ok(json!({"entries":entries}))
}

type Decisions = HashMap<String, (String, mpsc::Sender<bool>)>;
static DECISIONS: LazyLock<Mutex<Decisions>> = LazyLock::new(Default::default);
pub(crate) fn answer(
    turn: &str,
    id: &str,
    allow: bool,
    decision: Option<&str>,
) -> Result<(), String> {
    let stale = "This Paseo permission has expired.";
    let mut pending = DECISIONS.lock().map_err(|_| stale)?;
    if !pending.get(id).is_some_and(|(owner, _)| owner == turn) {
        return Err(stale.into());
    }
    let (_, tx) = pending.remove(id).ok_or(stale)?;
    tx.send(allow && !matches!(decision, Some("deny" | "never")))
        .map_err(|_| stale.into())
}

fn permission(app: &AppHandle, req: &PromptRequest, p: &Value, deadline: Option<Instant>) -> bool {
    let detail = &p["detail"];
    let edit = matches!(detail["type"].as_str(), Some("edit" | "write"));
    if p["provider"] != "codex" || p["kind"] != "tool" || !p["mcp"].is_null() {
        return false;
    }
    if req.permission_mode != "full-access" {
        if req.permission_mode != "edit-project-ask" || !edit {
            return false;
        }
        let Some(file) = detail["filePath"].as_str() else {
            return false;
        };
        if !in_project(req, &Path::new(&req.project).join(file), true) {
            return false;
        }
    }
    let title = p["title"]
        .as_str()
        .or_else(|| p["name"].as_str())
        .unwrap_or("Paseo tool");
    let id = format!("paseo-chat-{}", uuid::Uuid::new_v4());
    let call = json!({"toolCallId":id,"kind":if edit {"edit"} else {"execute"},"title":title,"rawInput":detail});
    if matches!(
        crate::agent_permissions::auto_decision(Some(app), &req.project, Some(&call), title),
        crate::agent_permissions::AutoDecision::Deny
    ) {
        return false;
    }
    let (tx, rx) = mpsc::channel();
    let turn = &req.turn_id;
    DECISIONS
        .lock()
        .unwrap()
        .insert(id.clone(), (turn.clone(), tx));
    let mut allowed = false;
    if crate::windows::emit_turn(app,turn,"agent-permission-request",json!({
        "runtime":"paseo","turnId":turn,"requestId":id,"project":req.project,"session":req.session,
        "agent":req.agent,"prompt":title,"toolCall":call
    })).is_ok(){
        while deadline.is_none_or(|end| Instant::now() < end) && !cancelled(turn) {
            if let Ok(answer) = rx.recv_timeout(Duration::from_millis(100)) {
                allowed = answer;
                break;
            }
        }
    }
    DECISIONS.lock().unwrap().remove(&id);
    let _ = crate::windows::emit_turn(
        app,
        turn,
        "agent-permission-cleared",
        json!({"requestId":id}),
    );
    allowed && !cancelled(turn)
}

fn cancelled(turn: &str) -> bool {
    prompt_stop::stopped() || running_lock().get(turn).is_none_or(|run| run.cancelled)
}

pub(super) fn prompt_paseo(app: &AppHandle, mut req: PromptRequest) -> Result<TurnResult, String> {
    if !req.attachments.is_empty()
        || !req.additional_projects.is_empty()
        || req.permission_mode == "policy"
    {
        return Err("Use ACPX for media, multiple projects or custom policies.".into());
    }
    let rules = prepare_prompt(app, &mut req)?;
    let turn = &req.turn_id;
    let emit = |update: Value| {
        crate::windows::emit_turn(
            app,
            turn,
            "agent-event",
            AgentEvent {
                turn_id: turn,
                message: json!({"method":"session/update","params":{"update":update}}),
            },
        )
    };
    let _ = emit(json!({"sessionUpdate":"ce_ade_rules","rules":rules}));
    let id = match &req.record_id {
        Some(id) => id.clone(),
        None => paseo_records::ensure(&req.project, &req.agent, &req.session)?.record_id,
    };
    let path = selected_record_path(&req.project, &req.agent, &req.session, &id)?;
    emit_log(turn, "ce-ade", "Paseo: connecting to project daemon".into());
    let worker = job(app, &req.project)?;
    {
        let mut runs = running_lock();
        if runs.contains_key(turn)
            || runs.values().any(|r| {
                r.project == req.project && r.agent == req.agent && r.session == req.session
            })
        {
            return Err("This chat already has a running turn.".into());
        }
        runs.insert(
            turn.clone(),
            Running {
                child: RunningChild::Paseo,
                cancelled: false,
                project: req.project.clone(),
                agent: req.agent.clone(),
                session: req.session.clone(),
                task_tool_seen_at: None,
                task_usage: Arc::new(()),
            },
        );
    }
    let run = || -> Result<TurnStatus, String> {
        let agent_id = binding(&req.project, &req.agent, &req.session, &id)?;
        emit_log(turn, "ce-ade", if agent_id.is_some() {
            "Paseo: resuming agent".into()
        } else {
            "Paseo: creating agent".into()
        });
        prompt_stop::check()?;
        worker
            .send(json!({"op":"start","agentId":agent_id,"model":req.model,"thinking":req.thinking,"prompt":req.prompt}))?;
        let deadline = (req.timeout_secs > 0)
            .then(|| Instant::now() + Duration::from_secs(req.timeout_secs.into()));
        let mut stopping = None;
        loop {
            if stopping.is_none()
                && (cancelled(turn) || deadline.is_some_and(|end| Instant::now() >= end))
            {
                worker.send(json!({"op":"stop"}))?;
                stopping = Some(Instant::now());
            }
            if stopping.is_some_and(|t| t.elapsed() > Duration::from_secs(15)) {
                return Err("Paseo did not confirm Stop.".into());
            }
            let frame = match worker.rx.recv_timeout(Duration::from_millis(100)) {
                Ok(frame) => frame,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("Paseo disconnected. Check history before retrying.".into()),
            };
            if frame["failure"] == "root-required" {
                return Err("The Windows Codex sandbox requires broader read access than this project allows. Paseo stopped without changing permissions.".into());
            }
            if let Some(status) = frame["status"].as_str() {
                return Ok(if status == "error" {
                    TurnStatus::Error
                } else if cancelled(turn) || status == "cancelled" && stopping.is_none() {
                    TurnStatus::Cancelled
                } else if stopping.is_some() {
                    TurnStatus::Timeout
                } else {
                    TurnStatus::Done
                });
            }
            if stopping.is_some() {
                continue;
            }
            if let Some(created) = frame["created"].as_str() {
                if agent_id.is_some() || created.is_empty() {
                    return Err("Invalid Paseo agent.".into());
                }
                crate::fs_edit::atomic_write(&path.with_extension("paseo"), created.as_bytes())?;
                worker.send(json!({"op":"saved"}))?;
            } else if let Some(p) = frame.get("permission") {
                let allow = permission(app, &req, p, deadline);
                worker.send(json!({"op":"answer","id":p["id"],"allow":allow}))?;
            } else if let Some(update) = frame.get("update") {
                let _ = emit(update.clone());
            }
        }
    };
    let result = run();
    emit_log(turn, "ce-ade", match &result {
        Ok(status) => format!("Paseo: {status:?}"),
        Err(_) => "Paseo: turn failed".into(),
    });
    running_lock().remove(turn);
    if result.is_err() {
        let _ = worker.send(json!({"op":"stop"}));
    }
    let status = result?;
    Ok(TurnResult {
        turn_id: turn.clone(),
        code: Some(if status == TurnStatus::Done { 0 } else { 1 }),
        message: (status == TurnStatus::Error).then(|| {
            "Paseo could not complete the turn. Check the agent and timeline before retrying."
                .into()
        }),
        status,
        stop_reason: None,
        record_id: Some(id),
        stderr: String::new(),
        argv: vec![],
    })
}
