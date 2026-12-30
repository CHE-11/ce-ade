use super::*;

fn run() -> Run {
    let mut r = Run {
        version: 1,
        id: uid(),
        since: now(),
        ..Default::default()
    };
    for agent in ["claude", "codex"] {
        r.config.providers.push(Provider {
            agent: agent.into(),
            star: 0,
            combos: ["opus", "sonnet"]
                .map(|m| Combo {
                    model: m.into(),
                    thinking: "".into(),
                })
                .to_vec(),
        });
    }
    r.roots.insert("A".into(), "A".into());
    r.tasks
        .push(Task::seed("A".into(), "user".into(), "Goal".into()));
    r
}
fn response(r: &mut Run, i: usize, text: &str) {
    let turn = uid();
    r.tasks[i].turn = turn.clone();
    complete(
        r,
        Report {
            turn,
            reply: Ok(text.into()),
            files: vec![],
        },
    );
}
fn plan(r: &mut Run, i: usize, name: &str) {
    response(r,i,&json!({"tasks":[{"title":name,"criteria":"test passes","reason":"missing","priority":1,"combo":0,"after":[]}]}).to_string())
}
#[test]
fn review_handoff_discovery_and_exhaustion() {
    let mut r = run();
    r.config.providers[0].combos.truncate(1);
    plan(&mut r, 0, "Ship");
    assert_eq!(r.tasks[0].state, "queued");
    response(&mut r, 0, "Checks passed");
    assert_eq!(r.tasks[0].state, "review");
    routing::update(
        &mut r,
        &json!({"windows":[{"id":"five_hour","usedPercent":100}]}),
    )
    .unwrap();
    assert!(routing::spent(&r));
    routing::advance(&mut r);
    assert_eq!(r.index, 1);
    assert!(planning::prompt(&r, &r.tasks[0]).contains("Checks passed"));
    response(&mut r, 0, r#"{"decision":"accept","reason":"verified"}"#);
    let i = planning::next(&mut r).unwrap();
    assert_eq!(r.tasks[i].state, "discover");
    plan(&mut r, i, "Add test");
    assert!(r.tasks[i].goal.is_empty());
    response(&mut r, i, "New tests pass");
    response(&mut r, i, r#"{"decision":"accept","reason":"checked"}"#);
    routing::update(
        &mut r,
        &json!({"windows":[{"id":"codex-primary","usedPercent":100}]}),
    )
    .unwrap();
    routing::advance(&mut r);
    assert_eq!(r.phase, "Exhausted");
    assert_eq!(planning::next(&mut r), None);
    assert_eq!(r.since, 0);
    assert_eq!(r.tasks.iter().filter(|t| t.state == "accepted").count(), 2);
}
#[test]
fn worker_retirement_and_non_quota_errors() {
    let mut r = run();
    routing::update(&mut r,&json!({"windows":[{"id":"five_hour","usedPercent":15},{"id":"seven_day_sonnet","usedPercent":100},{"id":"extra","usedPercent":100}]})).unwrap();
    assert_eq!(r.disabled, ["sonnet"]);
    assert!(!routing::spent(&r));
    assert_eq!(r.remaining, Some(85.));
    for error in [
        "429 rate limit",
        "auth expired",
        "context length",
        "connection refused",
    ] {
        assert!(!quota::refusal(error))
    }
    assert!(quota::refusal("Usage limit reached"));
    for row in [
        json!({"id":"extra","usedPercent":10}),
        json!({"unlimited":true,"usedPercent":1}),
        json!({}),
    ] {
        assert!(quota::left(&json!({"windows":[row]}), "claude", "opus").is_err());
    }
}
#[test]
fn parked_work_does_not_block_independent_targets() {
    let mut r = run();
    r.tasks[0].turn = "runaway-test".into();
    permission("runaway-test", json!({"requestId":"req"}));
    assert_eq!(requests(&r).len(), 1);
    r.tasks
        .push(Task::seed("A".into(), "two".into(), "same".into()));
    r.tasks
        .push(Task::seed("B".into(), "three".into(), "another".into()));
    assert_eq!(planning::next(&mut r), Some(2));
    block(&mut r.tasks[2], "Missing folder".into());
    assert_eq!(planning::next(&mut r), None);
    permission("runaway-test", Value::Null);
    assert!(requests(&r).is_empty());
}
#[test]
fn interrupted_writes_require_review() {
    let mut r = run();
    plan(&mut r, 0, "Edit");
    r.tasks[0].turn = uid();
    let bytes = serde_json::to_vec(&r).unwrap();
    let recovered = checkpoint::restore(serde_json::from_slice(&bytes).unwrap()).unwrap();
    assert_eq!(recovered.phase, "Interrupted");
    assert_eq!(recovered.tasks[0].state, "review");
    assert!(!recovered.active());
    assert!(serde_json::from_slice::<Run>(&bytes[..bytes.len() / 2]).is_err());
}
#[test]
fn folder_boundaries_and_empty_folder() {
    let path = std::env::temp_dir().join(uid());
    std::fs::create_dir(&path).unwrap();
    let root = targets::identity(path.to_str().unwrap()).unwrap();
    let mut map = BTreeMap::new();
    targets::register(&mut map, "a", root.clone()).unwrap();
    assert!(targets::register(&mut map, "b", root.join("nested")).is_err());
    assert!(targets::register(&mut map, "b", root).is_err());
    std::fs::remove_dir(&path).unwrap();
    assert!(targets::identity(path.to_str().unwrap()).is_err());
}
#[test]
fn dependency_order_partial_handoff_and_worker_limit() {
    let mut r = run();
    response(
        &mut r,
        0,
        r#"{"tasks":[{"title":"initial","criteria":"check","reason":"user","priority":1,"combo":1,"after":[]},{"title":"dependent","criteria":"check","reason":"user","priority":8,"combo":0,"after":[0]}]}"#,
    );
    assert_eq!(planning::next(&mut r), Some(0));
    r.tasks[0].selection.model = "sonnet".into();
    r.tasks[0].turn = "attempt".into();
    complete(
        &mut r,
        Report {
            turn: "attempt".into(),
            files: vec![],
            reply: Err("Quota exhausted".into()),
        },
    );
    assert_eq!(r.tasks[0].state, "route");
    assert!(!routing::spent(&r));
    response(&mut r, 0, r#"{"combo":0}"#);
    response(&mut r, 0, "Done");
    response(&mut r, 0, r#"{"decision":"accept","reason":"verified"}"#);
    assert_eq!(planning::next(&mut r), Some(1));
    r.tasks[1].turn = "partial".into();
    r.phase = "Switching provider".into();
    complete(
        &mut r,
        Report {
            turn: "partial".into(),
            files: vec!["new.rs".into()],
            reply: Err("cancelled".into()),
        },
    );
    assert_eq!(r.tasks[1].state, "review");
    assert_eq!(r.tasks[1].files, ["new.rs"]);
    assert!(quota::validate(&json!({"status":"ok","measuredAt":1}), "codex").is_err());
    assert!(
        quota::validate(
            &json!({"status":"unauthenticated","measuredAt":now()}),
            "codex"
        )
        .is_err()
    );
}

#[test]
fn repeated_discovery_and_bounded_context() {
    let mut r = run();
    for n in 0..200 {
        let i = planning::next(&mut r).unwrap();
        plan(&mut r, i, &format!("Task {n}"));
        response(&mut r, i, &"x".repeat(7000));
        response(&mut r, i, r#"{"decision":"accept","reason":"verified"}"#);
        assert!(planning::prompt(&r, &r.tasks[i]).len() < 30000);
    }
    for _ in 0..2 {
        let i = planning::next(&mut r).unwrap();
        plan(&mut r, i, "Task 1");
    }
    assert_eq!(r.phase, "Blocked");
}
