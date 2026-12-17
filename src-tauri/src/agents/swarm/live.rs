//! Opt-in Windows provider exercise. No project files, existing chats or UI approvals are reused.
//! node scripts/test-swarm-live.mjs --live
use super::*;
use crate::validation::{self, ValidationCheckSpec, ValidationRunRequest};
use tauri::Listener;

const BRIEF: &str = "Implement two independent changes. In sum.ts replace a - b with a + b. In product.ts replace a + b with a * b. Change only the operator in each file. The originals are exactly 'export const sum = (a: number, b: number) => a - b;' and 'export const product = (a: number, b: number) => a + b;'. Use no tools. If planning, assign one file to each of two separate specialists and include the original line, exact change and path in each goal. If working solo return only JSON with summary and files array, each entry having file and edits, each edit having before and after for the exact expression.";
const FILES: [(&str, &str, &str); 2] = [
    (
        "sum.ts",
        "export const sum = (a: number, b: number) => a - b;",
        "export const sum = (a: number, b: number) => a + b;",
    ),
    (
        "product.ts",
        "export const product = (a: number, b: number) => a + b;",
        "export const product = (a: number, b: number) => a * b;",
    ),
];

fn request(root: &Path, label: &str) -> PromptRequest {
    let id = format!("swarm-live-{}-{label}", std::process::id());
    serde_json::from_value(json!({"project":root,"turnId":id,"session":id,"agent":"codex",
        "permissionMode":"edit-project-ask","prompt":format!("<!-- ce-ade-mode -->\n{BRIEF}"),"timeoutSecs":90})).unwrap()
}

// The lead uses the same isolated read-only provider path as the baseline, without
// attaching project tools, preparing servers, or granting a model write access.
fn lead(app: &AppHandle, req: PromptRequest) -> Result<TurnResult, String> {
    if !req.prompt.contains(": applied.") {
        return Err("No reviewed drafts applied".into());
    }
    let body = format!(
        "Read the following integration report. Do not use tools. Reply with one sentence summarizing the approved changes.\n{}",
        req.prompt
    );
    let report = execute(app, req.clone(), body)?;
    Ok(TurnResult {
        turn_id: req.turn_id,
        status: TurnStatus::Done,
        code: Some(0),
        stop_reason: None,
        record_id: None,
        message: Some(report.text),
        stderr: String::new(),
        argv: vec![],
    })
}

// This is a fixture policy, never installed in the desktop app. Only approve
// exact expected bytes, after a distinct reviewer has completed for each author.
fn approval(update: &Value, expected: usize) -> Result<Vec<String>, String> {
    let workers = update["workers"].as_array().unwrap();
    let mut ids = vec![];
    let mut files = HashSet::new();
    let mut authors = HashSet::new();
    for (i, w) in workers.iter().enumerate() {
        for d in w["drafts"].as_array().unwrap() {
            let reviewer = workers
                .iter()
                .find(|r| r["reviewFor"] == i && r["attempt"] == w["attempt"] && r["id"] != w["id"])
                .ok_or("Missing independent review")?;
            if reviewer["state"] != "done" || reviewer["result"].as_str().unwrap_or("").is_empty() {
                return Err("Review failed".into());
            }
            let (name, original, correct) = FILES
                .iter()
                .find(|(file, _, _)| d["file"] == *file)
                .ok_or("Unexpected path")?;
            let (_, proposal) = draft::prepare(
                Some(original.to_string()),
                &json!({"summary":"fixture","edits":d["edits"]}).to_string(),
            )?;
            if proposal.output != *correct || !files.insert(name) || !authors.insert(i) {
                return Err(format!("Unexpected edits for {name}"));
            }
            eprintln!(
                "reviewed {name}: {} -> {} [{}]",
                w["id"],
                reviewer["id"],
                reviewer["result"]
                    .as_str()
                    .unwrap()
                    .chars()
                    .take(140)
                    .collect::<String>()
            );
            ids.push(d["id"].as_str().unwrap().to_owned());
        }
    }
    if ids.len() != expected {
        return Err(format!("Expected {expected} proposals, got {}", ids.len()));
    }
    Ok(ids)
}

fn run_team(app: &AppHandle, root: &Path, repairs: Value) -> Result<Value, String> {
    let repair = repairs.as_array().unwrap().len();
    let req = request(root, if repair == 0 { "team" } else { "repair" });
    let id = req.turn_id.clone();
    let opts=serde_json::from_value(json!({"coding":true,"limit":2,"review":false,"models":[],"pin":"","effort":"medium","preset":"Balanced","brief":BRIEF,"repairs":repairs,"validationAttempt":repair})).unwrap();
    let latest = Arc::new(Mutex::new(Value::Null));
    let last = latest.clone();
    let listener = app.listen("swarm-state", move |event| {
        let v: Value = serde_json::from_str(event.payload()).unwrap();
        if v["turnId"] != id {
            return;
        }
        eprintln!("{}: {} {}", id, v["phase"], v["note"]);
        for w in v["workers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| w["state"] == "failed" || w["state"] == "blocked")
        {
            eprintln!("worker {}: {}", w["id"], w["result"]);
        }
        if v["phase"] == "Checking drafts" {
            let decision = approval(&v, if repair == 0 { 2 } else { repair });
            let action = match decision {
                Ok(selected) => Action {
                    kind: "applyDrafts".into(),
                    selected,
                    revision: v["revision"].as_u64().unwrap(),
                    ..Default::default()
                },
                Err(e) => {
                    eprintln!("Fixture rejected: {e}");
                    Action {
                        kind: "discard".into(),
                        ..Default::default()
                    }
                }
            };
            if let Err(e) = control(&id, action) {
                eprintln!("{e}");
                stop(&id);
            }
        }
        *last.lock().unwrap() = v;
    });
    let result = start_with_lead(app, req, opts, lead);
    app.unlisten(listener);
    let done = result?;
    if !matches!(done.status, TurnStatus::Done) {
        return Err("Run did not finish".into());
    }
    let state = latest.lock().unwrap().clone();
    for (file, _, expected) in FILES {
        if fs::read_to_string(root.join(file)).unwrap() != expected {
            return Err(format!("{file} was not corrected"));
        }
    }
    Ok(state)
}

fn check(root: &Path, status: &str) -> Value {
    let result = validation::run(
        None,
        ValidationRunRequest {
            run_id: format!("live-{status}"),
            project: root.display().to_string(),
            max_concurrency: Some(1),
            checks: vec![ValidationCheckSpec {
                id: "math".into(),
                name: "Math".into(),
                command: "node --experimental-strip-types check.mjs".into(),
                cwd: root.display().to_string(),
                timeout_secs: Some(20),
            }],
        },
    );
    let check = &result.checks[0];
    eprintln!(
        "check {} {:?}: {}",
        check.status,
        check.exit_code,
        check.output.trim()
    );
    assert_eq!(check.status, status);
    serde_json::to_value(result).unwrap()
}

fn exercise(app: &AppHandle, root: &Path) -> Result<(), String> {
    for (file, source, _) in FILES {
        fs::write(root.join(file), source).unwrap();
    }
    fs::write(root.join("check.mjs"),r#"import {sum} from './sum.ts';
import {product} from './product.ts';
if(sum(5,2)!==7){ console.error('sum.ts(1,45): error TS9999: sum(5,2) must equal 7. Replace a - b with a + b in export const sum = (a: number, b: number) => a - b;'); process.exitCode=1; }
if(product(5,2)!==10)process.exitCode=1;"#).unwrap();
    let totals = Arc::new(Mutex::new(HashMap::<String, u64>::new()));
    let counters = totals.clone();
    let events = app.listen("agent-event", move |event| {
        let v: Value = serde_json::from_str(event.payload()).unwrap();
        if let Some(total) = v
            .pointer("/message/result/usage/totalTokens")
            .and_then(Value::as_u64)
        {
            counters
                .lock()
                .unwrap()
                .insert(v["turnId"].as_str().unwrap().into(), total);
        }
    });
    let start = Instant::now();
    let solo = execute(app, request(root, "solo"), BRIEF.into())?;
    let base = FILES
        .iter()
        .map(|(file, before, _)| (file.to_string(), Some(before.to_string())))
        .collect();
    let (_, proposals) = workspace::prepare("solo", base, &solo.text)?;
    for (p, (_, _, expected)) in proposals.iter().zip(FILES) {
        assert_eq!(p.draft.output, expected);
    }
    let solo_time = start.elapsed();
    let solo_usage = std::mem::take(&mut *totals.lock().unwrap());
    let solo_tokens: u64 = solo_usage.values().sum();
    eprintln!("Solo {solo_time:?}, {solo_tokens} tokens {solo_usage:?}");
    assert!(solo_tokens > 0, "Missing solo provider usage");
    let start = Instant::now();
    let state = run_team(app, root, json!([]))?;
    let team_time = start.elapsed();
    let team_usage = std::mem::take(&mut *totals.lock().unwrap());
    let team_tokens: u64 = team_usage.values().sum();
    eprintln!("Swarm {team_time:?}, {team_tokens} tokens {team_usage:?}");
    for worker in state["workers"].as_array().unwrap() {
        assert!(
            team_usage.contains_key(worker["id"].as_str().unwrap()),
            "Missing worker usage"
        );
    }
    assert!(
        team_usage.contains_key(state["turnId"].as_str().unwrap()),
        "Missing lead usage"
    );
    eprintln!(
        "Swarm / solo: {:.2}x elapsed, {:.2}x reported tokens",
        team_time.as_secs_f64() / solo_time.as_secs_f64(),
        team_tokens as f64 / solo_tokens as f64,
    );
    check(root, "passed");
    // Reintroduce one known regression after the matched benchmark.
    fs::write(root.join("sum.ts"), FILES[0].1).unwrap();
    let failure = check(root, "failed");
    let mut node=Command::new("node").args(["--experimental-strip-types","--input-type=module","-e",r#"
import {reviewRows} from '../frontend/src/lib/swarm-drafts.ts';
import {verificationReport,repairTasks} from '../frontend/src/lib/swarm-verification.ts';
import {readFileSync} from 'node:fs';
const [project,workers,result]=JSON.parse(readFileSync(0,'utf8'));
const report=verificationReport(project,reviewRows(workers).map(r=>r.worker),{...result,newLspErrors:[],attempt:0});
console.log(JSON.stringify(repairTasks(report)));
"#]).current_dir(env!("CARGO_MANIFEST_DIR")).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(|e|e.to_string())?;
    serde_json::to_writer(
        node.stdin.take().unwrap(),
        &json!([root, state["workers"], failure]),
    )
    .unwrap();
    let output = node.wait_with_output().unwrap();
    let repairs: Value = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    assert_eq!(repairs.as_array().unwrap().len(), 1);
    assert_eq!(repairs[0]["file"], "sum.ts");
    run_team(app, root, repairs)?;
    check(root, "passed");
    app.unlisten(events);
    Ok(())
}

#[test]
#[ignore = "live Codex requests consume provider usage"]
fn provider_round_trip() {
    assert_eq!(std::env::var("CE_ADE_LIVE_SWARM").as_deref(), Ok("1"));
    use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join(format!(
            "swarm-live-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
    fs::create_dir(&root).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let profile = root.join("profile");
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(profile.clone()),
            data: Some(profile.clone()),
            local_data: Some(profile.clone()),
            cache: Some(profile.clone()),
            log: Some(profile),
        }));
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_store::Builder::default().build())
        .build(context)
        .unwrap();
    let result = if std::env::var("CE_ADE_SWARM_MATRIX").as_deref() == Ok("1") {
        matrix::compare(app.handle(), &root)
    } else {
        exercise(app.handle(), &root)
    };
    for file in ["sum.ts", "product.ts", "check.mjs"] {
        let _ = fs::remove_file(root.join(file));
    }
    let _ = fs::remove_dir(root);
    result.unwrap();
}

mod matrix;
