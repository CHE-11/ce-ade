//! Standalone Windows checks independent of the application's webview DLLs.
#![cfg(windows)]
#[path = "../src-tauri/src/agents/paseo_files.rs"]
mod files;
use files as paseo_files;
#[path = "../src-tauri/src/agents/paseo_host.rs"]
mod host;
use files::Target;
use std::{fs, path::PathBuf};

fn root() -> PathBuf {
    std::env::current_dir().unwrap()
}

// Only the Tauri and settings boundary is simulated. The filesystem and
// proposal implementations are the ones compiled into the desktop app.
struct AppHandle;
mod runtime {
    #[derive(PartialEq)]
    pub enum RuntimeId {
        Paseo,
    }
}
pub struct Project {
    id: String,
    path: String,
    local_path: bool,
}
impl Project {
    fn read_only(&self) -> bool {
        true
    }
}
struct PromptRequest {
    runtime: runtime::RuntimeId,
    agent: String,
    session: String,
    turn_id: String,
    policy_override: Option<String>,
    permission_mode: String,
    work_mode: Option<String>,
    project: String,
    additional_projects: Vec<Project>,
}
mod app_settings {
    pub use super::Project;
    use super::*;
    pub struct Agents {
        pub permission_mode: String,
    }
    pub struct Settings {
        pub projects: Vec<Project>,
        pub agents: Agents,
    }
    pub fn with_settings_lock<T>(run: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        run()
    }
    pub fn with_paseo_settings<T>(
        app: &AppHandle,
        bind: impl FnOnce([PathBuf; 4], &dyn Fn() -> Result<Settings, String>) -> Result<T, String>,
    ) -> Result<T, String> {
        let paths = ["portable", "machine", "pointer", "pending"].map(|p| fixture().join(p));
        bind(paths, &|| app_settings(app))
    }
    pub fn app_settings(_: &AppHandle) -> Result<Settings, String> {
        let projects = ["main", "included"]
            .map(|name| Project {
                path: fixture().join(name).display().to_string(),
                id: name.into(),
                local_path: true,
            })
            .into();
        Ok(Settings {
            projects,
            agents: Agents {
                permission_mode: "edit-project-ask".into(),
            },
        })
    }
}
mod prompt_stop {
    pub fn owns_live_turn(req: &super::PromptRequest) -> bool {
        req.turn_id == "t"
    }
}
mod protection {
    pub fn sensitive(_: &std::path::Path) -> bool {
        false
    }
}
mod agent_ignore {
    pub fn is_blocked(_: &std::path::Path, name: &str, _: bool) -> bool {
        name == "ignored.txt"
    }
}
mod all_projects {
    pub fn is_workspace_root(_: &str) -> bool {
        false
    }
}

fn fixture() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap();
        root().join("src-tauri/target").join(format!(
            "paseo-policy-{}-{}",
            std::process::id(),
            now.as_nanos()
        ))
    })
    .clone()
}

#[test]
fn policy_pin_excludes_writers_during_commit() {
    let path = root()
        .join("src-tauri/target")
        .join(format!("policy-pin-{}", std::process::id()));
    fs::write(&path, "sample").unwrap();
    let (_, pin) = files::policy_version(&path, true).unwrap().unwrap();
    assert_eq!(
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap_err()
            .raw_os_error(),
        Some(32)
    );
    drop(pin);
    fs::OpenOptions::new().write(true).open(path).unwrap();
}

#[test]
fn project_permissions_and_revocation() {
    let mut projects = app_settings::app_settings(&AppHandle).unwrap().projects;
    for p in &projects {
        fs::create_dir_all(&p.path).unwrap();
        fs::write(PathBuf::from(&p.path).join("file.txt"), "original").unwrap();
    }
    let mut req = PromptRequest {
        runtime: runtime::RuntimeId::Paseo,
        agent: "codex".into(),
        session: "s".into(),
        turn_id: "t".into(),
        policy_override: None,
        permission_mode: "edit-project-ask".into(),
        work_mode: None,
        project: projects.remove(0).path,
        additional_projects: projects,
    };
    assert!(host::Scope::bind(&AppHandle, &req).is_err());
    fs::write(fixture().join("portable"), "original").unwrap();
    let scope = host::Scope::bind(&AppHandle, &req).unwrap();
    assert!(
        scope
            .select(1, "file.txt", false)
            .unwrap()
            .propose("bad".into())
            .is_err()
    );
    assert!(scope.select(1, "new.txt", true).is_err());
    assert!(scope.select(0, "ignored.txt", true).is_err());
    let select = || scope.select(0, "file.txt", false).unwrap();
    assert!(
        select()
            .propose("bad".into())
            .unwrap()
            .decide(&req, false)
            .is_err()
    );
    assert_eq!(select().text(), Some("original"));
    select()
        .propose("edited".into())
        .unwrap()
        .decide(&req, true)
        .unwrap();
    let grant = select().propose("bad".into()).unwrap();
    host::invalidate();
    assert!(grant.decide(&req, true).is_err());
    assert_eq!(
        fs::read_to_string(PathBuf::from(&req.project).join("file.txt")).unwrap(),
        "edited"
    );
    // The child does not share the Rust process's generation counter.
    for file in ["portable", "machine", "pointer"] {
        let live = host::Scope::bind(&AppHandle, &req).unwrap();
        let selected = live.select(0, "file.txt", false).unwrap();
        let edit = live
            .select(0, "file.txt", false)
            .unwrap()
            .propose("late".into())
            .unwrap();
        let path = fixture().join(file);
        let status = std::process::Command::new("node")
            .args([
                "-e",
                "require('node:fs').writeFileSync(process.argv[1], 'changed policy')",
            ])
            .arg(&path)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(edit.decide(&req, true).is_err());
        assert!(selected.text().is_none());
        assert!(live.select(0, "file.txt", false).is_err());
        assert_eq!(
            fs::read_to_string(PathBuf::from(&req.project).join("file.txt")).unwrap(),
            "edited"
        );
        if file == "portable" {
            fs::write(&path, "original").unwrap();
            assert!(!live.active());
        }
    }
    req.work_mode = Some("plan".into());
    let readonly = host::Scope::bind(&AppHandle, &req).unwrap();
    assert!(readonly.select(0, "new.txt", true).is_err());
    req.turn_id = "cancelled".into();
    assert!(
        host::Scope::bind(&AppHandle, &req)
            .unwrap()
            .select(0, "file.txt", false)
            .is_err()
    );
    req.additional_projects[0].path = req.project.clone();
    assert!(host::Scope::bind(&AppHandle, &req).is_err());
    req.additional_projects[0].path = fixture().join("included").display().to_string();
    req.turn_id = "t".into();
    let last = host::Scope::bind(&AppHandle, &req).unwrap();
    fs::write(fixture().join("pending"), "in progress").unwrap();
    assert!(!last.active());
    assert!(host::Scope::bind(&AppHandle, &req).is_err());
}

#[test]
fn file_cannot_be_replaced_between_comparison_and_commit() {
    let dir = root()
        .join("src-tauri/target")
        .join(format!("paseo-change-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("file.txt");
    fs::write(&file, "old").unwrap();
    let target = Target::resolve(&dir, "file.txt").unwrap();
    let initial = target.snapshot().unwrap();
    let first = std::cell::Cell::new(true);
    let result = target.commit(Some(&initial), "changed", || {
        if !first.replace(false) {
            if fs::rename(&file, dir.join("moved.txt")).is_ok() {
                fs::write(&file, "unrelated").unwrap();
                return true;
            }
        }
        true
    });
    if dir.join("moved.txt").exists() {
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "unrelated");
    } else {
        result.unwrap();
        assert_eq!(fs::read_to_string(file).unwrap(), "changed");
    }
}

#[test]
fn directory_swap_during_commit_is_blocked() {
    let base = root()
        .join("src-tauri/target")
        .join(format!("paseo-race-{}", std::process::id()));
    let folder = base.join("sub");
    fs::create_dir_all(&folder).unwrap();
    let file = Target::resolve(&base, "sub/file.txt").unwrap();
    file.commit(None, "ok", || {
        fs::rename(&folder, base.join("moved")).is_err()
    })
    .unwrap();
    assert_eq!(fs::read_to_string(folder.join("file.txt")).unwrap(), "ok");
}

#[test]
fn directory_links_cannot_expose_siblings() {
    let base = root()
        .join("src-tauri/target")
        .join(format!("paseo-links-{}", std::process::id()));
    let sibling = base.join("sibling");
    let project = base.join("project");
    fs::create_dir_all(&sibling).unwrap();
    fs::create_dir_all(&project).unwrap();
    fs::write(sibling.join("data.txt"), "outside").unwrap();
    let junction = project.join("junction");
    let status = std::process::Command::new("node")
        .args([
            "-e",
            "require('node:fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
        ])
        .arg(&sibling)
        .arg(&junction)
        .status()
        .unwrap();
    assert!(status.success());
    assert!(Target::resolve(&project, "junction/data.txt").is_err());
}

#[test]
#[ignore = "requires Windows symbolic link creation privilege"]
fn symbolic_links_cannot_expose_files() {
    let base = root()
        .join("src-tauri/target")
        .join(format!("paseo-symbolic-{}", std::process::id()));
    fs::create_dir_all(&base).unwrap();
    fs::write(base.join("data.txt"), "outside").unwrap();
    std::os::windows::fs::symlink_file(base.join("data.txt"), base.join("link.txt")).unwrap();
    assert!(
        Target::resolve(&base, "link.txt")
            .unwrap()
            .snapshot()
            .is_err()
    );
}

#[test]
fn rejects_ambiguous_paths() {
    for path in [
        "../foo",
        "a//b",
        "a/./b",
        "a\\b",
        "a:stream",
        "nul.txt",
        "COM1",
        ".git/config",
        "a.",
    ] {
        assert!(Target::resolve(&root(), path).is_err(), "{path}");
    }
    let actual = Target::resolve(&root(), "scripts/paseo-native-tests.rs").unwrap();
    assert!(
        actual
            .snapshot()
            .unwrap()
            .text
            .contains("rejects_ambiguous_paths")
    );
}

#[test]
fn conditional_edits() {
    let dir = root()
        .join("src-tauri/target")
        .join(format!("paseo-check-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("sample.txt");
    let target = || Target::resolve(&dir, "sample.txt").unwrap();
    target().commit(None, "first", || true).unwrap();
    assert!(target().commit(None, "duplicate", || true).is_err());
    let initial = target().snapshot().unwrap();
    fs::write(&path, "second").unwrap();
    assert!(
        target()
            .commit(Some(&initial), "unexpected", || true)
            .is_err()
    );
    let current = target().snapshot().unwrap();
    let live = std::cell::Cell::new(true);
    assert!(
        target()
            .commit(Some(&current), "unexpected", || live.replace(false))
            .is_err()
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "second");
    target().commit(Some(&current), "ok", || true).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "ok");
    fs::rename(&path, dir.join("previous.txt")).unwrap();
    fs::write(&path, "second").unwrap();
    assert!(
        target()
            .commit(Some(&current), "unexpected", || true)
            .is_err()
    );
    fs::hard_link(&path, dir.join("alias.txt")).unwrap();
    assert!(target().snapshot().is_err());
}
