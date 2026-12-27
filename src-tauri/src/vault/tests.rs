use super::index::{self, Match};
use super::mcp::Vault;
use super::runs::{self, Change, Kind};
use super::{is_session, note};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;

struct Dir {
    base: tempfile::TempDir,
    root: PathBuf,
}

impl Dir {
    fn new() -> Self {
        let base = tempfile::tempdir().unwrap();
        fs::create_dir(base.path().join("vault")).unwrap();
        let root = base.path().join("vault").canonicalize().unwrap();
        Self { base, root }
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.root.join(path)).ok()
    }

    fn index(&self) -> PathBuf {
        self.base.path().join("cache").join("index.sqlite")
    }

    fn store(&self) -> PathBuf {
        self.base.path().join("runs")
    }

    fn update(&self, paths: Option<&[&str]>) -> usize {
        let paths = paths.map(|paths| paths.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>());
        index::update(&self.index(), &self.root, paths.as_deref()).unwrap()
    }

    fn find(&self, query: &str) -> Vec<String> {
        self.hits(query, None, Match::All).into_iter().map(|hit| hit.path).collect()
    }

    fn hits(&self, query: &str, current: Option<&str>, mode: Match) -> Vec<index::Hit> {
        index::search(&self.index(), &self.root, query, current, mode, 50).unwrap()
    }

    fn vault(&self) -> Vault {
        Vault { root: self.root.clone(), index: self.index(), checked: Default::default() }
    }
}

#[test]
fn only_knowledge_chats_are_knowledge_sessions() {
    assert!(is_session("knowledge-vault") && is_session("knowledge-vault-mx1"));
    assert!(!is_session("knowledge-vaults") && !is_session("main") && !is_session("my-knowledge-vault"));
}

#[test]
fn notes_split_by_heading_and_skip_code() {
    let text = "---\ntitle: \"The Plan\"\naliases:\n  - Roadmap\ntags: [work, '#deep/dive']\n---\nIntro [[Alpha#Part|label]]\n# One\n- [ ] Call Zoë\n`#not [[Nope]]`\n```md\n# Not a heading\n#fake [[Fake]]\n```\n## Two\r\n- [x] Done #home\n";
    let note = note::parse("Folder/Plan.md", text);
    assert_eq!(note.title, "The Plan");
    assert_eq!(note.aliases, ["Roadmap"]);
    assert_eq!(note.tags, ["deep/dive", "home", "work"]);
    assert_eq!(note.links, ["Alpha"]);
    assert_eq!(note.tasks.iter().map(|task| (task.text.as_str(), task.done, task.line)).collect::<Vec<_>>(), [("Call Zoë", false, 9), ("Done #home", true, 16)]);
    assert_eq!(note.sections.iter().map(|part| (part.heading.as_str(), part.start, part.end)).collect::<Vec<_>>(), [("", 1, 7), ("One", 8, 14), ("Two", 15, 17)]);
}

#[test]
fn search_keeps_the_existing_syntax_and_ranks_by_relevance() {
    let dir = Dir::new();
    dir.write("Projects/Alpha.md", "---\ntags: [work]\n---\n# Alpha\nSee [[Beta]]\n- [ ] Write draft\n## Budget\nThe budget is 40 euro.\n");
    dir.write("Projects/Beta.md", "---\naliases: [Bee]\n---\n# Beta\n#home\n- [x] Paid\n");
    dir.write("Inbox.md", "# Inbox\nOne line mentions the budget and Alpha in passing among many other unrelated words here.\n");
    dir.write("Budget.md", "# Budget\nTotals.\n");
    dir.write("Reis/Café in Köln.md", "# Reis\nÜberall Kaffee.\n");
    dir.update(None);

    assert_eq!(dir.find("tag:work"), ["Projects/Alpha.md"]);
    assert_eq!(dir.find("path:Projects file:Beta"), ["Projects/Beta.md"]);
    assert_eq!(dir.find("file:projects"), Vec::<String>::new(), "file: does not search folders");
    assert_eq!(dir.find("\"Write draft\" task:open"), ["Projects/Alpha.md"]);
    assert_eq!(dir.find("task:done"), ["Projects/Beta.md"]);
    assert_eq!(dir.find("Alpha -draft"), ["Inbox.md"]);
    assert_eq!(dir.find("udge -file:Budget -file:Inbox"), ["Projects/Alpha.md"], "part of a word still matches");
    assert_eq!(dir.find("köln"), ["Reis/Café in Köln.md"]);
    assert_eq!(dir.find("budget")[0], "Budget.md", "a title match comes first");
    let hit = &dir.hits("euro", None, Match::All)[0];
    assert_eq!((hit.heading.as_str(), hit.line, hit.snippet.as_str()), ("Budget", 8, "The budget is 40 euro."));

    let asked = dir.hits("How many euro is the Alpha budget?", None, Match::Any);
    assert_eq!((asked[0].path.as_str(), asked[0].heading.as_str()), ("Projects/Alpha.md", "Budget"));
    assert!(dir.hits("zzz \" ' ) OR AND *", None, Match::Any).is_empty(), "query text cannot break the search");
    dir.write("Near.md", "# Near\nshared words, [[Inbox]]\n");
    dir.write("Away.md", "# Away\nshared words, nothing\n");
    dir.update(None);
    assert_eq!(dir.hits("shared", Some("Inbox.md"), Match::All)[0].path, "Near.md", "notes linked with the open one come first");
}

#[test]
fn the_index_follows_changes_and_rebuilds_the_same_results() {
    let dir = Dir::new();
    dir.write("a.md", "# A\nfirst\n");
    dir.write("sub/b.md", "# B\nfirst\n");
    dir.write("sub/c.md", "# C\nfirst\n");
    for path in [".ce-ade-vault/rules/x.md", ".ce-ade-vault/trash/1__old.md", "node_modules/p/readme.md", ".git/notes.md", "image.png"] {
        dir.write(path, "first");
    }
    assert_eq!(dir.update(None), 3);
    assert_eq!(dir.update(None), 0, "nothing changed");
    assert_eq!(dir.find("first").len(), 3);

    dir.write("a.md", "# A\nsecond text\n");
    assert_eq!(dir.update(Some(&["a.md"])), 1);
    assert_eq!(dir.find("second"), ["a.md"]);
    fs::rename(dir.root.join("sub/b.md"), dir.root.join("sub/renamed.md")).unwrap();
    dir.update(Some(&["sub/b.md", "sub/renamed.md"]));
    assert_eq!(dir.find("file:renamed"), ["sub/renamed.md"]);
    assert!(dir.find("file:b.md").is_empty());
    fs::remove_dir_all(dir.root.join("sub")).unwrap();
    dir.update(Some(&["sub"]));
    assert!(dir.find("path:sub").is_empty());

    dir.write("d.md", "# D\nsecond note\n");
    dir.update(None);
    let before = dir.hits("second", None, Match::All);
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(dir.base.path().join("cache").join(format!("index.sqlite{suffix}")));
    }
    dir.update(None);
    assert_eq!(dir.hits("second", None, Match::All), before, "a deleted cache gives the same results");
    fs::write(dir.index(), "not a database, only text that is long enough to have a header").unwrap();
    assert_eq!(dir.hits("second", None, Match::All), before, "a damaged cache is built again");
}

#[test]
fn a_run_can_be_undone_after_a_restart() {
    let dir = Dir::new();
    let store = dir.store();
    dir.write("edit.md", "one\r\ntwo\r\n");
    dir.write("gone.md", "kept text");
    dir.write("old name.md", "moves along");
    dir.write("same.md", "same");
    dir.write("private.md", "ignored by git");
    dir.write(".gitignore", "private.md\n");
    fs::write(dir.root.join("legacy.txt"), [b'c', 0xe9]).unwrap();
    runs::begin(&store, &dir.root, "run-1", "Tidy", Some("chat".into())).unwrap();
    assert!(runs::begin(&store, &dir.root, "run-1", "again", None).is_err());

    dir.write("edit.md", "one\r\nTWO\r\n");
    fs::remove_file(dir.root.join("gone.md")).unwrap();
    fs::rename(dir.root.join("old name.md"), dir.root.join("new name.md")).unwrap();
    dir.write("New/fresh.md", "created");
    dir.write("private.md", "changed");
    fs::write(dir.root.join("legacy.txt"), "plain").unwrap();
    let run = runs::finish(&store, &dir.root, "run-1", false).unwrap().unwrap();
    let kinds: Vec<_> = run.files.iter().map(|file| (file.path.as_str(), file.kind)).collect();
    assert_eq!(kinds, [
        ("New/fresh.md", Kind::Created), ("edit.md", Kind::Modified), ("gone.md", Kind::Deleted),
        ("legacy.txt", Kind::Modified), ("new name.md", Kind::Renamed), ("private.md", Kind::Modified),
    ]);
    assert_eq!(runs::list(&store).unwrap()[0].chat.as_deref(), Some("chat"));
    assert_eq!(runs::text(&store, &dir.root, "run-1", "edit.md").unwrap().before.as_deref(), Some("one\r\ntwo\r\n"));

    // Nothing is held in memory between these calls, so this is also what a restart sees.
    let undone = runs::undo(&store, &dir.root, "run-1", None).unwrap();
    assert!(undone.skipped.is_empty(), "{:?}", undone.skipped);
    assert_eq!(dir.read("edit.md").unwrap(), "one\r\ntwo\r\n");
    assert_eq!(dir.read("gone.md").unwrap(), "kept text");
    assert_eq!(dir.read("old name.md").unwrap(), "moves along");
    assert_eq!(dir.read("private.md").unwrap(), "ignored by git");
    assert_eq!(fs::read(dir.root.join("legacy.txt")).unwrap(), [b'c', 0xe9]);
    assert!(dir.read("new name.md").is_none() && dir.read("New/fresh.md").is_none());
    assert!(undone.run.files.iter().all(|file| file.undone));
    assert!(runs::begin(&store, &dir.root, "../x", "", None).is_err());
}

#[test]
fn undo_keeps_what_you_changed() {
    let dir = Dir::new();
    let store = dir.store();
    for name in ["later.md", "during.md", "plain.md", "back.md"] {
        dir.write(name, "before");
    }
    runs::begin(&store, &dir.root, "r", "", None).unwrap();
    for name in ["later.md", "during.md", "plain.md"] {
        dir.write(name, "by the agent");
    }
    fs::remove_file(dir.root.join("back.md")).unwrap();
    runs::mark(&store, &["during.md".into()]).unwrap();
    runs::finish(&store, &dir.root, "r", false).unwrap();
    dir.write("later.md", "by you");
    dir.write("back.md", "made again");

    let undone = runs::undo(&store, &dir.root, "r", None).unwrap();
    assert_eq!(undone.skipped.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["back.md", "during.md", "later.md"]);
    assert_eq!(dir.read("later.md").unwrap(), "by you");
    assert_eq!(dir.read("during.md").unwrap(), "by the agent");
    assert_eq!(dir.read("back.md").unwrap(), "made again");
    assert_eq!(dir.read("plain.md").unwrap(), "before");

    runs::begin(&store, &dir.root, "quiet", "", None).unwrap();
    assert!(runs::finish(&store, &dir.root, "quiet", false).unwrap().unwrap().files.is_empty());
    assert_eq!(runs::list(&store).unwrap().len(), 1, "a run without changes is not kept");
    assert!(runs::finish(&store, &dir.root, "never", false).unwrap().is_none());
}

fn change(path: &str, expected: Option<&str>, text: Option<&str>) -> Change {
    Change { path: path.into(), expected: expected.map(str::to_owned), text: text.map(str::to_owned) }
}

#[test]
fn a_batch_is_checked_before_anything_is_written() {
    let dir = Dir::new();
    let store = dir.store();
    for at in 0..20 {
        dir.write(&format!("n{at}.md"), "old\r\nline\r\n");
    }
    let stale = vec![change("n0.md", Some("old\nline\n"), Some("new\n")), change("n1.md", Some("something else"), Some("new\n"))];
    assert!(runs::apply(&store, &dir.root, "stale", "", stale).unwrap_err().contains("n1.md"));
    assert_eq!(dir.read("n0.md").unwrap(), "old\r\nline\r\n");
    for path in ["../out.md", "/out.md", ".ce-ade-vault/settings.json", ".git/x.md", "run.exe"] {
        assert!(runs::apply(&store, &dir.root, "bad", "", vec![change(path, None, Some("x"))]).is_err(), "{path}");
    }

    let mut changes: Vec<Change> = (0..19).map(|at| change(&format!("n{at}.md"), Some("old\nline\n"), Some("new\nline\n"))).collect();
    changes.push(change("n19.md", Some("old\nline\n"), None));
    let run = runs::apply(&store, &dir.root, "batch", "Clean up", changes).unwrap();
    assert_eq!(run.files.len(), 20);
    assert_eq!(dir.read("n0.md").unwrap(), "new\r\nline\r\n", "line endings stay");
    let trash = dir.root.join(".ce-ade-vault/trash");
    assert!(dir.read("n19.md").is_none() && fs::read_dir(&trash).unwrap().count() == 1, "removed notes go to the trash");
    let undone = runs::undo(&store, &dir.root, "batch", None).unwrap();
    assert!(undone.skipped.is_empty());
    assert!((0..20).all(|at| dir.read(&format!("n{at}.md")).unwrap() == "old\r\nline\r\n"));
    assert_eq!(fs::read_dir(&trash).unwrap().count(), 0);
}

#[test]
fn a_batch_that_fails_part_way_puts_everything_back() {
    let dir = Dir::new();
    dir.write("a.md", "a");
    dir.write("b.md", "b");
    let mut locked = fs::metadata(dir.root.join("b.md")).unwrap().permissions();
    locked.set_readonly(true);
    fs::set_permissions(dir.root.join("b.md"), locked.clone()).unwrap();
    let changes = vec![change("a.md", Some("a"), Some("A")), change("b.md", Some("b"), Some("B"))];
    assert!(runs::apply(&dir.store(), &dir.root, "x", "", changes).unwrap_err().contains("Nothing was changed"));
    assert_eq!(dir.read("a.md").unwrap(), "a");
    assert!(runs::list(&dir.store()).unwrap().is_empty());
    #[allow(clippy::permissions_set_readonly_false)]
    locked.set_readonly(false);
    fs::set_permissions(dir.root.join("b.md"), locked).unwrap();
}

#[test]
fn vault_tools_answer_with_links_and_stay_inside_the_vault() {
    let dir = Dir::new();
    dir.write(".ce-ade/ignore/agent.ignore", "Secret/\n");
    dir.write("Projects/Alpha.md", "---\naliases: [First]\ntags: [work]\n---\n# Alpha\nSee [[Beta]].\n## Budget\nThe budget is 40 euro.\n- [ ] Pay Beta\n");
    dir.write("Projects/Beta.md", "# Beta\n#work\n- [x] Paid\n");
    dir.write("Secret/Diary.md", "# Diary\nbudget euro [[Alpha]]\n- [ ] hidden task\n");
    dir.write("credentials/keys.md", "budget euro");
    fs::write(dir.base.path().join("outside.md"), "budget outside").unwrap();
    let vault = dir.vault();
    let call = |name: &str, args: Value| vault.call(name, &args);

    let found = call("search_notes", json!({"query": "what is the budget in euro?"})).unwrap();
    let notes = found["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 1, "hidden notes are left out: {found}");
    assert_eq!(notes[0]["cite"], "[[Projects/Alpha#Budget]]");
    assert!(call("search_notes", json!({"query": "xylophone"})).unwrap()["message"].is_string());

    let read = call("read_note", json!({"path": "Projects/Alpha.md", "heading": "budget"})).unwrap();
    assert_eq!((read["startLine"].as_u64(), read["text"].as_str()), (Some(7), Some("## Budget\nThe budget is 40 euro.\n- [ ] Pay Beta\n")));
    let absolute = crate::files::display_path(&dir.root).join("Projects").join("Alpha.md").display().to_string();
    for name in ["First", "Alpha", "[[Projects/Alpha#Budget]]", "projects/alpha", "./Projects/Alpha.md", &absolute] {
        assert_eq!(call("read_note", json!({"path": name})).unwrap()["title"], "Alpha", "{name}");
    }
    let outside = dir.base.path().join("outside.md").display().to_string();
    for name in ["../outside.md", "Projects/../../outside.md", &outside, "Secret/Diary.md", "Diary", "credentials/keys.md", ".ce-ade-vault/settings.json", "missing"] {
        assert!(call("read_note", json!({"path": name})).is_err(), "{name}");
    }

    let related = call("related_notes", json!({"path": "Projects/Alpha.md"})).unwrap();
    assert_eq!(related["notes"].as_array().unwrap().len(), 1);
    assert_eq!((&related["notes"][0]["path"], &related["notes"][0]["linkedFromThisNote"]), (&json!("Projects/Beta.md"), &json!(true)));
    let tasks = call("list_tasks", json!({"folder": "Projects"})).unwrap();
    assert_eq!((tasks["total"].as_u64(), &tasks["tasks"][0]["line"]), (Some(1), &json!(9)));
    assert_eq!(call("list_tasks", json!({})).unwrap()["total"], 1);
    assert!(call("write_note", json!({"path": "x.md"})).is_err());
}

#[test]
fn a_link_cannot_lead_out_of_the_vault() {
    let dir = Dir::new();
    let outside = dir.base.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("note.md"), "needle").unwrap();
    dir.write("in.md", "nothing");
    #[cfg(windows)]
    let linked = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(crate::files::display_path(&dir.root).join("link")).arg(&outside)
        .output().is_ok_and(|output| output.status.success());
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&outside, dir.root.join("link")).is_ok();
    assert!(linked);
    assert!(dir.vault().call("read_note", &json!({"path": "link/note.md"})).is_err());
    assert_eq!(dir.vault().call("search_notes", &json!({"query": "needle"})).unwrap()["notes"], json!([]));
    assert!(runs::apply(&dir.store(), &dir.root, "x", "", vec![change("link/note.md", Some("needle"), Some("changed"))]).is_err());
    assert_eq!(fs::read_to_string(outside.join("note.md")).unwrap(), "needle");
}

/// Run with `cargo test --release vault::tests::large_vault -- --ignored --nocapture`.
#[test]
#[ignore = "timing"]
fn large_vault() {
    let dir = Dir::new();
    for at in 0..5000 {
        let topic = ["garden", "budget", "travel", "research", "music"][at % 5];
        dir.write(&format!("{topic}/Note {at}.md"), &format!(
            "---\ntags: [{topic}]\n---\n# Note {at}\nAbout {topic} number {at}. See [[Note {}]].\n{}\n## Details\n{}\n- [ ] Task {at}\n",
            (at * 7) % 5000, "Some longer paragraph about daily work and ideas. ".repeat(20), "Another paragraph with different words entirely. ".repeat(20)));
    }
    let time = |label: &str, work: &dyn Fn()| {
        let start = std::time::Instant::now();
        work();
        println!("{label}: {:?}", start.elapsed());
    };
    time("first index", &|| assert_eq!(dir.update(None), 5000));
    time("nothing changed", &|| assert_eq!(dir.update(None), 0));
    dir.write("garden/Note 0.md", "# Note 0\nchanged\n");
    time("one note", &|| assert_eq!(dir.update(Some(&["garden/Note 0.md"])), 1));
    time("search word", &|| assert!(!dir.find("research").is_empty()));
    time("search common words", &|| assert!(!dir.find("paragraph words").is_empty()));
    time("question", &|| assert!(!dir.hits("what are the ideas about travel number 4242", Some("garden/Note 0.md"), Match::Any).is_empty()));
    let store = dir.store();
    time("run begin", &|| runs::begin(&store, &dir.root, "r", "", None).unwrap());
    time("run finish", &|| drop(runs::finish(&store, &dir.root, "r", false).unwrap()));
}
