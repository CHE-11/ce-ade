use super::*;
use std::{fs, path::PathBuf};
struct Repo(PathBuf);
impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Repo {
    fn new() -> Self {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("ce-code-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let r = Self(dir.canonicalize().unwrap());
        r.git(&["init", "-q"]);
        r.git(&["config", "user.email", "test@example.invalid"]);
        r.git(&["config", "user.name", "Test"]);
        r.git(&["config", "commit.gpgsign", "false"]);
        for name in ["a", "b"] {
            fs::write(r.0.join(name), "base").unwrap();
        }
        r.git(&["add", "a", "b"]);
        r.git(&["commit", "-qm", "initial"]);
        r
    }
    fn git(&self, args: &[&str]) -> String {
        crate::git::command::git(&self.0, args).unwrap()
    }
}
#[test]
fn codemode_nested_repository() {
    let r = Repo::new();
    let parent = r.0.parent().unwrap();
    let name = r.0.file_name().unwrap().to_str().unwrap();
    let run = |dir: &str, file: &str| {
        project::call(
            Mode::ReadOnly,
            parent,
            &json!({"name":"git.show","args":[file,dir]}),
            &|| Ok(()),
        )
    };
    assert_eq!(run(name, "a").unwrap(), json!("base"));
    assert!(run(name, "../a").is_err());
    assert!(run("../outside", "a").is_err());
    let rules = r.0.join(crate::agent_ignore::RULES);
    fs::create_dir_all(rules.parent().unwrap()).unwrap();
    fs::write(rules, "a\n").unwrap();
    assert!(run(name, "a").is_err());
    assert!(project::path(parent, &format!("{name}/a")).is_err());
    let list = project::call(Mode::ReadOnly, parent, &json!({"name":"project.list","args":[name]}), &|| Ok(())).unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(list["items"][0]["path"], format!("{name}/b"));
}

#[test]
fn codemode_workspace_members_are_explicit_and_scoped() {
    // The worker is ce-ade's own program. Only `cargo test --test codemode` builds it for this.
    if option_env!("CARGO_BIN_EXE_ce-ade").is_none() {
        return;
    }
    let first = Repo::new();
    let second = Repo::new();
    let roots = [first.0.clone(), second.0.clone()];
    fs::write(second.0.join("a"), "第二").unwrap();
    let result = executor::execute(
        r#"async () => {
            const members = await workspace.members();
            return Promise.all(members.map(async ({index}) =>
                (await workspace.at(index).project.read("a")).lines[0]));
        }"#,
        &|| Ok(()),
        |v| project::member_call(&roots, v, &|| Ok(()), |_| false),
    ).unwrap();
    assert_eq!(result, json!(["base", "第二"]));
    for index in [json!(-1), json!(2), json!("0"), json!(null), json!(1)] {
        let request = json!({"member":index,"name":"project.read","args":["a"]});
        assert!(project::member_call(&roots, &request, &|| Ok(()), |p| p == second.0).is_err());
    }
    let write = json!({"member":0,"name":"project.write","args":["a","changed"]});
    assert!(project::member_call(&roots, &write, &|| Ok(()), |_| false).is_err());
    assert_eq!(fs::read_to_string(first.0.join("a")).unwrap(), "base");
    let read = json!({"member":0,"name":"project.read","args":["a"]});
    let checks = std::cell::Cell::new(0);
    assert!(project::member_call(&roots, &read, &|| {
        checks.set(checks.get()+1);
        if checks.get() >= 3 { Err("membership changed".into()) } else { Ok(()) }
    }, |_| false).is_err());
}

#[test]
fn codemode_large_historical_blob_and_cancelled_git() {
    let r = Repo::new();
    fs::write(r.0.join("a"), vec![b'x'; 524289]).unwrap();
    r.git(&["commit", "-qam", "large"]);
    fs::write(r.0.join("a"), "small").unwrap();
    let show = json!({"name":"git.show","args":["a"]});
    assert_eq!(project::call(Mode::ReadOnly, &r.0, &show, &|| Ok(())).unwrap_err(), "Git result too large");
    assert!(changes::bounded_git(&r.0, None, &["status"], &|| Err("cancelled".into())).is_err());
}

#[test]
fn stage_and_commit_preserve_other_changes() {
    let r = Repo::new();
    fs::write(r.0.join("b"), "other").unwrap();
    r.git(&["add", "b"]);
    fs::write(r.0.join("a"), "approved").unwrap();
    let stage = json!({"name":"git.stage","args":[["a"]]});
    changes::apply(&r.0, &stage, &changes::preview(&r.0, &stage).unwrap()).unwrap();
    let commit = json!({"name":"git.commit","args":[["a"],"scoped"]});
    let preview = changes::preview(&r.0, &commit).unwrap();
    fs::write(r.0.join("a"), "later").unwrap();
    changes::apply(&r.0, &commit, &preview).unwrap();
    assert_eq!(r.git(&["show", "HEAD:a"]), "approved");
    assert_eq!(r.git(&["show", "HEAD:b"]), "base");
    assert_eq!(r.git(&["show", ":b"]), "other");
    assert_eq!(fs::read_to_string(r.0.join("a")).unwrap(), "later");
}
#[test]
fn ancestor_and_stale_patch_rejected() {
    let r = Repo::new();
    let patch = json!({"name":"project.patch","args":["a","base","new"]});
    let preview = changes::preview(&r.0, &patch).unwrap();
    fs::write(r.0.join("a"), "changed").unwrap();
    assert!(changes::apply(&r.0, &patch, &preview).is_err());
    fs::remove_file(r.0.join("a")).unwrap();
    fs::create_dir(r.0.join("a")).unwrap();
    fs::write(r.0.join("a/b"), "child").unwrap();
    assert!(changes::preview(&r.0, &json!({"name":"git.stage","args":[["a/b"]]})).is_err());
    assert_eq!(r.git(&["show", ":a"]), "base");
}
#[test]
fn code_graph_replay_checks_live_authorization_and_generation() {
    let call = json!({"name":"project.graph","member":1,"args":["context","run"]});
    let value = json!({"available":true,"fresh":true,"generation":1,"items":[{"site":"run()"}]});
    let step = json!({"call":call,"result":value});
    for resume in [true,false] {
        assert_eq!(project::replay_read(&step,&call,resume,|| Ok(value.clone())).unwrap(),value);
        for key in ["generation","items","available"] {
            let mut changed = value.clone();
            changed[key] = serde_json::Value::Null;
            assert!(project::replay_read(&step,&call,resume,|| Ok(changed)).is_err());
        }
        assert!(project::replay_read(&step,&call,resume,|| Err("Restricted".into())).is_err());
        let stale=json!({"available":true,"fresh":false});
        let saved=json!({"call":call,"result":stale});
        assert!(project::replay_read(&saved,&call,resume,|| Ok(stale)).is_err());
    }
    let write=json!({"name":"project.patch"});
    let saved=json!({"call":write,"result":true});
    assert_eq!(project::replay_read(&saved,&write,false,|| unreachable!()).unwrap(),true);
}

#[test]
fn discovery_is_restricted() {
    let query=json!({"name":"project.graph","args":["context","watch_project"]});
    let root=std::path::Path::new(".");
    assert!(project::call(Mode::Off,root,&query,&||Ok(())).is_err());
    assert!(project::call(Mode::ReadOnly,root,&query,&||Err("expired".into())).is_err());
    assert_eq!(project::call(Mode::ReadOnly,root,&query,&||Ok(())).unwrap()["available"],false);
    assert!(project::describe(Mode::ReadOnly,"callers",false).unwrap().to_string().contains("project.graph"));
    assert_eq!(
        project::describe(Mode::ReadOnly, "git.commit", true).unwrap(),
        json!([])
    );
    assert_eq!(
        project::describe(Mode::Full, "git.commit", true)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn codemode_status_filters_ignore_patterns() {
    let r = Repo::new();
    fs::write(r.0.join("a"), "changed").unwrap();
    fs::write(r.0.join("b"), "changed").unwrap();
    let status = | | {
        project::call(
            Mode::ReadOnly,
            &r.0,
            &json!({"name":"git.status","args":[]}),
            &|| Ok(()),
        )
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
    };
    let rules = r.0.join(crate::agent_ignore::RULES);
    fs::create_dir_all(rules.parent().unwrap()).unwrap();
    fs::write(&rules, "# Hard-deny paths the agent must not view.\n# Negation (!) rules are not supported in this file.\n").unwrap();
    let comments = status();
    assert!(comments.contains(" a"), "{comments}");
    assert!(comments.contains(" b"), "{comments}");
    fs::write(&rules, "a\n").unwrap();
    let filtered = status();
    assert!(!filtered.lines().any(|line| line.ends_with(" a")), "{filtered}");
    assert!(filtered.lines().any(|line| line.ends_with(" b")), "{filtered}");
    fs::write(r.0.join(".agentignore"), "!a\nb\n").unwrap();
    let both = status();
    assert!(!both.lines().any(|line| line.ends_with(" a") || line.ends_with(" b")), "{both}");
    fs::create_dir(r.0.join("src")).unwrap();
    fs::write(r.0.join("src/.agentignore"), "/private/\n").unwrap();
    fs::create_dir(r.0.join("src/private")).unwrap();
    fs::write(r.0.join("src/private/data"), "hidden").unwrap();
    assert!(project::path(&r.0, "src/private/data").is_err());
    r.git(&["add", "src/private/data"]);
    assert!(!status().contains("src/private"));

    fs::write(r.0.join("résumé.txt"), "hidden").unwrap();
    fs::write(r.0.join(".agentignore"), "résumé.txt\n").unwrap();
    r.git(&["mv", "a", "renamed"]);
    let renamed = status();
    assert!(!renamed.contains("renamed"), "{renamed}");
    assert!(!renamed.contains(".txt"), "{renamed}");
    assert!(renamed.lines().any(|line| line.ends_with(" b")), "{renamed}");
}
