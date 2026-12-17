#[allow(dead_code)]
#[path = "../src/agent_ignore.rs"]
mod agent_ignore;
#[allow(dead_code)]
#[path = "../src/suggestion_ignore.rs"]
mod suggestion_ignore;
#[path = "../src/explorer_ignore.rs"]
mod explorer_ignore;

#[test]
fn explorer_marks_follow_project_rules() {
    use explorer_ignore::{Entry, marks};
    use std::fs;
    let root = std::env::current_exe().unwrap().with_extension(format!("test-{}", std::process::id()));
    let config = root.join(".ce-ade");
    let ignore_dir = config.join("ignore");
    fs::create_dir_all(&ignore_dir).unwrap();
    let rows = || [
        ("private", true), ("private/app.ts", false), ("allowed.ts", false),
        ("other.ts", false), ("legacy.js", false), ("plain.js", false), ("../outside.ts", false),
    ].into_iter().map(|(path, folder)| Entry { path: path.into(), folder }).collect();
    assert!(marks(&root, rows(), "").is_empty());
    fs::write(config.join(".agent_ignore"), "legacy.js").unwrap();
    fs::write(config.join(".agentignore"), "legacy.js").unwrap();
    fs::write(config.join(".suggestion_ignore"), "plain.js").unwrap();
    assert!(marks(&root, rows(), "").is_empty());
    fs::write(ignore_dir.join("agent.ignore"), "private/\n!private/app.ts").unwrap();
    fs::write(ignore_dir.join("suggestion.ignore"), "*.ts\n!allowed.ts").unwrap();
    assert!(marks(&root, rows(), "allowed.ts").iter().any(|m| m.path == "allowed.ts" && m.suggestion));
    let result = marks(&root, rows(), "");
    let flags: Vec<_> = result.iter().map(|m| (m.path.as_str(), m.agent, m.suggestion)).collect();
    assert_eq!(flags, [
        ("private", true, false), ("private/app.ts", true, true),
        ("other.ts", false, true),
    ]);
    fs::write(ignore_dir.join("suggestion.ignore"), "private/").unwrap();
    assert!(marks(&root, rows(), "")[0].suggestion);
    fs::remove_dir_all(&root).unwrap();
}
