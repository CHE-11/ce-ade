//! Parent-only MCP operations. Calls stage a transaction for the current turn;
//! the coordinator commits it only after the daemon confirms a successful yield.
use super::*;
use crate::daemon::driver::Spec;
use std::io::{BufRead, BufReader};

pub(crate) const NAME: &str = "ce-ade-orchestrator";
pub(crate) const FLAG: &str = "--ce-ade-orchestrator-mcp";

pub(in crate::agents) fn server() -> Result<McpServer, String> {
    Ok(McpServer {
        id: NAME.into(), name: NAME.into(), args: vec![FLAG.into()],
        command: crate::files::display_path(&std::env::current_exe().map_err(|e| e.to_string())?).display().to_string(),
        ..Default::default()
    })
}

fn definitions() -> Value {
    let text = json!({"type":"string"});
    let ids = json!({"type":"array","items":text,"maxItems":20});
    let task = json!({"type":"object","additionalProperties":false,"required":["id","title","objective","acceptance"],"properties":{
        "id":text,"title":text,"objective":text,"acceptance":text,"files":ids,"after":ids,"model":text,"thinking":text
    }});
    let schema = |name: &str, description: &str, properties: Value, required: &[&str]| json!({
        "name":name,"description":description,"inputSchema":{"type":"object","additionalProperties":false,"properties":properties,"required":required}
    });
    json!([
        schema("list_tasks", "List managed assignments, states and available models for this run.", json!({}), &[]),
        schema("get_task_result", "Read the latest result, diff and verification evidence for review.", json!({"id":text}), &["id"]),
        schema("create_tasks", "Stage assignments. Use earlier IDs as dependencies. Empty files means investigation only.", json!({"tasks":{"type":"array","minItems":1,"maxItems":20,"items":task}}), &["tasks"]),
        schema("send_task_instruction", "Add direction to an unstarted or retried task before yielding.", json!({"id":text,"text":text}), &["id","text"]),
        schema("retry_task", "Retry a failed, stopped or rejected result. Optionally choose another catalog model and its thinking level.", json!({"id":text,"model":text,"thinking":text}), &["id"]),
        schema("cancel_task", "Withdraw a staged assignment or stop an outstanding worker at the next yield.", json!({"id":text}), &["id"]),
        schema("retire_task", "Exclude an unnecessary stopped or unstarted assignment. Explain why, retire dependents first, then replan with new IDs.", json!({"id":text,"reason":text}), &["id","reason"]),
        schema("start_tasks", "Commit the batch on turn end. Accept reviewed IDs to release dependents. End your response now.", json!({"accept":ids}), &[]),
        schema("wait_for_tasks", "Yield to the scheduler after accepting reviewed results; resume when work resolves.", json!({"accept":ids}), &[]),
        schema("request_integration", "Accept final reviewed IDs and request combined verification and promotion on turn end.", json!({"accept":ids,"summary":text}), &["summary"]),
        schema("finish_run", "Finish with a reviewed summary. Coding results still require combined checks and integration.", json!({"accept":ids,"summary":text}), &["summary"])
    ])
}

pub(crate) fn serve() {
    let meta = crate::mcp_stdio::ServerMeta { name: NAME, version: "1.0.0", instructions: "Coordinate this run only. Stage tasks, then yield with start_tasks or finish_run. Do not use provider delegation." };
    let _ = crate::mcp_stdio::run_loop(&mut std::io::stdin().lock(), &mut std::io::stdout(), &meta, &definitions, &|name, args| {
        let address = std::env::var(crate::agent_questions_mcp::DAEMON_ADDRESS).map_err(|_| "No active Orchestrator")?;
        let token = std::env::var(crate::agent_questions_mcp::DAEMON_TOKEN).map_err(|_| "No parent token")?;
        let mut stream = crate::daemon::transport::Stream::connect(&address).map_err(|e| e.to_string())?;
        writeln!(stream,"{}",json!({"id":1,"op":"orchestrate","token":token,"body":{"name":name,"args":args}})).map_err(|e| e.to_string())?;
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).map_err(|e| e.to_string())?;
        let mut response: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        if let Some(error) = response["error"].as_str() { return Err(error.to_owned()); }
        Ok(response["result"].take())
    });
}

pub(crate) fn call(spec: &Spec, pending: &mut Value, body: Value) -> Result<(Value, Option<Value>), String> {
    let scope = &spec.rules["orchestration"];
    if spec.temporary || spec.unattended || spec.access != "full" || scope["owner"] != spec.chat || scope["turn"] != spec.turn || spec.chat.is_empty() {
        return Err("Only the owning Orchestrator can coordinate assignments.".into());
    }
    if pending["sealed"] == true { return Err("Decision submitted. End this turn.".into()); }
    let mut run: Run = serde_json::from_value(scope["run"].clone()).map_err(|e| e.to_string())?;
    let catalog: scheduler::Catalog = serde_json::from_value(scope["catalog"].clone()).map_err(|e| e.to_string())?;
    let mut decision: coordinator::Decision = if pending.is_null() { Default::default() } else {
        serde_json::from_value(pending.clone()).map_err(|e| e.to_string())?
    };
    let name = body["name"].as_str().ok_or("Missing tool name")?;
    let args = &body["args"];
    let id = args["id"].as_str().unwrap_or_default();
    let mut sealed = false;
    match name {
        "list_tasks" => return Ok((json!({"tasks":run.tasks.iter().map(|t| json!({"task": t.assignment,"state": t.state})).collect::<Vec<_>>(),"pending":decision,"catalog":catalog}), None)),
        "get_task_result" => {
            let t = run.tasks.iter().find(|t| t.assignment.id == id).ok_or("Unknown assignment")?;
            return Ok((json!({"state":t.state,"attempt":t.attempts.last()}),None));
        }
        "create_tasks" => {
            let tasks: Vec<Assignment> = serde_json::from_value(args["tasks"].clone()).map_err(|e| e.to_string())?;
            if tasks.is_empty() { return Err("Empty assignment list".into()); }
            decision.tasks.extend(tasks);
        }
        "send_task_instruction" => {
            let text = args["text"].as_str().filter(|s| !s.trim().is_empty() && s.len() <= 4000).ok_or("Invalid instruction")?;
            decision.instructions.insert(id.into(), text.into());
        }
        "retry_task" => {
            if let Some(model) = args.get("model") {
                let selection = coordinator::Selection {
                    model: model.as_str().ok_or("Invalid model")?.to_owned(),
                    thinking: serde_json::from_value(args["thinking"].clone()).map_err(|_| "Invalid thinking level")?,
                };
                decision.models.insert(id.into(), selection);
            } else if args.get("thinking").is_some() { return Err("Specify the model for the thinking level".into()); }
            decision.retry.push(id.into());
        }
        "retire_task" => {
            let reason = args["reason"].as_str().ok_or("Missing retirement reason")?;
            decision.retire.insert(id.into(), reason.into());
        }
        "cancel_task" => {
            if let Some(i) = decision.tasks.iter().position(|t| t.id == id) {
                decision.tasks.remove(i);
            } else if run.tasks.iter().any(|t| t.assignment.id == id && matches!(t.state.as_str(), "waiting" | "queued" | "running")) && !decision.cancel.iter().any(|item| item == id) {
                decision.cancel.push(id.to_owned());
            } else { return Err("No outstanding assignment".into()); }
            decision.instructions.remove(id);
        }
        "start_tasks" | "wait_for_tasks" | "request_integration" | "finish_run" => {
            decision.finish = matches!(name, "request_integration" | "finish_run");
            decision.summary = args["summary"].as_str().unwrap_or_default().into();
            if let Some(ids) = args.get("accept") { decision.accept = serde_json::from_value(ids.clone()).map_err(|e| e.to_string())?; }
            coordinator::apply(&mut run, decision.clone(), &catalog)?;
            sealed = true;
        }
        _ => return Err("Unknown Orchestrator operation".into()),
    }
    if !sealed {
        coordinator::retire(&mut run, &decision.retire)?;
        if !decision.tasks.is_empty() { scheduler::append(&mut run, decision.tasks.clone(), &catalog)?; }
        coordinator::revise(&mut run, &decision, &catalog)?;
    }
    let value = json!(decision);
    *pending = if sealed { json!({"sealed":true}) } else { value.clone() };
    Ok((json!({"status": if sealed { "Accepted. End your turn to dispatch." } else { "Staged" }}), sealed.then_some(value)))
}
