//! Recovery never starts a turn. A new authorization is required to continue.
use super::*;
use crate::git::command::git;

pub(super) fn change_harness(app: &AppHandle, state: &mut Snapshot, agent: &str) -> Result<(), String> {
    sessions::settings(app, agent)?;
    let chat = &state.parent;
    if !state.runs.is_empty() || chat.orchestrator_id.as_ref() != Some(&chat.record_id) {
        return Err("The harness is fixed after the first goal.".into());
    }
    let file = selected_record_path(&state.project, &state.agent, &chat.name, &chat.record_id)?;
    let old = read_session_file(&file)?;
    if !old["running"].is_null() || !old["messages"].as_array().is_some_and(Vec::is_empty) {
        return Err("Only an unused Orchestrator can change harness.".into());
    }
    let mut record = old.clone();
    record["agent_command"] = json!(format!("ce-ade {agent}"));
    chats::rewrite_managed(&file, record)?;
    state.agent = agent.to_owned();
    if let Err(error) = state.save(app) {
        chats::rewrite_managed(&file, old)?;
        return Err(error);
    }
    Ok(())
}

pub(super) fn idle(state: &Snapshot, turns: &[Value]) -> Result<(), String> {
    let chats = std::iter::once(&state.parent.record_id)
        .chain(state.runs.iter().flat_map(|r| &r.tasks).flat_map(|t| &t.attempts).map(|a| &a.chat.record_id));
    confirm_idle(chats.map(String::as_str), turns)
}

pub(super) fn confirm_idle<'a>(chats: impl IntoIterator<Item = &'a str>, turns: &[Value]) -> Result<(), String> {
    let chats: HashSet<_> = chats.into_iter().collect();
    for row in turns {
        let chat = row["chat"].as_str().filter(|id| !id.trim().is_empty()).ok_or("Incomplete daemon state")?;
        if chats.contains(chat) {
            return Err("A saved turn is still active. Open its chat and wait for it to finish, then check again.".into());
        }
    }
    Ok(())
}

pub(super) fn owned(repo: &Path, tree: &worktree::Branch) -> Result<(), String> {
    let path = Path::new(&tree.path);
    let root = crate::git::worktrees::storage(repo)?;
    if path.parent() != Some(root.as_path()) || !tree.name.starts_with("orchestrator/")
        || !crate::git::worktrees::same_repository(repo, path)? {
        return Err("Not a managed worktree in the owning project".into());
    }
    let marker: (PathBuf, String) = serde_json::from_slice(&fs::read(path.with_extension("json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if marker.0 != repo || marker.1 != tree.name { return Err("Worktree ownership changed".into()); }
    tree.verify()
}

pub(super) fn reconcile(app: &AppHandle, state: &mut Snapshot) -> Result<(), String> {
    reconcile_saved(state, &remote::confirmed_turns()?)?;
    state.save(app)
}

pub(super) fn reconcile_saved(state: &mut Snapshot, turns: &[Value]) -> Result<(), String> {
    idle(state, turns)?;
    let repo = worktree::repository(&state.project, ".")?;
    let run = state.runs.last_mut().ok_or("No run to inspect")?;
    if !matches!(run.phase.as_str(), "planning" | "running" | "reviewing" | "verifying") { return Err("No interrupted run".into()); }
    for task in &run.tasks {
        if matches!(task.state.as_str(), "reviewed" | "submitted") {
            owned(&repo, &task.attempts.last().ok_or("Missing assignment checkout")?.tree)?;
        }
    }
    if let Some(tree) = &run.integration { owned(&repo, tree)?; }
    for task in &mut run.tasks {
        if matches!(task.state.as_str(), "running" | "stopping") {
            // No durable success acknowledgement: never infer success from a partial transcript.
            task.state = "stopped".into();
            if let Some(a) = task.attempts.last_mut() {
                a.ended_at = Some(now());
                a.result = format!("Interrupted; inspect the transcript and {} before retrying.", a.tree.path);
            }
        }
    }
    run.parent_turn = None;
    run.phase = "failed".into();
    run.detail = "Daemon idle. Prior reviewed results retained. Inspect interrupted attempts before authorizing a retry or resuming review.".into();
    if let Some(tree) = &run.integration {
        let passed = run.verified_commit.as_ref() == Some(&tree.commit)
            && !run.checks.is_empty() && tree.checks.len() == run.checks.len();
        if passed && worktree::current(&repo)? == run.branch && worktree::head(&repo)? == tree.commit {
            run.phase = "completed".into();
            run.detail = "The destination already points to the saved integration commit. No further promotion attempted; inspect the recorded checks.".into();
        } else {
            run.phase = "blocked".into();
            run.detail = "Integration interrupted. Retry to recheck the combined commit and destination.".into();
        }
    }
    Ok(())
}

pub(super) fn cleanup(app: &AppHandle, state: &mut Snapshot, id: &str, branch: &str) -> Result<(), String> {
    idle(state, &remote::confirmed_turns()?)?;
    let repo = worktree::repository(&state.project, ".")?;
    let run = state.runs.iter_mut().find(|r| r.id == id && r.phase == "integrated").ok_or("Only integrated worktrees can be removed")?;
    let tree = run.tasks.iter().filter(|t| t.state == "reviewed").filter_map(|t| t.attempts.last().map(|a| &a.tree))
        .chain(run.integration.iter()).chain(run.review.iter()).find(|t| t.name == branch).ok_or("Unknown worktree")?;
    owned(&repo, tree)?;
    git(&repo, &["merge-base", "--is-ancestor", &tree.commit, "HEAD"]).map_err(|_| "Commit not integrated into this checkout")?;
    let path = Path::new(&tree.path);
    let actual = path.canonicalize().map_err(|e| e.to_string())?;
    crate::git::worktrees::discard_managed(&state.project, &actual, &tree.name, &tree.commit)?;
    // Retain Git refs and history; never force-delete a branch or an ignored file.
    run.cleaned.push(tree.name.clone());
    state.save(app)
}
