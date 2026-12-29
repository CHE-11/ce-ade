use super::*;
use std::sync::{
    Barrier,
    atomic::{AtomicUsize, Ordering},
};

fn list() -> List {
    parse(r#"{"summary":"Reviewed","findings":[],"limitations":"Snapshot only"}"#).unwrap()
}

#[test]
fn reviewers_overlap_and_only_the_finalizer_receives_prior_reports() {
    let gate = Barrier::new(2);
    let calls = AtomicUsize::new(0);
    let (_, draft, errors) = coordinate(
        [None, None],
        || Ok(()),
        |i, prior| {
            let call = calls.fetch_add(1, Ordering::SeqCst);
            if i < 2 {
                gate.wait();
                assert!(prior.is_empty());
            } else {
                assert_eq!(call, 2);
                assert_eq!(prior.len(), 2);
            }
            Ok(list())
        },
    )
    .unwrap();
    assert!(errors.is_empty() && draft.is_some());
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[test]
fn partial_failure_retry_and_cancel_never_fake_a_clean_review() {
    let (reports, draft, errors) = coordinate(
        [None, None],
        || Ok(()),
        |i, _| {
            if i == 1 {
                Err("Timeout".into())
            } else {
                Ok(list())
            }
        },
    )
    .unwrap();
    assert!(reports[0].is_some() && reports[1].is_none() && draft.is_none());
    assert_eq!(errors.len(), 1);
    let (both, draft, _) = coordinate(
        reports,
        || Ok(()),
        |i, _| {
            assert_ne!(i, 0);
            if i == 2 {
                Err("Timeout".into())
            } else {
                Ok(list())
            }
        },
    )
    .unwrap();
    assert!(both.iter().all(Option::is_some) && draft.is_none());
    assert!(coordinate(both, || Err("Cancelled".into()), |_, _| panic!()).is_err());
    assert!(parse("{}").is_err());
    assert!(parse("No issues").is_err());
}

#[test]
fn rejects_malformed_graphs_overrides_and_unavailable_providers() {
    let roles = [
        ("parallel", "parallel", None),
        ("review-a", "review", Some("pi")),
        ("review-b", "review", Some("codex")),
        ("join", "join", None),
        ("finish", "finish", Some("claude")),
    ];
    let mut graph = ModeGraph {
        nodes: roles
            .map(|(id, kind, provider)| ModeNode {
                id: id.into(),
                kind: kind.into(),
                provider: provider.map(String::from),
                tools: Some(vec![]),
                isolate: true,
                permission: READ.into(),
                ..Default::default()
            })
            .into(),
        edges: [(0, 1), (0, 2), (1, 3), (2, 3), (3, 4)]
            .map(|(a, b)| modes::ModeEdge {
                from: roles[a].0.into(),
                to: roles[b].0.into(),
                when: "always".into(),
            })
            .into(),
    };
    let mut req: PromptRequest = serde_json::from_value(json!({
        "project":".","agent":"codex","session":"test","turnId":"test","prompt":"review",
        "permissionMode":READ,"timeoutSecs":1,"workMode":ID,
        "modeSpec":{"id":ID,"engine":"pipeline","tools":[],"permission":READ}
    }))
    .unwrap();
    assert!(validate(&req, &graph, None).is_ok());
    assert!(validate(&req, &graph, Some(&[])).is_err());
    req.allow_all = true;
    assert!(validate(&req, &graph, None).is_err());
    req.allow_all = false;
    req.policy_override = Some("{}".into());
    assert!(validate(&req, &graph, None).is_err());
    req.policy_override = None;
    graph.nodes[4].provider = Some("pi".into());
    assert!(validate(&req, &graph, None).is_err());
    graph.nodes[4].provider = Some("claude".into());
    graph.nodes[4].permission = "full-access".into();
    assert!(validate(&req, &graph, None).is_err());
    graph.nodes[4].permission = READ.into();
    graph.edges.clear();
    assert!(validate(&req, &graph, None).is_err());
}

#[test]
fn snapshot_covers_layers_and_exclusions_without_changing_index() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let run = |args: &[&str]| crate::git::command::git(root, args).unwrap();
    let capture = || snapshot::capture(root, root, || Ok(()));
    run(&["init", "-b", "main"]);
    assert!(capture().is_err());
    fs::write(root.join("a.txt"), "base\n").unwrap();
    fs::write(root.join("old.txt"), "moved\n").unwrap();
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    run(&["add", "."]);
    let commit = || {
        run(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "fixture",
        ])
    };
    commit();
    assert!(capture().unwrap().files.is_empty());
    run(&["checkout", "-b", "topic"]);
    fs::write(root.join("a.txt"), "committed\n").unwrap();
    run(&["mv", "old.txt", "new.txt"]);
    run(&["add", "."]);
    commit();
    fs::write(root.join("a.txt"), "staged\n").unwrap();
    run(&["add", "a.txt"]);
    fs::write(root.join("a.txt"), "unstaged\n").unwrap();
    fs::write(root.join("note.txt"), "untracked\n").unwrap();
    fs::write(root.join("ignored.txt"), "ignored\n").unwrap();
    fs::write(root.join("data.bin"), [0, 1, 2]).unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let snap = capture().unwrap();
    assert_eq!(index, fs::read(root.join(".git/index")).unwrap());
    for label in [
        "Committed",
        "Staged",
        "Unstaged",
        "Untracked",
        "old.txt",
        "new.txt",
        "note.txt",
    ] {
        assert!(snap.patch.contains(label), "{label}");
    }
    assert!(!snap.patch.contains("ignored.txt") && !snap.patch.contains("data.bin"));
    assert!(snap.omitted > 0);
    fs::write(root.join("note.txt"), "drift\n").unwrap();
    assert_ne!(snap, capture().unwrap());
    run(&["branch", "-m", "main", "alternate"]);
    assert!(capture().is_err());
}
