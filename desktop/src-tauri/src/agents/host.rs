//! ce-ade's rules, chats and providers, as the daemon uses them. Nothing here has a window.
use super::*;
use crate::agent_permissions::Memory;
use crate::daemon::driver::{Decision, Driver, Host, Record, Spec};

/// The providers supported by ce-ade's agent service. Must match `DAEMON_AGENTS` in `agent-models.ts`.
pub(super) const AGENTS: &[&str] = &["codex", "claude", "copilot", "opencode", "antigravity", "grok-build", "pi"];

static CUSTOM: Mutex<Vec<crate::app_settings::CustomAgent>> = Mutex::new(Vec::new());

pub(crate) fn remember_custom(agents: &[crate::app_settings::CustomAgent]) {
    *CUSTOM.lock().unwrap_or_else(|error| error.into_inner()) = agents.to_vec();
}

pub(crate) fn custom_launch(agent: &str) -> Option<Vec<String>> {
    CUSTOM.lock().unwrap_or_else(|error| error.into_inner()).iter()
        .find(|saved| saved.name.eq_ignore_ascii_case(agent))
        .map(|saved| saved.argv.clone())
        .filter(|argv| !argv.is_empty())
}

pub(crate) fn supports(agent: &str) -> bool {
    AGENTS.contains(&agent) || custom_launch(agent).is_some()
}

/// What a tool call is checked against. The window sends it with every turn.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Rules {
    pub request: PromptRequest,
    /// Validated by the window. `PromptRequest` never reads it from outside.
    pub worktree: Option<String>,
    pub memory: Memory,
}

impl Rules {
    pub fn read(value: &Value) -> Result<Self, String> {
        let mut rules = Self::deserialize(value).map_err(|error| format!("The turn's rules are not valid: {error}"))?;
        rules.request.worktree = rules.worktree.clone();
        Ok(rules)
    }
}

/// ce-ade's own question tool, as Codex and Claude name it. The provider sets this name, not the model.
fn is_question_tool(call: &Value) -> bool {
    call["kind"] == "other" && matches!(call.pointer("/rawInput/name").and_then(Value::as_str),
        Some("ce-ade-questions.ask_question" | "mcp__ce-ade-questions__ask_question"))
}

/// One answer for every provider. The strictest of protection, policy and access mode wins.
fn decide_rules(rules: &Rules, call: &Value, preview: &str) -> access::Access {
    use access::Access;
    use policy::Verdict;
    // Asking the user something is safe in every mode.
    if is_question_tool(call) || crate::agent_permissions::is_readonly_inspect_tool(Some(call)) {
        return Access::Allow;
    }
    let request = &rules.request;
    if orchestrator::managed_name(&request.session)
        && call["kind"] == "other" && call["rawInput"]["name"].as_str().is_some_and(|name| {
            matches!(name.to_ascii_lowercase().as_str(), "agent" | "task" | "subagent" | "spawn_agent" | "delegate" | "teamcreate")
        }) {
        return Access::Deny(Some("Use the managed Orchestrator assignments instead of provider delegation.".into()));
    }
    let verdict = policy::verdict(request, call);
    if verdict == Verdict::Deny {
        return Access::Deny(None);
    }
    // `access` cannot see which files an MCP tool touches. The worker's own server can.
    if verdict == Verdict::Allow && is_worker_tool(call) {
        return Access::Allow;
    }
    // Only the Codex driver sets this, outside what a model can write. The reader leaves out every file
    // that the chat may not open, which `access` cannot know when it looks at the folder.
    if call[drivers::codex::LISTING] == true {
        return access::decide_listing(&rules.memory, request, call, verdict);
    }
    let rule = match access::decide(&rules.memory, request, Some(call), preview) {
        Access::Ask(rule) => rule,
        decided => return decided,
    };
    // `access` leaves these open. Protection has already refused what no policy may allow.
    let allowed = match verdict {
        Verdict::Allow => request.permission_mode == "full-access" || in_scope(request, call),
        Verdict::None => request.permission_mode == "full-access",
        _ => false,
    };
    if allowed { Access::Allow } else { Access::Ask(rule) }
}

/// Later asks in this turn or chat can skip the prompt. Denials still win.
fn decide(rules: &Rules, call: &Value, preview: &str) -> access::Access {
    match decide_rules(rules, call, preview) {
        access::Access::Ask(_) if rules.request.allow_all => access::Access::Allow,
        decided => decided,
    }
}

/// A policy approves work inside the project by itself. Anything further still needs the user.
fn in_scope(request: &PromptRequest, call: &Value) -> bool {
    match call["kind"].as_str() {
        Some("execute") => true,
        Some(kind) => single_file_path(call).is_some_and(|path| in_project(request, &Path::new(request.cwd()).join(path), matches!(kind, "edit" | "write"))),
        None => false,
    }
}

/// A Swarm worker's own tools. Their server checks every path against the worker's assignment.
fn is_worker_tool(call: &Value) -> bool {
    let name = call["rawInput"]["name"].as_str().unwrap_or_default();
    call["kind"] == "other" && matches!(name.strip_prefix("mcp__ce-ade-swarm__").or_else(|| name.strip_prefix("ce-ade-swarm.")),
        Some("read_project" | "edit_owned_file"))
}

struct Saved(chats::Turn);

impl Record for Saved {
    fn observe(&mut self, update: &Value) {
        self.0.observe(update);
    }

    fn finish(self: Box<Self>, handle: Option<Value>) -> Result<(), String> {
        self.0.finish(handle.map(|handle| chats::Link { agent_id: None, handle: Some(handle) }))
    }
}

pub(crate) struct AppHost {
    chats: PathBuf,
    scratch: PathBuf,
    grok: PathBuf,
}

impl AppHost {
    /// Chats are saved beside the daemon's own folder, which is where the window reads them.
    pub(crate) fn new(home: &Path) -> Self {
        Self { chats: home.with_file_name("chats"), scratch: home.join("run"), grok: home.join("grok") }
    }
}

impl Host for AppHost {
    fn prepare_update(&self, spec: &Spec, update: &mut Value) {
        if matches!(update["sessionUpdate"].as_str(), Some("tool_call" | "tool_call_update")) {
            let folder = (!spec.temporary && valid_record_id(&spec.chat) && chats::Owner::of(&spec.chat).is_some())
                .then(|| self.chats.join(format!("{}.images", spec.chat)));
            tool_images::prepare(update, folder.as_deref(), spec.unattended);
        }
    }

    fn coordinate(&self, spec: &Spec, pending: &mut Value, body: Value) -> Result<(Value, Option<Value>), String> {
        orchestrator::tools::call(spec, pending, body)
    }

    fn prepare(&self, spec: &mut Spec) {
        // The daemon runs from a copy. Tools started from the window's own file would block its next update.
        if let Ok(own) = std::env::current_exe() {
            for server in spec.servers.iter_mut().filter(|server| server["args"][0].as_str().is_some_and(|flag| flag.starts_with("--ce-ade-"))) {
                server["command"] = json!(crate::files::display_path(&own));
            }
        }
        // The window can close while a question waits. The daemon stays, so the tool talks to it.
        for server in spec.servers.iter_mut().filter(|server| server["name"] == crate::agent_questions::SERVER_NAME || server["name"] == orchestrator::tools::NAME) {
            server["env"] = json!([
                {"name": crate::agent_questions_mcp::DAEMON_ADDRESS, "value": spec.tools.address},
                {"name": crate::agent_questions_mcp::DAEMON_TOKEN, "value": spec.tools.token},
            ]);
        }
    }

    fn open(&self, spec: &Spec, handle: Option<&Value>) -> Result<Box<dyn Driver>, String> {
        Ok(match spec.provider.as_str() {
            "codex" => Box::new(drivers::codex::open(spec, handle)?),
            "claude" => Box::new(drivers::claude::open(spec, handle, &self.scratch)?),
            "pi" => Box::new(drivers::pi::open(spec, handle, &self.scratch)?),
            "antigravity" | "grok-build" | "copilot" | "opencode" => Box::new(drivers::acp::open(spec, handle, &self.grok)?),
            #[cfg(debug_assertions)]
            "fake" => Box::new(crate::daemon::fake::Fake::open(spec)?),
            _other if !spec.launch.is_empty() => Box::new(drivers::acp::open(spec, handle, &self.grok)?),
            other => return Err(format!("{other} does not run in ce-ade's agent service yet.")),
        })
    }

    fn record(&self, spec: &Spec) -> Result<(Box<dyn Record>, Option<Value>), String> {
        if !valid_record_id(&spec.chat) || chats::Owner::of(&spec.chat) != Some(chats::Owner::Daemon) {
            return Err("Invalid chat record.".into());
        }
        // Replaying a transcript to the provider must not duplicate it in the saved chat.
        let prompt = if spec.rules["resumingTranscript"] == true || spec.rules["managedTeam"] == true || spec.rules["orchestration"].is_object() {
            spec.rules["request"]["prompt"].as_str().ok_or("Missing conversation prompt.")?
        } else {
            &spec.text
        };
        let turn = chats::Turn::begin_with_includes(self.chats.join(format!("{}.json", spec.chat)), prompt, &spec.turn, spec.rules.get("managedIncludes"))?;
        let handle = turn.link().handle.clone();
        Ok((Box::new(Saved(turn)), handle))
    }

    fn decide(&self, spec: &Spec, call: &Value, preview: &str) -> Decision {
        if spec.rules["securityTest"] == true {
            return Decision::Deny(None);
        }
        // Rules that cannot be read allow nothing.
        let Ok(rules) = Rules::read(&spec.rules) else { return Decision::Deny(None) };
        match decide(&rules, call, preview) {
            access::Access::Allow => Decision::Allow,
            access::Access::Deny(notice) => Decision::Deny(notice),
            access::Access::Ask(rule) => Decision::Ask {
                rule: json!(rule),
                reason: policy::ask_flag(&rules.request, Some(call)),
            },
        }
    }

    fn remember(&self, spec: &mut Spec, rule: &Value, choice: &str) -> Result<(), String> {
        if spec.rules["managedTeam"] == true {
            return Err("Managed chats require individual approvals.".into());
        }
        let mut rules = Rules::read(&spec.rules)?;
        if matches!(choice, "allowTurn" | "allowChat") {
            rules.request.allow_all = true;
            spec.rules = json!(rules);
            return Ok(());
        }
        let rule = crate::app_settings::PermissionRule::deserialize(rule).map_err(|error| error.to_string())?;
        if choice == "alwaysAny" {
            // The window has saved it in the settings, which belong to it.
            rules.memory.allow.push(rule);
            spec.rules["memory"] = json!(rules.memory);
            return Ok(());
        }
        crate::agent_permissions::remember(None, &rules.request.project, &rule, choice)
    }

    fn reserve(&self, spec: &Spec, waiting: &dyn Fn(), stopped: &dyn Fn() -> bool) -> Result<Box<dyn std::any::Any>, String> {
        Ok(Box::new(checkout::acquire(&Rules::read(&spec.rules)?.request, waiting, stopped)?))
    }

    fn models(&self, provider: &str, launch: &[String]) -> Result<Value, String> {
        let folder = self.scratch.join("models");
        fs::create_dir_all(&folder).map_err(|error| format!("Could not list the models: {error}"))?;
        if provider == "codex" {
            return drivers::codex::models_only(&folder.display().to_string());
        }
        // An empty folder and no tools. Nothing is asked, so no account usage either.
        self.open(&Spec {
            provider: provider.into(), cwd: folder.display().to_string(), access: "none".into(), unattended: true, temporary: true,
            launch: launch.to_vec(), ..Default::default()
        }, None)?.models()
    }

    fn providers(&self) -> &'static [&'static str] {
        AGENTS
    }

    fn recover(&self) {
        chats::recover(&self.chats);
        // Left over from a crash. These can hold keys for MCP servers.
        let _ = fs::remove_dir_all(&self.scratch);
    }

    fn serving(&self) {
        if let Some(home) = self.scratch.parent() {
            crate::connect::start(home);
        }
    }

    fn connect_protocol(&self) -> u32 {
        crate::connect::VERSION
    }

    fn connect(&self, request: Value) -> Result<Value, String> {
        crate::connect::request(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(mode: &str, policy: &str, always_ask: &[&str]) -> Rules {
        let request: PromptRequest = serde_json::from_value(json!({"turnId": "t", "project": env!("CARGO_MANIFEST_DIR"), "agent": "codex", "session": "s",
            "prompt": "", "permissionMode": mode, "policyJson": policy, "alwaysAsk": always_ask})).unwrap();
        Rules { request, worktree: None, memory: Memory::default() }
    }
    fn file(kind: &str, path: &str) -> Value {
        json!({"kind": kind, "title": "Tool", "rawInput": {"path": path}})
    }
    fn answer(rules: &Rules, call: &Value) -> &'static str {
        match decide(rules, call, "") {
            access::Access::Allow => "allow",
            access::Access::Deny(_) => "deny",
            access::Access::Ask(_) => "ask",
        }
    }

    #[test]
    fn a_policy_decides_only_inside_the_protection() {
        let open = rules("policy", r#"{"autoApprove":["read","edit"],"defaultAction":"escalate"}"#, &[]);
        assert_eq!(answer(&open, &file("read", "src/lib.rs")), "allow");
        assert_eq!(answer(&open, &file("edit", "src/lib.rs")), "allow");
        for path in [".env", "id_rsa"] {
            assert_eq!(answer(&open, &file("read", path)), "deny", "{path}");
        }
        // Outside the project, a rule for "read" is not enough.
        assert_eq!(answer(&open, &file("read", "../package.json")), "ask");
        assert_eq!(answer(&rules("policy", r#"{"autoDeny":["read"],"defaultAction":"approve"}"#, &[]), &file("read", "src/lib.rs")), "deny");
        assert_eq!(answer(&rules("policy", r#"{"defaultAction":"approve"}"#, &[]), &json!({"kind": "execute", "title": "x", "rawInput": {"command": "cargo test"}})), "deny");
    }

    #[test]
    fn a_worker_gets_only_the_tools_on_its_list() {
        let tool = |name: &str| json!({"kind": "other", "title": name, "rawInput": {"name": name}});
        let reader = rules("policy", r#"{"autoApprove":["read_project"],"defaultAction":"deny"}"#, &[]);
        assert_eq!(answer(&reader, &tool("mcp__ce-ade-swarm__read_project")), "allow");
        assert_eq!(answer(&reader, &tool("ce-ade-swarm.read_project")), "allow");
        for name in ["mcp__ce-ade-swarm__edit_owned_file", "mcp__other__read_project", "read_project", "mcp__ce-ade-tasks__run_task"] {
            assert_eq!(answer(&reader, &tool(name)), "deny", "{name}");
        }
        assert_eq!(answer(&rules("edit-project-ask", "", &[]), &tool("ce-ade-swarm.edit_owned_file")), "deny");
        assert_eq!(answer(&reader, &json!({"kind": "execute", "title": "read_project", "rawInput": {"command": "read_project"}})), "deny");
    }

    #[test]
    fn full_access_still_asks_about_what_the_user_listed() {
        let full = rules("full-access", "", &["deploy"]);
        let run = |command: &str| json!({"kind": "execute", "title": command, "rawInput": {"command": command}});
        assert_eq!(answer(&full, &run("cargo test")), "allow");
        assert_eq!(answer(&full, &run("cd x && npm run deploy")), "ask");
        assert_eq!(answer(&rules("edit-project-ask", "", &["edit"]), &file("edit", "src/lib.rs")), "ask");
        assert_eq!(answer(&rules("read-project-strict", "", &["read"]), &file("read", "src/lib.rs")), "deny");
        let inspect = |name: &str| json!({"kind": "other", "title": name, "rawInput": {"name": name}});
        let plan = rules("read-project-strict", "", &[]);
        for name in ["tasks.list_tasks", "mcp__tasks__task_status", "ce-ade.app_status", "SearchTool", "ce-ade.ui_tree", "tasks.task_log"] {
            assert_eq!(answer(&plan, &inspect(name)), "allow", "{name}");
        }
        assert_eq!(answer(&plan, &inspect("tasks.run_task")), "deny");
        assert_eq!(answer(&plan, &file("read", "missing-plan-skill/SKILL.md")), "allow");
    }

    #[test]
    fn rules_survive_the_trip_and_unreadable_ones_allow_nothing() {
        let host = AppHost::new(Path::new("."));
        let mut sent = rules("edit-project-ask", "", &[]);
        sent.worktree = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("src").display().to_string());
        let read = Rules::read(&json!(sent)).unwrap();
        assert_eq!(read.request.cwd(), sent.worktree.as_deref().unwrap());
        let call = file("read", "lib.rs");
        let mut spec = Spec { rules: json!(sent), ..Default::default() };
        assert_eq!(host.decide(&spec, &call, ""), Decision::Allow);
        spec.rules = json!({"request": "broken"});
        assert_eq!(host.decide(&spec, &call, ""), Decision::Deny(None));
    }

    #[test]
    fn the_window_reads_the_folder_that_the_daemon_writes() {
        assert_eq!(AppHost::new(&remote::home()).chats, chats::Owner::Daemon.dir());
    }

    #[test]
    fn a_choice_for_every_project_counts_for_the_rest_of_the_turn() {
        let host = AppHost::new(Path::new("."));
        let call = json!({"kind": "execute", "title": "deploy", "rawInput": {"command": "deploy"}});
        let mut spec = Spec { rules: json!(rules("full-access", "", &["deploy"])), ..Default::default() };
        let Decision::Ask { rule, reason } = host.decide(&spec, &call, "") else { panic!("not asked") };
        assert_eq!(reason, "Custom Rule: deploy");
        host.remember(&mut spec, &rule, "alwaysAny").unwrap();
        assert_eq!(host.decide(&spec, &call, ""), Decision::Allow);
    }

    #[test]
    fn managed_turns_cannot_remember_approvals_or_delegate() {
        let host = AppHost::new(Path::new("."));
        let mut rules = rules("full-access", "", &["deploy"]);
        let repo = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&repo).unwrap();
        rules.request.project = repo.to_string_lossy().into_owned();
        rules.request.session = format!("assignment-{}", uuid::Uuid::new_v4());
        let mut spec = Spec { rules: json!(rules), ..Default::default() };
        spec.rules["managedTeam"] = json!(true);
        let deploy = json!({"kind":"execute","title":"deploy","rawInput":{"command":"deploy"}});
        let Decision::Ask { rule, .. } = host.decide(&spec, &deploy, "") else { panic!("not asked") };
        for choice in ["allowTurn", "allowChat", "alwaysAny", "alwaysProject", "never"] {
            assert!(host.remember(&mut spec, &rule, choice).is_err());
        }
        assert!(matches!(host.decide(&spec, &deploy, ""), Decision::Ask { .. }));
        let blocked = json!({"kind":"execute","rawInput":{"command":"npm test"}});
        let deny = crate::agent_permissions::rule_for(Some(&blocked), "");
        crate::agent_permissions::remember(None, repo.to_str().unwrap(), &deny, "never").unwrap();
        assert!(matches!(host.decide(&spec, &blocked, ""), Decision::Deny(_)));
        fs::remove_dir_all(repo).unwrap();
        let delegate = json!({"kind":"other","rawInput":{"name":"spawn_agent"}});
        assert!(matches!(host.decide(&spec, &delegate, ""), Decision::Deny(_)));
    }

    #[test]
    fn allow_all_skips_later_asks_and_keeps_denials() {
        let host = AppHost::new(Path::new("."));
        let deploy = json!({"kind": "execute", "title": "deploy", "rawInput": {"command": "deploy"}});
        let secret = file("read", ".env");
        let mut spec = Spec { rules: json!(rules("full-access", "", &["deploy"])), ..Default::default() };
        let Decision::Ask { rule, .. } = host.decide(&spec, &deploy, "") else { panic!("not asked") };
        host.remember(&mut spec, &rule, "allowTurn").unwrap();
        assert_eq!(host.decide(&spec, &deploy, ""), Decision::Allow);
        spec.rules = json!(rules("read-project-strict", "", &[]));
        assert!(matches!(host.decide(&spec, &secret, ""), Decision::Deny(_)));
        let mut allowed = rules("read-project-strict", "", &[]);
        allowed.request.allow_all = true;
        spec.rules = json!(allowed);
        assert!(matches!(host.decide(&spec, &secret, ""), Decision::Deny(_)));
        assert!(matches!(host.decide(&spec, &file("edit", "src/lib.rs"), ""), Decision::Deny(_)));
    }
}
