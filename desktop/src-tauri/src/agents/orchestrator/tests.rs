use super::*;
use crate::git::command::git;

fn run() -> Run {
    Run { id: "test".into(), goal: "Goal".into(), guidance: Guidance::default(), model: "m".into(), thinking: Some("high".into()), started_at: now(), phase: "planning".into(), detail: String::new(), branch: "main".into(), base: String::new(), checks: vec![], check_signature: String::new(), verified_commit: None, tasks: vec![], integration: None, rounds: 0, parent_turn: None, usage: HashMap::new(), corrections: vec![], correction_start: None, summary: String::new(), conflicts: vec![], review: None, cleaned: vec![], notes: vec![] }
}
fn assignment(id: &str, after: &[&str], files: &[&str]) -> Assignment {
    Assignment { id: id.into(), title: id.into(), objective: id.into(), acceptance: "Test it".into(), files: files.iter().map(|f| f.to_string()).collect(), after: after.iter().map(|s| s.to_string()).collect(), model: None, thinking: None }
}
fn catalog() -> scheduler::Catalog { [("m".into(), vec!["high".into()])].into() }

#[test]
fn managed_guidance_follows_the_project_and_declared_files_without_leaking_into_the_bubble() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("repo");
    let settings = dir.path().join("settings");
    let library = crate::skills::shared_root(&settings);
    let local = crate::skills::project_root(&project);
    for (root, name, enabled) in [(&local, "local", false), (&library, "linked", false), (&library, "disabled", false), (&library, "global", true)] {
        let path = root.join(name);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("SKILL.md"), format!("---\nname: {name}\nenabled: {enabled}\ndescription: Check scoped files\n---\nPrivate body")).unwrap();
    }
    let rules = project.join(".ce-ade/rules");
    fs::create_dir_all(&rules).unwrap();
    fs::write(rules.join("base.mdc"), "Always follow").unwrap();
    fs::write(rules.join("ui.mdc"), "---\nglobs: src/*.tsx\nalwaysApply: false\n---\nUI only").unwrap();
    let mut run = run();
    let signals = Signals::default();
    signals.instructions.lock().unwrap().push(("Update".into(), Guidance { rule_paths: vec!["README.md".into()], linked_skills: vec!["linked".into()] }));
    run.receive_instructions(&signals);
    let ui = assignment("ui", &[], &["src/view.tsx"]);
    run.tasks.push(Task { assignment: ui.clone(), state: "running".into(), attempts: vec![], retirement: None });
    for worker in [None, Some(&ui)] {
        let context = run.turn_guidance(worker);
        let catalog = sessions::skill_catalog(&settings, &project, &context.linked_skills).unwrap();
        assert!(!catalog.contains("Private body") && !catalog.contains("disabled"));
        let (prompt, _) = crate::agent_rules::prepend(&project, &format!("{catalog}Goal"), &context.rule_paths);
        let (shown, labels, skills) = display_user_message(&prompt);
        assert_eq!(shown, "Goal");
        assert_eq!(labels.len(), 2);
        assert_eq!(skills.as_ref().unwrap(), &["local", "global", "linked"]);
        let mut entries = vec![];
        append_saved_message(&mut entries, &json!({"User": {"id": "turn", "content": [{"Text": "Review progress"}],
            "managedIncludes": {"rules": labels, "skills": skills}}}), "repo", 0);
        assert_eq!(entries[0]["text"], "Review progress");
        assert_eq!(entries[0]["rules"], json!(labels));
        assert_eq!(entries[0]["skills"], json!(skills));
    }
    let other = run.turn_guidance(Some(&assignment("backend", &[], &["lib.rs"])));
    assert_eq!(crate::agent_rules::prepend(&project, "Task", &other.rule_paths).1.len(), 1);
    let mut old = json!(run);
    old.as_object_mut().unwrap().remove("guidance");
    assert!(serde_json::from_value::<Run>(old).unwrap().guidance.rule_paths.is_empty());
}

#[test]
fn old_and_managed_headers_round_trip() {
    let old = json!({"name":"a", "recordId":"chat-1", "cwd":"project", "closed":false});
    let chat: AgentSession = serde_json::from_value(old.clone()).unwrap();
    assert!(serde_json::to_value(chat).unwrap().get("orchestratorId").is_none());
    let mut child = old;
    child["orchestratorId"] = json!("chat-2");
    let saved: AgentSession = serde_json::from_value(child).unwrap();
    let encoded = serde_json::to_string(&saved).unwrap();
    assert_eq!(header_from_prefix(&encoded).unwrap().orchestrator_id.as_deref(), Some("chat-2"));
}

#[test]
fn graph_validation_is_atomic_and_model_selection_cannot_escape_catalog() {
    let mut r = run();
    for batch in [
        vec![assignment("a", &["b"], &[]), assignment("b", &["a"], &[])],
        vec![assignment("a", &[], &[]), assignment("a", &[], &[])],
        vec![assignment("a", &["missing"], &[])],
        vec![assignment("a", &[], &["../bad.rs"])],
        (0..21).map(|n| assignment(&n.to_string(), &[], &[])).collect(),
    ] {
        assert!(scheduler::append(&mut r, batch, &catalog()).is_err());
        assert!(r.tasks.is_empty());
    }
    assert!(scheduler::validate_model(&catalog(), "ignored", None).is_err());
    assert!(scheduler::validate_model(&catalog(), "m", Some("low")).is_err());
    let mut raw = json!(assignment("a", &[], &[]));
    raw["agent"] = json!("foreign");
    assert!(serde_json::from_value::<Assignment>(raw).is_err());
    assert!(serde_json::from_value::<Action>(json!({"action":"start","goal":"x","model":"m"})).is_err());
}

#[test]
fn ready_workers_require_review_and_serialize_ownership() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("lookup", &[], &[]), assignment("schema", &[], &["file.rs"]), assignment("backend", &["schema"], &[]), assignment("fix", &[], &["FILE.rs"])], &catalog()).unwrap();
    assert_eq!(scheduler::ready(&r.tasks), [1,0]);
    assert_eq!(r.tasks[3].assignment.after, ["schema"]);
    for status in ["submitted", "failed", "stopped"] {
        r.tasks[1].state = status.into();
        assert_eq!(scheduler::ready(&r.tasks), [0]);
    }
    r.tasks[1].state = "reviewed".into();
    assert_eq!(scheduler::ready(&r.tasks), [0,2,3]);
    assert_eq!(r.tasks[2].assignment.thinking.as_deref(), Some("high"));
}

#[test]
fn authorization_is_local_and_never_relaxes_a_policy() {
    let mut settings = crate::app_settings::AgentSettings::default();
    settings.enabled_agents = Some(vec!["pi".into()]);
    let ordinary = settings.clone();
    sessions::authorize(&settings, "pi").unwrap();
    assert_eq!(settings, ordinary);
    assert!(sessions::authorize(&settings, "codex").is_err());
    settings.permission_mode = "policy".into();
    assert!(sessions::authorize(&settings, "pi").is_err());
    assert!(serde_json::from_value::<Action>(json!({"action":"start", "goal":"x", "model":"m", "confirmed":true, "modeSpec":{}})).is_err());
}

#[test]
fn missing_or_changed_validation_cannot_pass_promotion_gate() {
    let mut r = run();
    assert!(coordinator::validate_checks(&r, &(vec![], String::new())).is_err());
    r.checks = vec!["Test".into()];
    r.check_signature = "original".into();
    assert!(coordinator::validate_checks(&r, &(r.checks.clone(), "changed".into())).is_err());
    coordinator::validate_checks(&r, &(r.checks.clone(), "original".into())).unwrap();
    assert!(!scheduler::backoff("fixture", "compiler error", 1));
    assert!(scheduler::backoff("fixture", "HTTP 429", 1));
    assert!(scheduler::cooling("fixture"));
    assert!(!scheduler::cooling("unrelated"));
}

#[test]
fn check_failures_require_new_edits_based_on_all_reviewed_changes() {
    assert!(verification::check_failed(false, Some(1)));
    assert!(!verification::check_failed(true, Some(1)));
    assert!(!verification::check_failed(false, None));
    assert!(!verification::check_failed(false, Some(0)));
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("a", &[], &["a.rs"]), assignment("b", &[], &["b.rs"])], &catalog()).unwrap();
    for task in &mut r.tasks { task.state = "reviewed".into(); }
    r.correction_start = Some(2);
    let mut finish = coordinator::Decision { finish: true, summary: "Fixed".into(), ..Default::default() };
    assert!(coordinator::apply(&mut r, finish.clone(), &catalog()).is_err());
    scheduler::append(&mut r, vec![assignment("repair", &[], &["a.rs"])], &catalog()).unwrap();
    assert_eq!(r.tasks[2].assignment.after, ["a", "b"]);
    r.tasks[2].state = "submitted".into();
    finish.accept.push("repair".into());
    assert!(coordinator::apply(&mut r, finish, &catalog()).unwrap());
    assert_eq!(r.correction_start, None);
    assert_eq!(r.summary, "Fixed");
}

#[test]
fn retired_work_releases_ownership_without_satisfying_dependencies() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("base", &[], &["shared.rs"]), assignment("obsolete", &[], &["shared.rs"]), assignment("dependent", &["obsolete"], &[])], &catalog()).unwrap();
    r.tasks[0].state = "reviewed".into();
    r.tasks[1].state = "stopped".into();
    let spec = crate::daemon::driver::Spec { chat:"p".into(), turn:"t".into(), access:"full".into(),
        rules: json!({"orchestration":{"owner":"p","turn":"t","run":r,"catalog":catalog()}}), ..Default::default() };
    let mut pending = Value::Null;
    let retire = |id| json!({"name":"retire_task","args":{"id":id,"reason":"Superseded by a narrower fix"}});
    assert!(tools::call(&spec, &mut pending, retire("obsolete")).is_err());
    assert!(pending.is_null());
    tools::call(&spec, &mut pending, retire("dependent")).unwrap();
    tools::call(&spec, &mut pending, retire("obsolete")).unwrap();
    let replacement = assignment("replacement", &[], &["shared.rs"]);
    tools::call(&spec, &mut pending, json!({"name":"create_tasks","args":{"tasks":[replacement]}})).unwrap();
    let (_, sealed) = tools::call(&spec, &mut pending, json!({"name":"start_tasks","args":{}})).unwrap();
    assert!(!coordinator::apply(&mut r, serde_json::from_value(sealed.unwrap()).unwrap(), &catalog()).unwrap());
    let mut r: Run = serde_json::from_value(json!(r)).unwrap();
    assert_eq!(r.tasks[1].retirement.as_deref(), Some("Superseded by a narrower fix"));
    assert_eq!(r.tasks[3].assignment.after, ["base"]);
    assert_eq!(scheduler::ready(&r.tasks), [3]);
    assert!(coordinator::retry(&mut r, "obsolete").is_err());
    assert!(scheduler::append(&mut r, vec![assignment("obsolete", &[], &[])], &catalog()).is_err());
    assert!(scheduler::append(&mut r, vec![assignment("bad", &["obsolete"], &[])], &catalog()).is_err());
    r.tasks[3].state = "submitted".into();
    let finish = coordinator::Decision { accept: vec!["replacement".into()], finish: true, summary:"Narrowed the fix".into(), ..Default::default() };
    assert!(coordinator::apply(&mut r, finish, &catalog()).unwrap());
    assert_eq!(r.tasks[1].state, "retired");
}

#[test]
fn retirement_cannot_bypass_termination_or_a_required_correction() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("done", &[], &[]), assignment("optional", &[], &["x.rs"])], &catalog()).unwrap();
    r.tasks[0].state = "submitted".into();
    let finish = coordinator::Decision { retire: [("optional".into(), "Not needed".into())].into(), accept: vec!["done".into()], finish: true, summary: "Investigation complete".into(), ..Default::default() };
    for state in ["running", "stopping", "reviewed", "submitted", "failed"] {
        r.tasks[1].state = state.into();
        assert!(coordinator::apply(&mut r, finish.clone(), &catalog()).is_err());
        assert_eq!(r.tasks[0].state, "submitted");
    }
    r.tasks[1].state = "stopped".into();
    r.correction_start = Some(1);
    assert!(coordinator::apply(&mut r, finish.clone(), &catalog()).is_err());
    r.correction_start = None;
    assert!(coordinator::apply(&mut r, finish, &catalog()).unwrap());
    assert_eq!(r.tasks[0].state, "reviewed");
    assert_eq!(r.tasks[1].state, "retired");
}

#[test]
fn retry_requires_termination_and_a_valid_replacement_model() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("work", &[], &[])], &catalog()).unwrap();
    r.tasks[0].state = "running".into();
    let cancel = coordinator::Decision { cancel: vec!["work".into()], ..Default::default() };
    coordinator::apply(&mut r, cancel, &catalog()).unwrap();
    assert_eq!(r.tasks[0].state, "stopping");
    assert!(coordinator::retry(&mut r, "work").is_err());
    r.tasks[0].state = "stopped".into();
    let replacement: scheduler::Catalog = [("other".into(), vec!["low".into()])].into();
    let spec = crate::daemon::driver::Spec { chat:"p".into(), turn:"t".into(), access:"full".into(),
        rules: json!({"orchestration":{"owner":"p","turn":"t","run":r,"catalog":replacement}}), ..Default::default() };
    let mut pending = Value::Null;
    let retry = |level: &str| json!({"name":"retry_task","args":{"id":"work","model":"other","thinking":level}});
    assert!(tools::call(&spec, &mut pending, retry("high")).is_err());
    assert!(pending.is_null());
    tools::call(&spec, &mut pending, retry("low")).unwrap();
    let (_, sealed) = tools::call(&spec, &mut pending, json!({"name":"start_tasks","args":{}})).unwrap();
    coordinator::apply(&mut r, serde_json::from_value(sealed.unwrap()).unwrap(), &replacement).unwrap();
    assert_eq!(r.tasks[0].assignment.model.as_deref(), Some("other"));
    assert_eq!(r.tasks[0].assignment.thinking.as_deref(), Some("low"));
    assert_eq!(scheduler::ready(&r.tasks), [0]);
}

#[test]
fn tooling_is_parent_bound_and_seals_one_validated_batch() {
    let mut spec = crate::daemon::driver::Spec { chat: "chat-1".into(), turn: "turn-1".into(), access: "full".into(), ..Default::default() };
    let mut pending = Value::Null;
    let create = json!({"name":"create_tasks","args":{"tasks":[assignment("a", &[], &[])]}});
    assert!(tools::call(&spec, &mut pending, create.clone()).is_err());
    spec.rules = json!({"orchestration":{"owner":"chat-1","turn":"turn-1","run":run(),"catalog":catalog()}});
    let mut child = spec.clone();
    child.chat = "chat-2".into();
    assert!(tools::call(&child, &mut pending, create.clone()).is_err());
    tools::call(&spec, &mut pending, create.clone()).unwrap();
    assert!(tools::call(&spec, &mut pending, create).is_err());
    let start = json!({"name":"start_tasks","args":{}});
    let (_, decision) = tools::call(&spec, &mut pending, start.clone()).unwrap();
    assert_eq!(decision.unwrap()["tasks"][0]["id"], "a");
    assert!(tools::call(&spec, &mut pending, start).is_err());
}

#[test]
fn capacity_and_cancellation_are_shared_and_scoped() {
    let permits: Vec<_> = (0..4).map(|_| scheduler::Permit::acquire().unwrap()).collect();
    assert!(scheduler::Permit::acquire().is_none());
    drop(permits);
    assert!(scheduler::Permit::acquire().is_some());
    let live = Signals::default();
    live.cancelled.lock().unwrap().insert("task".into());
    assert!(live.check("task").is_err());
    assert!(live.check("sibling").is_ok());
    live.stop.store(true, Ordering::Release);
    assert!(live.check("").is_err() && live.check("sibling").is_err());
}

#[test]
fn stop_records_outstanding_work_without_claiming_termination() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("one", &[], &[]), assignment("two", &["one"], &[]), assignment("three", &[], &[])], &catalog()).unwrap();
    r.tasks[0].state = "running".into();
    let live = Signals::default();
    live.cancelled.lock().unwrap().insert("one".into());
    assert!(coordinator::mark_stopping(&mut r, &live));
    assert_eq!(r.tasks[0].state, "stopping");
    assert_eq!(scheduler::ready(&r.tasks), [2]);
    assert!(coordinator::retry(&mut r, "one").is_err());
    live.stop.store(true, Ordering::Release);
    assert!(coordinator::mark_stopping(&mut r, &live));
    assert!(!coordinator::mark_stopping(&mut r, &live));
    assert_eq!(r.tasks[1].state, "stopped");
    assert_eq!(r.tasks[2].state, "stopped");
    assert!(scheduler::ready(&r.tasks).is_empty());
}

#[test]
fn interrupted_turns_and_retries_fail_closed() {
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("one", &[], &[]), assignment("two", &["one"], &[])], &catalog()).unwrap();
    r.tasks[0].state = "running".into();
    assert!(coordinator::retry(&mut r, "one").is_err());
    r.tasks[0].state = "stopped".into();
    let late = coordinator::Decision { accept: vec!["one".into()], ..Default::default() };
    assert!(coordinator::apply(&mut r, late, &catalog()).is_err());
    assert!(scheduler::ready(&r.tasks).is_empty());
    coordinator::retry(&mut r, "one").unwrap();
    assert!(coordinator::retry(&mut r, "one").is_err());
    let snap = Snapshot { project: "p".into(), agent: "pi".into(), revision: 3, parent: serde_json::from_value(json!({"name":"x","recordId":"chat-1","cwd":"p","closed":false})).unwrap(), runs: vec![r] };
    let restored = serde_json::from_value(json!(snap)).unwrap();
    assert!(recovery::idle(&restored, &[json!({"chat":"chat-1"})]).is_err());
    assert!(recovery::idle(&restored, &[json!({})]).is_err());
    recovery::idle(&restored, &[json!({"chat":"other"})]).unwrap();
}

struct Fixture(PathBuf);
impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

fn fixture() -> (Fixture, worktree::Run) {
    let temp = Fixture(Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(uuid::Uuid::new_v4().to_string()));
    let repo = temp.0.join("repo");
    fs::create_dir_all(&repo).unwrap();
    for args in [&["init", "-b", "main"][..], &["config", "user.name", "Test"], &["config", "user.email", "test@example.com"], &["config", "commit.gpgsign", "false"], &["commit", "--allow-empty", "-m", "base"]] { git(&repo, args).unwrap(); }
    let repo = worktree::repository(repo.to_str().unwrap(), ".").unwrap();
    let trees = worktree::Run { repo: repo.clone(), original: "main".into(), base: worktree::head(&repo).unwrap(), folder: crate::git::worktrees::storage(&repo).unwrap(), settings: worktree::Settings { repo:".".into(), check:"Test".into(), install: None, strategy:String::new(), auto_merge:true }, task: Default::default() };
    (temp, trees)
}

#[test]
fn restart_preserves_reviewed_work_and_never_replays_uncertain_attempts() {
    let (_temp, trees) = fixture();
    let chat = |id: &str| serde_json::from_value::<AgentSession>(json!({"name":id,"recordId":id,"cwd":trees.repo,"closed":false})).unwrap();
    let mut r = run();
    scheduler::append(&mut r, vec![assignment("a", &[], &[]), assignment("b", &["a"], &[]), assignment("c", &["b"], &[])], &catalog()).unwrap();
    r.phase = "running".into();
    for (i, id) in ["a", "b"].iter().enumerate() {
        let mut tree = trees.create_named(id, &[], format!("orchestrator/recovery/{id}")).unwrap();
        if i == 0 { tree.commit = tree.base.clone(); }
        r.tasks[i].state = if i == 0 { "reviewed" } else { "running" }.into();
        r.tasks[i].attempts.push(Attempt { assignment: None, chat: chat(id), turn: id.to_string(), started_at: now(), ended_at: None, tree, result: "partial".into() });
    }
    let snap = Snapshot { project: trees.repo.to_string_lossy().into_owned(), agent: "pi".into(), revision: 2, parent: chat("parent"), runs: vec![r] };
    let mut restored: Snapshot = serde_json::from_value(json!(snap)).unwrap();
    for turn in [json!({"chat":"b"}), json!({"chat":""}), json!({})] {
        assert!(recovery::reconcile_saved(&mut restored, &[turn]).is_err());
        assert_eq!(json!(restored), json!(snap));
    }
    recovery::reconcile_saved(&mut restored, &[]).unwrap();
    assert!(recovery::reconcile_saved(&mut restored, &[]).is_err());
    let run = restored.run();
    assert_eq!(run.tasks[0].state, "reviewed");
    assert_eq!(run.tasks[1].state, "stopped");
    assert!(run.tasks[1].attempts[0].ended_at.is_some());
    assert!(scheduler::ready(&run.tasks).is_empty());
    coordinator::retry(run, "b").unwrap();
    assert_eq!(scheduler::ready(&run.tasks), [1]);
    assert_eq!(run.tasks[1].attempts.len(), 1);
}

#[test]
fn restart_requires_durable_success_for_the_matching_integration_commit() {
    let (_temp, trees) = fixture();
    let mut tree = trees.create_named("combined", &[], "orchestrator/test/combined".into()).unwrap();
    tree.commit = tree.base.clone();
    tree.checks.push("Test in 1s · exit 0".into());
    let mut r = run();
    r.phase = "verifying".into();
    r.checks.push("Test".into());
    r.integration = Some(tree);
    let parent = serde_json::from_value(json!({"name":"parent","recordId":"p","cwd":trees.repo,"closed":false})).unwrap();
    let mut snap = Snapshot { project: trees.repo.to_string_lossy().into_owned(), agent: "pi".into(), revision: 2, parent, runs: vec![r] };
    for (proof, expected) in [(None, "blocked"), (Some("other".into()), "blocked"), (Some(trees.base.clone()), "completed")] {
        snap.run().phase = "verifying".into();
        snap.run().verified_commit = proof;
        recovery::reconcile_saved(&mut snap, &[]).unwrap();
        assert_eq!(snap.run().phase, expected);
        assert_eq!(worktree::head(&trees.repo).unwrap(), trees.base);
    }
}

#[test]
fn managed_checkout_excludes_dirty_files_and_promotes_only_matching_head() {
    let (_temp, trees) = fixture();
    let repo = trees.repo.clone();
    let project = repo.to_str().unwrap();
    fs::write(repo.join("local.txt"), "mine").unwrap();
    let mut a = trees.create_named("one", &[], "orchestrator/test/one".into()).unwrap();
    crate::git::worktrees::chat_directory(project, &a.path).unwrap();
    assert!(!Path::new(&a.path).join("local.txt").exists());
    fs::write(Path::new(&a.path).join("one.rs"), "// one").unwrap();
    a.capture(&assignment("one", &[], &["one.rs"]).claim().unwrap()).unwrap();
    recovery::owned(&repo, &a).unwrap();
    let mut conflict = trees.create_named("conflict", &[], "orchestrator/test/conflict".into()).unwrap();
    fs::write(Path::new(&conflict.path).join("one.rs"), "// incompatible").unwrap();
    conflict.capture(&assignment("conflict", &[], &["one.rs"]).claim().unwrap()).unwrap();
    assert!(trees.create_named("combined", &[a.commit.clone(), conflict.commit], "orchestrator/test/combined".into()).is_err());
    assert!(trees.folder.join("combined").exists());
    assert_eq!(worktree::head(&repo).unwrap(), trees.base);
    let mut b = trees.create_named("two", &[a.commit], "orchestrator/test/two".into()).unwrap();
    assert!(Path::new(&b.path).join("one.rs").exists());
    b.commit = b.base.clone();
    assert!(trees.promote(&b).is_err());
    assert_eq!(fs::read_to_string(repo.join("local.txt")).unwrap(), "mine");
    fs::remove_file(repo.join("local.txt")).unwrap();
    git(&repo, &["switch", "-c", "other"]).unwrap();
    assert!(trees.promote(&b).is_err());
    git(&repo, &["switch", "main"]).unwrap();
    trees.promote(&b).unwrap();
    assert_eq!(worktree::head(&repo).unwrap(), b.commit);
    assert!(trees.promote(&b).is_err());
}
