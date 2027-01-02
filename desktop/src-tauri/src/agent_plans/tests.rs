use super::*;

const NOW: u64 = 1_700_000_000_000;

fn plan(id: &str, text: &str) -> StoredPlan {
    StoredPlan { turn_id: id.into(), markdown: text.into(), linked_path: None }
}

fn draft(session: &str) -> StoredPlanRecord {
    StoredPlanRecord {
        agent: "codex".into(),
        session: session.into(),
        active: Some(plan("t1", "# Plan: Café\r\n---\r\n- [ ] Test\n")),
        updated_at_ms: NOW,
        ..Default::default()
    }
}

fn load(root: &Path, when: u64) -> Vec<StoredPlanRecord> {
    list(root.to_str().unwrap(), when).unwrap()
}

#[test]
fn markdown_and_dates_survive_revisions_and_a_project_move() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("original");
    fs::create_dir(&project).unwrap();
    assert!(load(&project, NOW).is_empty());
    assert!(!project.join(".ce-ade").exists());
    let mut record = draft("chat: ../One/Δ");
    save(&project, &record, false).unwrap();
    let doc = documents(&project, false).unwrap().pop().unwrap();
    assert_eq!(doc.path.parent().unwrap(), project.join(".ce-ade/plans"));
    let text = fs::read_to_string(&doc.path).unwrap();
    assert!(text.starts_with("---\nschema: ce-ade-plan/v1\n"));
    assert!(text.contains("sessionId:") && text.contains("status: active"));
    assert!(!text.contains(project.to_str().unwrap()));
    assert_eq!(load(&project, NOW)[0].active, record.active);
    let created = doc.header.created_at;
    record.updated_at_ms += 123;
    record.active.as_mut().unwrap().markdown.push_str("More");
    save(&project, &record, false).unwrap();
    let doc = read_document(&doc.path, false).unwrap();
    assert_eq!(doc.header.created_at, created);
    assert_ne!(doc.header.updated_at, created);
    assert_eq!(doc.updated_ms, NOW + 123);
    let moved = temp.path().join("moved");
    fs::rename(&project, &moved).unwrap();
    let records = load(&moved, NOW + 100 * COMPLETED_MS);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].session, record.session);
    assert_eq!(records[0].active, record.active);
    assert_eq!(records[0].project, moved.to_str().unwrap());
    assert!(save(&project, &record, false).is_err());
    assert!(!project.exists());
}

#[test]
fn completion_and_archival_are_per_plan_not_per_session() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut first = draft("main");
    save(root, &first, false).unwrap();
    first.active = None;
    first.completed.push(plan("t1", "- [x] Complete"));
    first.updated_at_ms += 10;
    save(root, &first, false).unwrap();
    assert!(load(root, NOW + 10)[0].active.is_none());
    let mut next = draft("main");
    next.active = Some(plan("t2", "Another plan"));
    next.updated_at_ms += 100;
    save(root, &next, false).unwrap();
    let boundary = NOW + 10 + COMPLETED_MS;
    let at = load(root, boundary);
    assert_eq!(at[0].active, next.active);
    assert_eq!(at[0].completed, first.completed);
    let after = load(root, boundary + 1);
    assert_eq!(after[0].active, next.active);
    assert!(after[0].completed.is_empty());
    assert_eq!(documents(root, true).unwrap()[0].markdown, "- [x] Complete");
    save(root, &next, false).unwrap();
    assert_eq!(documents(root, false).unwrap().len(), 1);
}

#[test]
fn discard_and_chat_closure_preserve_other_chats_archived_versions_and_standalone_files() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path();
    let mut one = draft("same");
    one.completed.push(plan("prior", "previous"));
    save(project, &one, false).unwrap();
    save(project, &draft("other"), false).unwrap();
    save(project, &StoredPlanRecord { agent: "pi".into(), ..draft("same") }, false).unwrap();
    let dir = folder(project, false, false).unwrap();
    let archive = folder(project, true, true).unwrap();
    for target in [&dir, &archive] {
        fs::write(target.join("tasks.md"), "- [ ] Mine").unwrap();
        fs::write(target.join("ce-ade-bad.md"), "---\nmalformed\n---\ntext").unwrap();
        fs::write(target.join("example.tmp"), "keep").unwrap();
        fs::copy(dir.join(filename("codex", "same", "t1")), target.join("ce-ade-copy.md")).unwrap();
    }
    archive_chat(project, "codex", "same", true).unwrap();
    assert_eq!(documents(project, true).unwrap().len(), 1);
    assert_eq!(documents(project, false).unwrap().len(), 3);
    one.active = Some(plan("t1", "recreated"));
    save(project, &one, false).unwrap();
    archive_chat(project, "codex", "same", false).unwrap();
    archive_chat(project, "codex", "same", false).unwrap();
    let records = load(project, NOW);
    assert_eq!(records.len(), 2);
    assert!(records.iter().all(|r| r.agent != "codex" || r.session != "same"));
    let candidates = documents(project, true).unwrap();
    assert_eq!(candidates.len(), 3);
    assert!(candidates.iter().any(|d| d.markdown == "recreated"));
    for target in [&dir, &archive] {
        assert_eq!(fs::read_to_string(target.join("tasks.md")).unwrap(), "- [ ] Mine");
        assert!(target.join("ce-ade-bad.md").is_file());
        assert!(target.join("ce-ade-copy.md").is_file());
        assert!(target.join("example.tmp").is_file());
    }
}

#[test]
fn legacy_json_migrates_once_by_path_or_id_and_never_overwrites_new_work() {
    let legacy = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    for source in ["C:\\old", "83b3eb22-3710-489c-a0c8-6d36b491f7c3"] {
        let key = project_key(source);
        let dir = legacy.path().join(format!("{:016x}", fnv1a_64(&key)));
        fs::create_dir(&dir).unwrap();
        let mut record = draft(source);
        record.project_key = key;
        record.project = source.into();
        record.completed.push(plan("t0", "history"));
        let json = dir.join("chat.json");
        fs::write(&json, serde_json::to_vec(&record).unwrap()).unwrap();
        fs::write(dir.join("broken.json"), "bad").unwrap();
        if source.starts_with("C:") {
            record.active = Some(plan("t1", "already here"));
            save(root, &record, false).unwrap();
        }
        import_legacy(legacy.path(), root, source).unwrap();
        import_legacy(legacy.path(), root, source).unwrap();
        assert!(!json.exists());
        assert!(dir.join("broken.json").exists());
        let saved = load(root, NOW).into_iter().find(|r| r.session == source).unwrap();
        assert_eq!(saved.active, record.active);
        assert_eq!(saved.completed, record.completed);
        assert_eq!(saved.updated_at_ms, NOW);
    }
    assert_eq!(documents(root, true).unwrap().len(), 1);
    assert_eq!(documents(root, false).unwrap().len(), 4);
}

#[test]
fn importing_another_turn_does_not_replace_an_existing_project_draft() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let current = draft("main");
    let mut incoming = current.clone();
    incoming.active = Some(plan("t2", "different local draft"));
    incoming.updated_at_ms += 10;
    save(root, &current, false).unwrap();
    save(root, &incoming, true).unwrap();
    assert_eq!(load(root, NOW + 10)[0].active, current.active);
    assert_eq!(documents(root, false).unwrap().len(), 1);
    assert_eq!(documents(root, true).unwrap()[0].markdown, "different local draft");
}

#[test]
fn linked_plan_tracks_its_original_and_never_archives_it() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let file = folder(root, false, true).unwrap().join("Road map.MD");
    let prefix = "\u{feff}---\r\ncustom: Café\r\n---\r\n";
    fs::write(&file, format!("{prefix}# Road map\r\n- [ ] Try")).unwrap();
    let original = source::source(root, file.to_str().unwrap(), None).unwrap();
    assert_eq!(original.path, ".ce-ade/plans/Road map.MD");
    assert_eq!(original.markdown, "# Road map\n- [ ] Try");
    let mut record = draft("main");
    let mut link = plan("t1", &original.markdown);
    link.linked_path = Some(original.path.clone());
    record.active = Some(link.clone());
    save(root, &record, false).unwrap();
    assert!(documents(root, false).unwrap()[0].markdown.is_empty());
    assert_eq!(load(root, NOW)[0].active, record.active);
    link.markdown = "# Done\n- [x] Try".into();
    assert!(source::update_link(root, "codex", "other", &link, &original.markdown).is_err());
    source::update_link(root, "codex", "main", &link, &original.markdown).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), format!("{prefix}# Done\r\n- [x] Try"));
    fs::write(&file, "external change").unwrap();
    assert!(source::update_link(root, "codex", "main", &link, &original.markdown).is_err());
    assert_eq!(load(root, NOW)[0].active.as_ref().unwrap().markdown, "external change");
    archive_chat(root, "codex", "main", true).unwrap();
    assert!(source::update_link(root, "codex", "main", &link, "external change").is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "external change");
    assert!(load(root, NOW).is_empty());
}

#[test]
fn links_must_be_readable_project_markdown() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let outside = tempfile::tempdir().unwrap();
    let other = outside.path().join("outside.md");
    fs::write(&other, "private").unwrap();
    fs::write(root.join(".agentignore"), "ignored.md\n").unwrap();
    for path in ["ignored.md", "file.txt", "secret.md"] {
        fs::write(root.join(path), if path == "secret.md" { "\0" } else { "text" }).unwrap();
    }
    for path in [other.to_str().unwrap(), "../outside.md", "missing.md", "file.txt", "ignored.md", "secret.md"] {
        assert!(source::source(root, path, None).is_err(), "{path}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&other, root.join("escape.md")).unwrap();
    #[cfg(windows)]
    let _ = std::os::windows::fs::symlink_file(&other, root.join("escape.md"));
    assert!(source::source(root, "escape.md", None).is_err());
}

#[test]
fn invalid_destinations_and_links_are_not_followed_or_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path();
    let dir = folder(project, false, true).unwrap();
    let record = draft("one");
    let path = dir.join(filename("codex", "one", "t1"));
    fs::write(&path, "my notes").unwrap();
    assert!(save(project, &record, false).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "my notes");
    assert!(load(project, NOW).is_empty());
    let outside = tempfile::tempdir().unwrap();
    let archive = dir.join("archive");
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), &archive).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_dir(outside.path(), &archive).is_err() {
        // Developer Mode may be off. A file at a directory boundary must be refused too.
        fs::write(&archive, "not a directory").unwrap();
    }
    save(project, &draft("other"), false).unwrap();
    assert!(archive_chat(project, "codex", "other", false).is_err());
    assert!(documents(project, true).is_err());
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
    assert_eq!(load(project, NOW).len(), 1);
}
