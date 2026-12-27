use crate::{
    agents,
    app_settings::{self, McpServer},
};
use serde_json::{Value, json};
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
};
mod changes;
mod executor;
pub mod journal;
pub(crate) mod project;
mod safety;
mod server;
pub(crate) mod sessions;
#[cfg(test)]
mod tests;

mod config;
pub use config::{Mode, deserialize_mode};

static DISABLED: AtomicBool = AtomicBool::new(false);
static EPOCH: AtomicU64 = AtomicU64::new(0);
static SAVE: Mutex<()> = Mutex::new(());
static TRANSITION: Mutex<()> = Mutex::new(());
struct Turn {
    id: String,
    epoch: u64,
    mode: Mode,
    members: Option<Vec<std::path::PathBuf>>,
}
static ACTIVE: Mutex<Vec<Turn>> = Mutex::new(Vec::new());
static IDLE: Mutex<Vec<(String, executor::Worker)>> = Mutex::new(Vec::new());

pub fn change_mode(mode: Mode, save: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    // Serialize concurrent selectors before invalidation. An earlier save must
    // never clear the next selector's suspension while its disk write waits.
    let _transition = TRANSITION.lock().map_err(|_| "Code Mode unavailable")?;
    DISABLED.store(true, SeqCst);
    EPOCH.fetch_add(1, SeqCst);
    let retired = IDLE.lock().map(|mut idle| std::mem::take(&mut *idle)).unwrap_or_default();
    drop(retired);
    let _lock = SAVE.lock().map_err(|_| "Code Mode unavailable")?;
    save()
        .map_err(|e| format!("Code Mode suspended. Save failed, retry before restarting. {e}"))?;
    DISABLED.store(mode == Mode::Off, SeqCst);
    sessions::retry();
    Ok(())
}

pub struct Scope(String);
impl Drop for Scope {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.retain(|v| v.id != self.0);
        }
        if let Ok(mut idle) = IDLE.lock() {
            idle.retain(|(turn, _)| turn != &self.0);
        }
    }
}
pub fn allowed(app: &tauri::AppHandle, r: &agents::PromptRequest) -> Mode {
    if DISABLED.load(SeqCst)
        || r.policy_override.is_some()
        || r.always_ask
            .iter()
            .any(|a| !app_settings::default_always_ask().contains(a))
    {
        return Mode::Off;
    }
    app_settings::app_settings(app)
        .ok()
        .map(|settings| {
            settings
                .agents
                .code_mode
                .effective(r.work_mode.as_deref(), &r.permission_mode)
        })
        .unwrap_or(Mode::Off)
}
pub fn enter(app: &tauri::AppHandle, r: &agents::PromptRequest, quiet: bool) -> Option<Scope> {
    let epoch = EPOCH.load(SeqCst);
    if quiet {
        return None;
    }
    let mode = allowed(app, r);
    if mode == Mode::Off {
        return None;
    }
    let members = crate::all_projects::is_workspace_root(&r.project)
        .then(|| crate::all_projects::workspace_roots(&r.project));
    ACTIVE.lock().ok()?.push(Turn {
        id: r.turn_id.clone(), epoch,
        mode: if members.is_some() { Mode::ReadOnly } else { mode },
        members,
    });
    Some(Scope(r.turn_id.clone()))
}
pub fn register(servers: &mut Vec<McpServer>, mode: Mode, project: &str, key: &str) {
    if mode == Mode::Off
        || DISABLED.load(SeqCst)
        || servers
            .iter()
            .any(|s| s.name.eq_ignore_ascii_case("ce-ade-codemode"))
    {
        return;
    }
    if let Ok(mut s) = crate::agent_questions::agent_server(project, key) {
        if !sessions::advertise(project, key) {
            return;
        }
        s.name = "ce-ade-codemode".into();
        s.id = s.name.clone();
        s.args = vec!["--ce-ade-codemode".into()];
        s.env.push(app_settings::McpPair {
            name: "CE_ADE_CODE_EPOCH".into(),
            value: EPOCH.load(SeqCst).to_string(),
        });
        servers.push(s);
    }
}

pub fn headless() -> bool {
    match std::env::args().nth(1).as_deref() {
        Some("--ce-ade-code-worker") => executor::worker(),
        Some("--ce-ade-codemode") => {
            server::serve();
        }
        _ => return false,
    }
    true
}

fn tools() -> Value {
    let tools = [
        ("codemode_search", "query", "Find authorized operations"),
        ("codemode_describe", "path", "Describe an operation"),
        (
            "codemode_resume",
            "executionId",
            "Pass list to find interrupted workflows, then an execution ID to request user-approved recovery",
        ),
        (
            "codemode_execute",
            "code",
            "Run async JS. For structure start with async () => project.graph('context','symbol'). Check availability and freshness. Verify hints with project.read(path,line,count) before edits or claims. Use project.search for literals, missing links or unavailable graphs. Also project.readMany(paths), git.status().",
        ),
    ];
    Value::Array(tools.into_iter().map(|(name,key,description)| json!({
        "name":name, "description":description,
        "inputSchema":{"type":"object","properties":{(key):{"type":"string","maxLength":65536}},"required":[key]}
    })).collect())
}

pub fn handle(_app: &tauri::AppHandle, body: &str) -> Result<Value, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let project = v["project"].as_str().ok_or("Missing project")?;
    let key = v["key"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing session")?;
    let owner = agents::resolve_question_turn(project, key).ok_or("No active turn")?;
    if sessions::failed(&owner.project, key) {
        return Err("Code Mode unavailable in this chat. Use ordinary tools. Check any interrupted changes before retrying.".into());
    }
    if crate::agent_permissions::has_project_denials(&owner.project) {
        return Err("Use ordinary tools to respect saved project denials.".into());
    }
    let epoch = EPOCH.load(SeqCst);
    if v["epoch"].as_u64() != Some(epoch) {
        return Err("Outdated Code Mode registration. Use ordinary tools.".into());
    }
    let (mode, members) = ACTIVE.lock().map_err(|_| "Unavailable")?.iter()
        .find(|e| e.id == owner.turn_id && e.epoch == epoch)
        .map(|e| (e.mode, e.members.clone())).ok_or("Turn ended or restricted")?;
    let check = || {
        if !DISABLED.load(SeqCst)
            && epoch == EPOCH.load(SeqCst)
            && agents::resolve_question_turn(project, key).as_ref() == Some(&owner)
            && ACTIVE
                .lock()
                .is_ok_and(|a| a.iter().any(|e| e.id == owner.turn_id && e.epoch == epoch))
        {
            Ok(())
        } else {
            Err(String::from(
                "Code Mode disabled or restricted. Use ordinary tools.",
            ))
        }
    };
    check()?;
    if owner.project.is_empty() || !std::path::Path::new(&owner.project).is_absolute() {
        return Err("A local project is required".into());
    }
    let root = std::path::Path::new(&owner.project)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let args = &v["args"];
    let token = args["token"].as_str().ok_or("Missing execution token")?;
    let result = match v["name"].as_str() {
        Some("cancel") => journal::cancel(&owner.turn_id, token),
        Some("codemode_execute") => journal::run(
            &root,
            &owner,
            token,
            mode,
            args["code"].as_str(),
            None,
            members.as_deref(),
            &check,
        ),
        Some("codemode_resume") => journal::run(
            &root,
            &owner,
            token,
            mode,
            None,
            Some(args["executionId"].as_str().ok_or("Missing execution ID")?),
            members.as_deref(),
            &check,
        ),
        Some("codemode_search") => {
            project::describe(mode, args["query"].as_str().unwrap_or(""), false)
        }
        Some("codemode_describe") => {
            project::describe(mode, args["path"].as_str().unwrap_or(""), true)
        }
        _ => Err("Unknown Code Mode tool".into()),
    };
    if let Err(e) = &result {
        if e.starts_with("Worker unavailable:") || e == "Worker disconnected" {
            sessions::suspend(&owner.project, key);
            return Err(format!(
                "{e}. This chat will use ordinary tools. Verify any previous changes before continuing."
            ));
        }
    }
    result
}

#[test]
fn off_preserves_mcp() {
    let mut s = vec![McpServer::default()];
    let before = agents::mcp_document(&s);
    register(&mut s, Mode::Off, "project", "session");
    assert_eq!(before, agents::mcp_document(&s));
}
