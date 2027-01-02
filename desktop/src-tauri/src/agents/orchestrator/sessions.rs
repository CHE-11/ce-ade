use super::*;

pub(super) fn settings(app: &AppHandle, agent: &str) -> Result<crate::app_settings::AgentSettings, String> {
    let settings = crate::app_settings::app_settings(app)?.agents;
    authorize(&settings, agent)?;
    if !remote::driver_cli_found(agent) { return Err(format!("Install the {agent} CLI before running an Orchestrator.")); }
    Ok(settings)
}

pub(super) fn authorize(settings: &crate::app_settings::AgentSettings, agent: &str) -> Result<(), String> {
    validate_token(agent, "agent")?;
    if !matches!(agent, "pi" | "claude" | "codex") || !host::supports(agent) || !crate::app_settings::agent_enabled(settings, agent)
        || crate::model_ignore::ModelIgnore::new(&settings.model_ignore, agent)?.matches("", "") {
        return Err("This harness is unavailable or disabled.".into());
    }
    if settings.permission_mode == "policy" {
        return Err("Orchestrator cannot override a custom permission policy.".into());
    }
    Ok(())
}

pub(super) fn catalog(app: &AppHandle, agent: &str) -> Result<scheduler::Catalog, String> {
    let settings = settings(app, agent)?;
    let ignore = crate::model_ignore::ModelIgnore::new(&settings.model_ignore, agent)?;
    Ok(remote::models(agent)?.into_iter().filter(|m| !ignore.matches(&m.id, &m.name)).map(|m| (m.id, m.efforts)).collect())
}

// Read only the matching completed turn. A missing/ambiguous reply must not
// silently fall back to the preceding iteration's decision.
fn reply(agent: &str, record: &str, turn: &str) -> Result<String, String> {
    let chat = read_session_file(&session_file(agent, record)?)?;
    let rows = chat["messages"].as_array().ok_or("No saved messages")?;
    if !chat["running"].is_null() || rows.len() < 2 || rows[rows.len()-2]["User"]["id"] != turn {
        return Err("Could not confirm the last turn. Inspect its transcript.".into());
    }
    rows.last().unwrap()["Agent"]["content"].as_array().and_then(|parts| parts.iter().rev().find_map(|p| p["Text"].as_str()))
        .filter(|text| !text.trim().is_empty()).map(str::to_owned).ok_or_else(|| "No final response was saved".into())
}

impl Run {
    pub(super) fn receive_instructions(&mut self, signals: &Signals) {
        for (text, update) in signals.instructions.lock().unwrap().drain(..) {
            self.notes.push(text);
            self.guidance.rule_paths.extend(update.rule_paths);
            self.guidance.linked_skills = update.linked_skills;
        }
    }

    pub(super) fn turn_guidance(&self, worker: Option<&Assignment>) -> Guidance {
        let mut guidance = self.guidance.clone();
        // Match declared file ownership, never paths quoted in diffs or tool output.
        if let Some(assignment) = worker {
            guidance.rule_paths.extend(assignment.files.iter().cloned());
        } else {
            for task in self.tasks.iter().filter(|task| task.state != "retired") {
                guidance.rule_paths.extend(task.assignment.files.iter().cloned());
            }
        }
        guidance.rule_paths.sort();
        guidance.rule_paths.dedup();
        guidance
    }
}

// Match the ordinary composer's skillIsSent/skillsCatalogPrompt. A linked
// folder is only a selector into the native listing, never a path to open.
pub(super) fn skill_catalog(settings: &Path, project: &Path, links: &[String]) -> Result<String, String> {
    use crate::skills::{SkillScope, SKILL_FILE};
    let entries = crate::skills::list(settings, Some(project))?.skills;
    let local: HashSet<_> = entries.iter().filter(|s| s.scope == SkillScope::Project).map(|s| &s.folder).collect();
    let mut catalog = String::new();
    for skill in &entries {
        if !skill.has_skill_file || skill.error.is_some() { continue; }
        if skill.scope == SkillScope::Library && !skill.enabled && (local.contains(&skill.folder) || !links.contains(&skill.folder)) { continue; }
        let name = skill.name.split_whitespace().collect::<Vec<_>>().join(" ");
        let description = skill.description.split_whitespace().collect::<Vec<_>>().join(" ");
        if skill.path.contains(['\n', '\r']) || [&name, &description, &skill.path].iter().any(|s| s.contains("<!--")) { continue; }
        let file = Path::new(&skill.path).join(SKILL_FILE);
        let description = if description.is_empty() { "No description." } else { &description };
        catalog.push_str(&format!("### {name}\n{description}\nSKILL.md: {}\n\n", file.display()));
    }
    if catalog.is_empty() { return Ok(catalog); }
    Ok(format!("{}{catalog}{SKILL_GROUP_END}\n\n", SKILL_LEADS[2]))
}

pub(super) struct Context<'a> {
    pub window: &'a Webview,
    pub app: &'a AppHandle,
    pub project: &'a str,
    pub agent: &'a str,
    pub owner: &'a str,
    pub signals: &'a Signals,
}

impl Context<'_> {
    pub fn send(&self, chat: &AgentSession, turn: &str, worker: Option<&Assignment>, prompt: String, model: &str, thinking: Option<String>, coordination: Option<Value>, guidance: Guidance) -> Result<String, String> {
        let task = worker.map_or("", |a| a.id.as_str());
        let shown = match worker {
            Some(a) => a.objective.clone(),
            None => coordination.as_ref().and_then(|s| s["display"].as_str()).ok_or("Missing Orchestrator goal")?.to_owned(),
        };
        let settings = settings(self.app, self.agent)?;
        scheduler::validate_model(&catalog(self.app, self.agent)?, model, thinking.as_deref())?;
        let folder = crate::app_settings::settings_folder(self.app)?;
        let skills = skill_catalog(Path::new(&folder), Path::new(self.project), &guidance.linked_skills)?;
        let mut req = PromptRequest {
            project: self.project.into(), agent: self.agent.into(), session: chat.name.clone(), record_id: Some(chat.record_id.clone()),
            expected_worktree: Some(chat.cwd.clone()), turn_id: turn.into(), prompt: format!("{skills}{prompt}"),
            rule_paths: guidance.rule_paths,
            work_mode: Some("agent".into()), permission_mode: "full-access".into(),
            always_ask: settings.always_ask, policy_json: settings.policy_json, timeout_secs: settings.timeout_secs,
            model: Some(model.into()), thinking, ..Default::default()
        };
        req.resolve_checkout()?;
        let _writer = crate::windows::agent(self.window, self.project, self.agent, &chat.name)?;
        let _turn = crate::windows::Turn::new(self.window.label(), turn);
        let guard = prompt_stop::Guard::register(&req)?;
        {
            let mut turns = self.signals.turns.lock().unwrap();
            self.signals.check(task)?;
            turns.insert(task.to_owned(), (chat.name.clone(), turn.to_owned()));
        }
        let started_at = now();
        let event = |status: Option<TurnStatus>| {
            let _ = self.app.emit_to(self.window.label(), "orchestrator-turn", json!({
                "project": self.project, "agent": self.agent, "session": chat.name, "recordId": chat.record_id,
                "turnId": turn, "prompt": shown, "startedAt": started_at, "done": status.is_some(), "status": status
            }));
        };
        event(None);
        let outcome = guard.run(|| {
            let _active = backend::enter(self.app, &req)?;
            self.signals.check(task)?;
            remote::send_persistent(self.app, req, Some(remote::ManagedTurn { owner: self.owner, display: &shown, coordination }))
        });
        self.signals.turns.lock().unwrap().remove(task);
        event(Some(if self.signals.check(task).is_err() { TurnStatus::Cancelled } else {
            outcome.as_ref().map(|r| r.status.clone()).unwrap_or(TurnStatus::Error)
        }));
        self.signals.check(task)?;
        let result = outcome?;
        history::completed(self.app, self.project.to_owned(), self.agent.to_owned(), chat.name.clone(), &result);
        if result.status != TurnStatus::Done { return Err(result.message.unwrap_or_else(|| format!("Agent ended: {:?}", result.status))); }
        if task.is_empty() && let Some(batch) = self.signals.decision.lock().unwrap().take() { return Ok(batch.to_string()); }
        reply(self.agent, &chat.record_id, turn)
    }
}
