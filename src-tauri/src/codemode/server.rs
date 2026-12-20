use crate::{
    agent_questions_mcp::code_request,
    mcp_stdio::{self, ServerMeta},
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
const META: ServerMeta<'static> = ServerMeta {
    name: "ce-ade-codemode",
    version: "1",
    instructions: "Use codemode_execute for dependent project reads in one call. In group workspaces use await workspace.members() then workspace.at(index).project or .git for reads. Filter locally and return concise results. Use ordinary tools if unavailable.",
};

// Keep reading notifications while the host is waiting for approval.
pub fn serve() {
    let mut recent = super::safety::Recent::default();
    let active = Arc::new(Mutex::new(None::<(Value, String)>));
    let mut input = std::io::stdin().lock();
    while let Ok(Some((bytes, framing))) = mcp_stdio::read_frame(&mut input) {
        let Ok(msg) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if msg["method"] == "notifications/cancelled" {
            let current = active.lock().unwrap().clone();
            if let Some((id, token)) = current {
                if id == msg["params"]["requestId"] {
                    let _ = code_request("cancel", &json!({"token":token}));
                }
            }
            continue;
        }
        if msg["method"] != "tools/call" {
            if let Some(reply) = mcp_stdio::dispatch(&msg, &META, &super::tools, &code_request) {
                let _ = mcp_stdio::write_frame(&mut std::io::stdout().lock(), &reply, framing);
            }
            continue;
        }
        let mut current = active.lock().unwrap();
        if current.is_some() {
            let _ = mcp_stdio::write_frame(
                &mut std::io::stdout().lock(),
                &mcp_stdio::rpc_error(&msg["id"], -32000, "Execution in progress"),
                framing,
            );
            continue;
        }
        if !recent.accept(&msg["id"]) {
            let _ = mcp_stdio::write_frame(
                &mut std::io::stdout().lock(),
                &mcp_stdio::rpc_error(&msg["id"], -32600, "Duplicate or invalid request ID"),
                framing,
            );
            continue;
        }
        let token = uuid::Uuid::new_v4().to_string();
        *current = Some((msg["id"].clone(), token.clone()));
        drop(current);
        let jobs = active.clone();
        std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let timing = std::cell::RefCell::new(None);
            let reply = mcp_stdio::dispatch(&msg, &META, &super::tools, &|name, args| {
                let mut v = args.clone();
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("token".into(), json!(token));
                }
                let mut answer = code_request(name, &v)?;
                *timing.borrow_mut() = answer.as_object_mut().and_then(|map| map.remove("_timing"));
                Ok(answer)
            });
            *jobs.lock().unwrap() = None;
            if let Some(mut reply) = reply {
                if let Some(mut metrics) = timing.into_inner() {
                    let workers: f64 = metrics["workers"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_f64)
                        .sum();
                    let excluded = workers
                        + metrics["connectorMs"].as_f64().unwrap_or_default()
                        + metrics["approvalMs"].as_f64().unwrap_or_default();
                    metrics["mcpMs"] =
                        json!((started.elapsed().as_secs_f64() * 1000.0 - excluded).max(0.0));
                    metrics["bytes"] = json!(
                        reply["result"]["content"][0]["text"]
                            .as_str()
                            .map_or(0, str::len)
                    );
                    reply["result"]["_meta"] = json!({"ce-ade/timing":metrics});
                }
                let _ = mcp_stdio::write_frame(&mut std::io::stdout().lock(), &reply, framing);
            }
        });
    }
    let current = active.lock().unwrap().clone();
    if let Some((_, token)) = current {
        let _ = code_request("cancel", &json!({"token":token}));
    }
}
