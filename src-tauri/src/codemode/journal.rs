use super::{Mode, changes, executor, project};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{path::Path, sync::Mutex, time::Duration};

static LIVE: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static RECENT: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static MUTATION: Mutex<()> = Mutex::new(());
fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}
fn archive(mut row: Value) {
    row["live"] = json!(false);
    row["finished"] = json!(now_ms());
    row["preview"] = Value::Null;
    row["request"] = json!("");
    if let Ok(mut recent) = RECENT.lock() {
        recent.retain(|item| item["id"] != row["id"]);
        recent.push(row);
        if recent.len() > 40 {
            let extra = recent.len() - 40;
            recent.drain(0..extra);
        }
    }
}
fn finished_record(id: &str, turn_id: &str, data: &Value, count: usize) -> Value {
    let live = LIVE
        .lock()
        .ok()
        .and_then(|rows| rows.iter().find(|row| row["id"] == id).cloned());
    let operations = live
        .as_ref()
        .and_then(|row| row["operations"].as_array().cloned())
        .unwrap_or_else(|| {
            data["steps"]
                .as_array()
                .map(|steps| {
                    steps
                        .iter()
                        .filter_map(|step| step["call"]["name"].as_str().map(|name| json!(name)))
                        .collect()
                })
                .unwrap_or_default()
        });
    json!({
        "count": count,
        "code": live
            .as_ref()
            .and_then(|row| row["code"].as_str())
            .or_else(|| data["code"].as_str())
            .unwrap_or(""),
        "operations": operations,
        "turnId": live
            .as_ref()
            .and_then(|row| row["turnId"].as_str())
            .unwrap_or(turn_id),
        "mode": data["mode"],
    })
}
fn persist_finished(id: &str, key: &str, state: &str, payload: &Value) -> Result<(), String> {
    let raw = payload.to_string();
    if raw.len() > 10 * 1024 * 1024 {
        return Err("Journal limit exceeded".into());
    }
    db()?.execute(
        "INSERT OR REPLACE INTO runs_v1 VALUES(?,?,?,?,unixepoch())",
        params![id, key, state, raw],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
fn journal_progress(turn_id: &str) -> Vec<Value> {
    let Ok(db) = db() else {
        return Vec::new();
    };
    let Ok(mut query) = db.prepare(
        "SELECT id, payload, updated FROM runs_v1 WHERE state IN ('done','failed') ORDER BY updated DESC LIMIT 40",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = query.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
        ))
    }) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for row in rows.flatten() {
        let (id, raw, updated) = row;
        let Ok(payload) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if payload["turnId"] != turn_id {
            continue;
        }
        let finished = (updated.max(0) as u128).saturating_mul(1000);
        found.push(json!({
            "id": id,
            "turnId": turn_id,
            "code": payload["code"].as_str().unwrap_or(""),
            "operations": payload["operations"].as_array().cloned().unwrap_or_default(),
            "request": "",
            "started": finished,
            "live": false,
            "finished": finished,
        }));
    }
    found
}
#[test]
fn finished_journal_keeps_source_and_operations() {
    let data = json!({"code":"async () => git.status()","mode":"full","steps":[{"call":{"name":"git.status"}}]});
    let payload = finished_record("run-1", "turn-1", &data, 1);
    assert_eq!(payload["count"], 1);
    assert_eq!(payload["code"], "async () => git.status()");
    assert_eq!(payload["turnId"], "turn-1");
    assert_eq!(payload["operations"], json!(["git.status"]));
}
fn db() -> Result<Connection, String> {
    let dir = crate::app_storage::local();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join(if cfg!(debug_assertions) {
        "codemode-dev.db"
    } else {
        "codemode.db"
    }))
    .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS runs_v1(id TEXT PRIMARY KEY,owner TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL,updated INTEGER NOT NULL);
    DELETE FROM runs_v1 WHERE updated<unixepoch()-604800 AND state IN ('done','failed','reviewed');
    UPDATE runs_v1 SET payload='{}', state='expired' WHERE updated<unixepoch()-604800 AND state IN ('pending','running');
    DELETE FROM runs_v1 WHERE updated<unixepoch()-2592000 AND state='expired';").map_err(|e|e.to_string())?;
    Ok(db)
}
#[tauri::command]
pub fn code_progress(window: tauri::Webview, turn_id: String) -> Result<Vec<Value>, String> {
    crate::windows::verify_turn(window.label(), &turn_id)?;
    let mut rows: Vec<Value> = LIVE
        .lock()
        .map_err(|_| "Unavailable")?
        .iter()
        .filter(|r| r["turnId"] == turn_id)
        .cloned()
        .collect();
    let live: std::collections::HashSet<String> = rows
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_owned))
        .collect();
    if let Ok(recent) = RECENT.lock() {
        rows.extend(
            recent
                .iter()
                .filter(|r| r["turnId"] == turn_id && r["id"].as_str().is_none_or(|id| !live.contains(id)))
                .cloned(),
        );
    }
    let seen: std::collections::HashSet<String> = rows
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_owned))
        .collect();
    rows.extend(
        journal_progress(&turn_id)
            .into_iter()
            .filter(|r| r["id"].as_str().is_none_or(|id| !seen.contains(id))),
    );
    Ok(rows)
}
#[tauri::command]
pub fn code_decide(
    window: tauri::Webview,
    turn_id: String,
    id: String,
    request: String,
    allow: bool,
) -> Result<(), String> {
    crate::windows::verify_turn(window.label(), &turn_id)?;
    let mut live = LIVE.lock().map_err(|_| "Unavailable")?;
    let row = live
        .iter_mut()
        .find(|r| {
            r["turnId"] == turn_id
                && r["id"] == id
                && r["request"] == request
                && r["decision"].is_null()
        })
        .ok_or("Request expired")?;
    if allow && request.is_empty() {
        return Err("No pending approval".into());
    }
    row["decision"] = json!(allow);
    Ok(())
}
struct Live(String);
impl Drop for Live {
    fn drop(&mut self) {
        let archived = LIVE.lock().ok().and_then(|mut live| {
            let row = live.iter().find(|r| r["id"] == self.0).cloned();
            live.retain(|r| r["id"] != self.0);
            row
        });
        if let Some(row) = archived {
            archive(row);
        }
    }
}
pub fn cancel(turn: &str, token: &str) -> Result<Value, String> {
    let mut live = LIVE.lock().map_err(|_| "Unavailable")?;
    if let Some(row) = live
        .iter_mut()
        .find(|r| r["turnId"] == turn && r["token"] == token)
    {
        row["decision"] = json!(false);
    }
    Ok(json!({"cancelled":true}))
}
pub fn recoverable(owner: &crate::agents::QuestionOwner) -> Result<Value, String> {
    let key = json!([owner.project, owner.agent, owner.session]).to_string();
    let db = db()?;
    let mut query=db.prepare("SELECT id,state FROM runs_v1 WHERE (owner=?1 AND state IN ('pending','running')) OR (state='executing' AND json_extract(owner,'$[0]')=json_extract(?1,'$[0]') COLLATE NOCASE) ORDER BY state='executing' DESC,updated DESC LIMIT 20").map_err(|e|e.to_string())?;
    let rows = query
        .query_map([key], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut list = Vec::new();
    let live = LIVE.lock().map_err(|_| "Unavailable")?;
    for row in rows {
        let (id, state) = row.map_err(|e| e.to_string())?;
        if !live.iter().any(|r| r["id"] == id) {
            list.push(json!({"executionId":id,"state":state,"manualReview":state=="executing"}));
        }
    }
    Ok(Value::Array(list))
}

pub fn run(
    root: &Path,
    owner: &crate::agents::QuestionOwner,
    token: &str,
    mode: Mode,
    source: Option<&str>,
    resume: Option<&str>,
    members: Option<&[std::path::PathBuf]>,
    valid: &dyn Fn() -> Result<(), String>,
) -> Result<Value, String> {
    let db = if mode == Mode::ReadOnly {
        None
    } else {
        Some(db()?)
    };
    let key = json!([owner.project, owner.agent, owner.session]).to_string();
    let review = resume.and_then(|id| id.strip_prefix("review:"));
    let id = review
        .or(resume)
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if resume.is_some() && mode != Mode::Full {
        return Err("Full mode is required to review interrupted workflows".into());
    }
    if let Some("list") = resume {
        return recoverable(owner);
    }
    let mut data = if review.is_some() {
        let operation:String=db.as_ref().ok_or("Missing journal")?.query_row(
            "SELECT json_extract(payload,'$.pending.call.name') FROM runs_v1 WHERE id=? AND state='executing' AND json_extract(owner,'$[0]')=? COLLATE NOCASE",
            params![id,owner.project],|r|r.get(0)).map_err(|_|"No uncertain effect in this project")?;
        json!({"mode":mode,"code":format!("Uncertain {operation} in {}. Inspect files, index and history first. Acknowledge only after checking the outcome. This clears the write block without retrying the operation.",owner.project)})
    } else if resume.is_some() {
        let raw:String=db.as_ref().ok_or("Full mode is required to resume")?.query_row("SELECT payload FROM runs_v1 WHERE id=? AND owner=? AND state IN ('running','pending')",params![id,key],|r|r.get(0)).map_err(|_|"No resumable execution. Verify interrupted writes manually.")?;
        serde_json::from_str(&raw).map_err(|e| format!("{e}"))?
    } else {
        let code = source
            .filter(|s| s.len() <= 65536)
            .ok_or("Expected up to 64 KiB of JavaScript")?;
        json!({"code":code,"steps":[],"mode":mode})
    };
    if data["mode"] != json!(mode) {
        return Err("Mode changed".into());
    }
    let code = data["code"].as_str().ok_or("Missing source")?.to_owned();
    {
        let mut l = LIVE.lock().map_err(|_| "Unavailable")?;
        if l.iter()
            .any(|r| r["id"] == id || r["turnId"] == owner.turn_id)
        {
            return Err("Execution already running".into());
        }
        l.push(json!({"token":token,"id":id,"turnId":owner.turn_id,"operations":[],"code":code,"request":"","started":now_ms(),"live":true}));
    }
    let _guard = Live(id.clone());
    let save = |state: &str, data: &Value| -> Result<(), String> {
        let Some(db) = db.as_ref() else { return Ok(()) };
        let raw = data.to_string();
        if raw.len() > 10 * 1024 * 1024 {
            return Err("Journal limit exceeded".into());
        }
        db.execute(
            "INSERT OR REPLACE INTO runs_v1 VALUES(?,?,?,?,unixepoch())",
            params![id, key, state, raw],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    };
    let check = || {
        valid()?;
        if LIVE
            .lock()
            .map_err(|_| "Unavailable")?
            .iter()
            .any(|r| r["id"] == id && r["decision"] == false)
        {
            return Err("Denied or cancelled".into());
        }
        Ok(())
    };
    // Two adapters can race to resume. Claim the exact record we reviewed,
    // including its state, before accepting any new approval.
    if review.is_some() {
        // Preserve the original record until the acknowledgement.
    } else if resume.is_some() {
        let db = db.as_ref().ok_or("Journal unavailable")?;
        let changed = db
            .execute(
                "UPDATE runs_v1 SET state='pending',updated=unixepoch()
             WHERE id=? AND owner=? AND payload=? AND state IN ('pending','running')",
                params![id, key, data.to_string()],
            )
            .map_err(|e| e.to_string())?;
        if changed != 1 {
            return Err("The execution has changed".into());
        }
    } else {
        save("running", &data)?;
    }
    if resume.is_some() {
        let mut live = LIVE.lock().map_err(|_| "Unavailable")?;
        let row = live
            .iter_mut()
            .find(|r| r["id"] == id)
            .ok_or("Missing execution")?;
        row["request"] = json!(uuid::Uuid::new_v4().to_string());
        row["preview"] =
            json!({"recovery":true,"reconcile":review.is_some(),"after":code,"path":id});
        drop(live);
        loop {
            check()?;
            let mut live = LIVE.lock().map_err(|_| "Unavailable")?;
            let row = live
                .iter_mut()
                .find(|r| r["id"] == id)
                .ok_or("Missing execution")?;
            if row["decision"] == true {
                row["decision"] = Value::Null;
                row["preview"] = Value::Null;
                row["request"] = json!("");
                break;
            }
            drop(live);
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if review.is_some() {
        let _write = MUTATION.lock().map_err(|_| "Unavailable")?;
        check()?;
        super::safety::acknowledge(
            db.as_ref().ok_or("Journal unavailable")?,
            &id,
            &owner.project,
            &key,
        )?;
        return Ok(json!({"reviewed":id,"retried":false}));
    }
    let mut elapsed = Duration::ZERO;
    let mut workers = Vec::new();
    let mut approval_wait = Duration::ZERO;
    let mut connector_time = Duration::ZERO;
    loop {
        let mut pos = 0;
        let mut pending = None;
        let start = std::time::Instant::now();
        let deadline = || {
            check()?;
            if elapsed + start.elapsed() > Duration::from_secs(30) {
                return Err("Timeout".into());
            }
            Ok(())
        };
        let mut worker = {
            let mut idle = super::IDLE.lock().map_err(|_| "Worker pool unavailable")?;
            idle.iter()
                .position(|(t, _)| t == &owner.turn_id)
                .map(|i| idle.swap_remove(i).1)
        };
        let mut connector = |call: &Value| {
            check()?;
            if elapsed + start.elapsed() > Duration::from_secs(30) {
                return Err("Timeout".into());
            }
            let name = call["name"].as_str().ok_or("Missing method")?;
            if crate::agent_permissions::has_project_denials(&owner.project) {
                return Err("Project permissions changed".into());
            }
            let read = || {
                if let Some(roots) = members {
                    let current = || {
                        deadline()?;
                        if crate::all_projects::workspace_roots(&owner.project) != roots {
                            return Err("Workspace membership changed. Start a new turn.".into());
                        }
                        Ok(())
                    };
                    project::member_call(roots, call, &current, |p| {
                        p.to_str().is_none_or(crate::agent_permissions::has_project_denials)
                    })
                } else {
                    if call.get("member").is_some() || name == "workspace.members" {
                        return Err("Use project or git directly in a single project".into());
                    }
                    project::call(mode, root, call, &deadline)
                }
            };
            if let Some(step) = data["steps"].get(pos) {
                let result = project::replay_read(step, call, resume.is_some() && !changes::mutation(name), read)?;
                pos += 1;
                return Ok(result);
            }
            if let Some(r) = LIVE
                .lock()
                .map_err(|_| "Unavailable")?
                .iter_mut()
                .find(|r| r["id"] == id)
            {
                r["operations"]
                    .as_array_mut()
                    .ok_or("Invalid operation list")?
                    .push(json!(name));
            }
            if changes::mutation(name) {
                if mode != Mode::Full {
                    return Err("Read-only mode".into());
                }
                let preview = changes::preview(root, call)?;
                pending = Some((call.clone(), preview));
                return Err("Approval required".into());
            }
            let target = match members {
                None => Some(root),
                Some(roots) => call["member"].as_u64().and_then(|i|roots.get(i as usize)).map(|p|p.as_path()),
            };
            let value = match (name,target) {
                ("project.graph",Some(path)) => crate::code_graph::activity::measure(path,&owner.agent,&owner.session,&owner.turn_id,call,read)?,
                ("project.read" | "project.readMany",Some(path)) => {
                    let value = read()?;
                    let start = call["args"][1].as_u64().unwrap_or(1);
                    crate::code_graph::activity::source_read(path,&owner.agent,&owner.session,&owner.turn_id,start,&value);
                    value
                }
                _ => read()?,
            };
            deadline()?;
            data["steps"]
                .as_array_mut()
                .ok_or("Invalid journal")?
                .push(json!({"call":call,"result":value}));
            pos += 1;
            Ok(value)
        };
        let attempt = std::time::Instant::now();
        let mut dispatch_time = Duration::ZERO;
        let result = executor::execute_in(&mut worker, &code, &deadline, |call| {
            let then = std::time::Instant::now();
            let answer = connector(call);
            dispatch_time += then.elapsed();
            answer
        });
        workers.push(
            attempt
                .elapsed()
                .saturating_sub(dispatch_time)
                .as_secs_f64()
                * 1000.0,
        );
        connector_time += dispatch_time;
        if let Some(w) = worker {
            let mut idle = super::IDLE.lock().map_err(|_| "Worker pool unavailable")?;
            if idle.len() < 4 && check().is_ok() {
                idle.push((owner.turn_id.clone(), w));
            }
        }
        elapsed += start.elapsed();
        let Some((call, preview)) = pending else {
            let result = if pos != data["steps"].as_array().ok_or("Invalid journal")?.len() {
                Err("Incomplete replay".into())
            } else {
                result
            };
            let state = if result.is_ok() { "done" } else { "failed" };
            let payload = finished_record(&id, &owner.turn_id, &data, pos);
            if db.is_some() {
                save(state, &payload)?;
            } else {
                let _ = persist_finished(&id, &key, state, &payload);
            }
            check()?;
            return result.map(|v|json!({"executionId":id,"operations":pos,"elapsedMs":elapsed.as_millis(),"result":v,
                "_timing":{"workers":workers,"connectorMs":connector_time.as_secs_f64()*1000.0,"approvalMs":approval_wait.as_secs_f64()*1000.0}}));
        };
        data["pending"] = json!({"call":call,"preview":preview});
        save("pending", &data)?;
        let approval_start = std::time::Instant::now();
        {
            let mut l = LIVE.lock().map_err(|_| "Unavailable")?;
            let row = l.iter_mut().find(|r| r["id"] == id).ok_or("No owner")?;
            if row["decision"] == false {
                return Err("Cancelled".into());
            }
            row["preview"] = preview.clone();
            row["request"] = json!(uuid::Uuid::new_v4().to_string());
        }
        loop {
            if let Err(e) = check() {
                let payload = finished_record(&id, &owner.turn_id, &data, pos);
                if db.is_some() {
                    save("failed", &payload)?;
                } else {
                    let _ = persist_finished(&id, &key, "failed", &payload);
                }
                return Err(e);
            }
            if LIVE
                .lock()
                .map_err(|_| "Unavailable")?
                .iter()
                .any(|r| r["id"] == id && r["decision"] == true)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _write = MUTATION.lock().map_err(|_| "Unavailable")?;
        approval_wait += approval_start.elapsed();
        let _save = super::SAVE.lock().map_err(|_| "Unavailable")?;
        let effect_start = std::time::Instant::now();
        check()?;
        if crate::agent_permissions::has_project_denials(&owner.project) {
            return Err("Project permissions changed".into());
        }
        // Revalidate inputs after approval, even when the destination is unchanged.
        for step in data["steps"].as_array().ok_or("Invalid journal")? {
            let input = &step["call"];
            if input["name"] == "project.graph" {
                project::replay_read(step, input, true, || project::call(mode, root, input, &check))?;
            } else if !changes::mutation(input["name"].as_str().unwrap_or(""))
                && project::call(mode, root, input, &check)?
                    != *step.get("expected").unwrap_or(&step["result"])
            {
                return Err("Input changed during approval. Request a new workflow.".into());
            }
        }
        if changes::preview(root, &call)? != preview {
            return Err("Preview changed".into());
        }
        check()?;
        super::safety::begin(
            db.as_ref().ok_or("Missing journal")?,
            &id,
            &key,
            &data.to_string(),
        )?;
        if let Err(error) = check().and_then(|_| {
            if crate::agent_permissions::has_project_denials(&owner.project) {
                return Err("Project permissions changed".into());
            }
            Ok(())
        }) {
            // Intent was durable, but no side effect has been dispatched yet.
            let payload = finished_record(&id, &owner.turn_id, &data, pos);
            if db.is_some() {
                save("failed", &payload)?;
            } else {
                let _ = persist_finished(&id, &key, "failed", &payload);
            }
            return Err(error);
        }
        let value = changes::apply(root, &call, &preview)
            .map_err(|e| format!("Verify operation before retrying. {e}"))?;
        data["steps"]
            .as_array_mut()
            .ok_or("Invalid journal")?
            .push(json!({"call":call,"result":value}));
        data["pending"] = Value::Null;
        // Retain replay values and record the postcondition for reads of the edited file.
        for step in data["steps"].as_array_mut().ok_or("Invalid journal")? {
            let input = &step["call"];
            if input["name"] == "project.read"
                && input["args"][0] == preview["path"]
                && preview["path"].is_string()
            {
                let actual = project::call(mode, root, input, &check)?;
                let text = crate::fs_edit::read_text_file(
                    root,
                    preview["path"].as_str().ok_or("Missing path")?,
                )?;
                if text.text != preview["after"] {
                    return Err("Verify file after edit".into());
                }
                step["expected"] = actual;
            }
        }
        save("running", &data)?;
        connector_time += effect_start.elapsed();
        if let Some(row) = LIVE
            .lock()
            .map_err(|_| "Unavailable")?
            .iter_mut()
            .find(|r| r["id"] == id)
        {
            row["preview"] = Value::Null;
            row["decision"] = Value::Null;
            row["request"] = json!("");
        }
    }
}
