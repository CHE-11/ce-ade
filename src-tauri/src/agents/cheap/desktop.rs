use super::*;
use std::sync::mpsc;
use tauri::Listener;
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};

#[test]
#[ignore = "run with node scripts/test-agent-routing.mjs in a disposable Windows profile"]
fn concurrent_chat_routing() {
    let home = PathBuf::from(std::env::var_os("CE_ADE_ROUTING_FIXTURE").unwrap());
    assert!(crate::app_settings::state_folder().starts_with(&home));
    assert_eq!(home_dir().unwrap(), home);
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(home.clone()),
            data: Some(home.clone()),
            local_data: Some(home.clone()),
            cache: Some(home.clone()),
            log: Some(home.clone()),
        }));
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_store::Builder::default().build())
        .build(context)
        .unwrap();
    let app = app.handle();
    crate::agent_questions::install(app);
    crate::agent_models::fixture_prices(json!({"anthropic":{"models":{
        "claude-sonnet-4":{"cost":{"input":3,"output":15},"tool_call":true,"limit":{"context":200000}},
        "claude-haiku-4":{"cost":{"input":1,"output":5},"tool_call":true,"limit":{"context":200000}}
    }}}));
    let (sender, receiver) = mpsc::channel();
    app.listen("agent-question-request", move |e| {
        sender
            .send(serde_json::from_str::<Value>(e.payload()).unwrap())
            .unwrap();
    });
    let (updates, states) = mpsc::channel();
    app.listen("cheap-state", move |e| {
        updates
            .send(serde_json::from_str::<Value>(e.payload()).unwrap())
            .unwrap();
    });
    let (messages, replies) = mpsc::channel();
    app.listen("agent-event", move |e| {
        messages
            .send(serde_json::from_str::<Value>(e.payload()).unwrap())
            .unwrap();
    });
    let project = home.to_str().unwrap();
    let mut jobs = vec![];
    for session in ["first", "second"] {
        let record = new_session(app, project, "claude", session).unwrap();
        let request: PromptRequest = serde_json::from_value(json!({
            "turnId":format!("turn-{session}"), "project":project, "agent":"claude",
            "session":session,"recordId":record.record_id, "permissionMode":"approve-all",
            "shareCheckout":true, "model":"claude-sonnet-4", "thinking":"medium", "prompt":"Read and check a fixture."
        }))
        .unwrap();
        let handle = app.clone();
        jobs.push(std::thread::spawn(move || {
            start(&handle, request, String::new())
        }));
    }
    let mut pending = vec![];
    for _ in 0..2 {
        let question = receiver
            .recv_timeout(Duration::from_secs(15))
            .unwrap_or_else(|err| {
                panic!(
                    "Waiting for questions: {err:?}, progress: {:?}",
                    states.try_iter().last()
                );
            });
        let session = question["session"].as_str().unwrap();
        assert!(matches!(session, "first" | "second"));
        assert_eq!(question["project"], project);
        assert_eq!(question["agent"], "claude");
        assert_eq!(question["turnId"], format!("turn-{session}"));
        assert_eq!(question["title"], format!("ce-ade-cheap-turn-{session}-1"));
        let snapshot = active(project, "claude", session).unwrap();
        assert_eq!(snapshot.questions, vec![question.clone()]);
        assert_eq!(snapshot.progress.turn_id, format!("turn-{session}"));
        pending.push(question);
    }
    assert_ne!(pending[0]["requestId"], pending[1]["requestId"]);
    for q in pending.into_iter().rev() {
        let answer = crate::agent_questions::QuestionAnswer {
            id: "q1".into(),
            question: "Which chat?".into(),
            other: None,
            selected: vec![q["session"].as_str().unwrap().into()],
        };
        crate::agent_questions::agent_question_respond(
            q["requestId"].as_str().unwrap().into(),
            vec![answer],
            false,
            None,
        )
        .unwrap();
        assert!(crate::agent_questions::pending_for_turn(q["turnId"].as_str().unwrap()).is_empty());
    }
    for job in jobs {
        let result = job.join().unwrap().unwrap();
        assert_eq!(result.status, TurnStatus::Done, "{result:?}");
    }
    let complete: Vec<_> = states
        .try_iter()
        .filter(|s| s["status"] == "done")
        .collect();
    assert_eq!(complete.len(), 2);
    for run in complete {
        let stages = run["stages"].as_array().unwrap();
        assert_eq!(
            stages
                .iter()
                .map(|s| s["phase"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "Planning",
                "Working",
                "Verifying",
                "Reviewing",
                "Finalizing"
            ],
            "{run}"
        );
        for stage in stages {
            assert_eq!(stage["usage"]["inputTokens"], 10);
            assert_eq!(stage["status"], "done");
        }
    }
    let visible = replies
        .try_iter()
        .filter_map(|e| e.pointer("/message/params/update/content/text").cloned())
        .collect::<Vec<_>>();
    assert_eq!(visible, vec![json!("Final answer"), json!("Final answer")]);

    // A worker has no license to promote itself. An unsupported ceiling stays
    // on one model, including when the user chose the provider's default.
    let previous_hidden = crate::app_settings::app_settings(app).unwrap().agents.hidden_models.clone();
    let mut agents = crate::app_settings::app_settings(app).unwrap().agents;
    agents.hidden_models.insert("claude".into(), vec!["claude-haiku-4".into()]);
    crate::app_settings::patch_app_settings(app, serde_json::from_value(json!({"agents": agents})).unwrap()).unwrap();
    let record = new_session(app, project, "claude", "single").unwrap();
    let single: PromptRequest = serde_json::from_value(json!({
        "turnId":"turn-single","project":project,"agent":"claude","session":"single",
        "recordId":record.record_id, "permissionMode":"approve-all",
        "prompt":"Use the default model."
    }))
    .unwrap();
    let result = start(app, single, String::new()).unwrap();
    assert_eq!(result.status, TurnStatus::Done);
    let last = states.try_iter().last().unwrap();
    assert_eq!(last["stages"].as_array().unwrap().len(), 1);
    assert!(last["fallback"].is_string());
    assert_eq!(last["model"], "claude-sonnet-4");
    assert_eq!(last["thinking"], "medium");
    let mut agents = crate::app_settings::app_settings(app).unwrap().agents;
    agents.hidden_models = previous_hidden;
    crate::app_settings::patch_app_settings(app, serde_json::from_value(json!({"agents": agents})).unwrap()).unwrap();

    for session in ["repair", "partial"] {
        let record = new_session(app, project, "claude", session).unwrap();
        let request: PromptRequest = serde_json::from_value(json!({
            "turnId":format!("turn-{session}"), "project":project,"agent":"claude","session":session,
            "recordId":record.record_id,"permissionMode":"approve-all",
            "model":"claude-sonnet-4","thinking":"medium","prompt":"Edit a fixture and verify."
        }))
        .unwrap();
        let result = start(app, request, String::new()).unwrap();
        assert_eq!(result.status, TurnStatus::Done, "{result:?}");
        let last = states.try_iter().last().unwrap();
        let stages = last["stages"].as_array().unwrap();
        let contents = std::fs::read_to_string(home.join(format!("{session}.txt"))).unwrap();
        if session == "repair" {
            assert_eq!(stages.len(), 7, "{last}");
            assert_eq!(stages[2]["verification"], "Failed");
            assert_eq!(stages[4]["phase"], "Correcting");
            assert_eq!(stages[5]["verification"], "Passed");
            assert_eq!(stages[6]["phase"], "Finalizing");
            assert_eq!(contents, "fixed");
        } else {
            assert_eq!(stages.len(), 3, "{last}");
            assert_eq!(stages[1]["status"], "failed");
            assert_eq!(stages[2]["model"], "claude-sonnet-4");
            assert!(
                last["fallback"].as_str().unwrap().contains("rate"),
                "{last}"
            );
            assert_eq!(contents, "first edit");
        }
    }

    // Cancel while the hidden worker is waiting for an answer. No reviewer or
    // follow-up on the lead is allowed after cancellation.
    let record = new_session(app, project, "claude", "cancelled").unwrap();
    let request: PromptRequest = serde_json::from_value(json!({
        "turnId":"turn-stopping","project":project,"agent":"claude","session":"cancelled",
        "recordId":record.record_id,"permissionMode":"approve-all",
        "model":"claude-sonnet-4","thinking":"medium","prompt":"Read the fixture."
    }))
    .unwrap();
    let handle = app.clone();
    let job = std::thread::spawn(move || start(&handle, request, String::new()));
    let q = receiver.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_eq!(q["session"], "cancelled");
    assert!(cancel("turn-stopping", project, "claude", "first").is_err());
    super::super::cancel(
        app,
        project,
        "claude",
        "cancelled",
        Some("turn-stopping"),
        false,
    )
    .unwrap();
    assert_eq!(job.join().unwrap().unwrap().status, TurnStatus::Cancelled);
    let last = states.try_iter().last().unwrap();
    assert_eq!(last["status"], "cancelled");
    assert_eq!(last["stages"].as_array().unwrap().len(), 2);
    assert!(
        crate::agent_questions::agent_question_respond(
            q["requestId"].as_str().unwrap().into(),
            vec![],
            true,
            None
        )
        .is_err()
    );
    assert!(runs().is_empty());
    assert!(running_lock().is_empty());
    crate::agent_questions::shutdown();
}
