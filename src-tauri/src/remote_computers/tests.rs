use super::*;
use sha2::{Digest, Sha256};

fn entry(name: &str, bytes: &[u8]) -> Entry {
    Entry {
        path: name.into(),
        size: bytes.len() as u64,
        hash: format!("{:x}", Sha256::digest(bytes)),
    }
}
#[test]
fn change_counts_do_not_disclose_paths_or_duplicate_moves() {
    let before = [entry("private.path",b"old"),entry("gone",b"delete"),entry("move",b"same")];
    let after = [entry("private.path",b"new"),entry("renamed",b"same"),entry("copy",b"same")];
    assert_eq!(change_summary(&before, &before), None);
    assert_eq!(change_summary(&before, &after).as_deref(),
        Some("Files · 1 added, 1 modified, 1 deleted, 1 renamed"));
}

#[test]
fn connected_edits_require_local_access_grant_and_isolation() {
    for mode in ["read-project-ask", "read-project-strict"] {
        assert_eq!(computer_permission(mode, true, true).unwrap(), "read-project-strict");
    }
    for mode in ["full-access", "edit-project-ask", "read-anywhere-edit-project"] {
        assert_eq!(computer_permission(mode, true, false).unwrap(), "read-project-strict");
        assert_eq!(computer_permission(mode, false, true).unwrap(), "read-project-strict");
        assert_eq!(computer_permission(mode, true, true).unwrap(), "edit-project-ask");
    }
    assert!(computer_permission("unknown", true, true).is_err());
}

#[test]
fn hostile_names_duplicates_and_limits() {
    for name in [
        "../x",
        "x/../y",
        "a\\b",
        "a:b",
        "/x",
        "NUL.txt",
        "aux ",
        "lpt¹.log",
        "a//b",
        ".env.local",
        "auth.json",
        ".ce-ade/tasks.yml",
        ".git/config",
        ".codex/config.toml",
        "x/.ssh/id",
    ] {
        assert!(validate(&[entry(name, b"")], 10, 1).is_err(), "{name}");
    }
    let a = entry("Test", b"ab");
    for other in ["TEST", "test/a"] {
        assert!(validate(&[a.clone(), entry(other, b"")], 100, 10).is_err())
    }
    assert!(validate(&[a.clone()], 1, 10).is_err());
    assert!(validate(&[a], 2, 0).is_err());
}

#[test]
fn staged_round_trip_and_revocation() {
    let base = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&base).unwrap();
    let peer = Uuid::new_v4();
    let bytes = vec![0xff; CHUNK * 8 + 3];
    let files = vec![entry("nested/ø.bin", &bytes), entry("empty", b"")];
    let op = Operation {
        stopped: AtomicBool::new(false),
        body: Mutex::new(Body::Running),
    };
    let start =
        || Incoming::start(base.clone(), peer, files.clone(), MAX_BYTES, MAX_FILES).unwrap();
    let mut input = start();
    assert!(input.finish(&op).is_err());
    assert!(input.write(1, 0, b"").is_err());
    for (i, data) in bytes.chunks(CHUNK).enumerate() {
        input.write(0, (i * CHUNK) as u64, data).unwrap();
    }
    input.write(1, 0, b"").unwrap();
    let done = input.finish(&op).unwrap();
    assert_eq!(fs::read(done.join("nested/ø.bin")).unwrap(), bytes);
    assert!(input.finish(&op).is_err());
    let mut same = start();
    assert_eq!(same.reuse(done.clone(), &op).unwrap(), vec![0, 1]);
    assert!(same.finish(&op).is_ok());
    let mut mixed = Incoming::start(base.clone(), peer, vec![entry("nested/ø.bin", b"new"), entry("empty", b"")], 8, 2).unwrap();
    assert_eq!(mixed.reuse(done.clone(), &op).unwrap(), vec![1]);
    mixed.write(0, 0, b"new").unwrap();
    assert!(mixed.finish(&op).is_ok());
    let mut unrelated = Incoming::start(base.clone(), Uuid::new_v4(), files.clone(), MAX_BYTES, MAX_FILES).unwrap();
    assert!(unrelated.reuse(done.clone(), &op).unwrap().is_empty());
    drop(unrelated);
    let mut another = start();
    for (i, data) in bytes.chunks(CHUNK).enumerate() {
        another.write(0, (i * CHUNK) as u64, data).unwrap();
    }
    another.write(1, 0, b"").unwrap();
    let partial = another.dir.clone();
    op.stopped.store(true, Ordering::Release);
    assert!(another.finish(&op).is_err());
    drop(another);
    assert!(!partial.exists());
    assert!(done.join("empty").exists());
    let mut broken = Incoming::start(base.clone(), peer, vec![entry("f", b"x")], 8, 1).unwrap();
    assert!(broken.write(0, 0, b"y").is_err());
    drop(broken);
    fs::remove_dir_all(base).unwrap();
}
#[test]
fn project_exclusions() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    for (name, bytes) in [
        (".env", "x"),
        (".agentignore", "private.txt"),
        ("private.txt", "x"),
        ("ok.txt", "ok"),
        (".gitignore", "ignored"),
        ("ignored", "x"),
    ] {
        fs::write(root.join(name), bytes).unwrap();
    }
    let files = collect(Some(&root), &[root.clone()]).unwrap();
    assert_eq!(manifest(&files), vec![entry("ok.txt", b"ok")]);
    assert!(collect(Some(&root), &[root.join("private.txt")]).is_err());
    files[0].check_chunk(0, b"ok").unwrap();
    fs::write(root.join("ok.txt"), "no").unwrap();
    assert!(
        files[0]
            .check_chunk(0, &fs::read(root.join("ok.txt")).unwrap())
            .is_err()
    );
    fs::remove_dir_all(root).unwrap();
}
