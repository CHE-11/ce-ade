use super::*;
use std::path::PathBuf;

const CACHE: &str = "debug/incremental/ce_ade_lib-00bp6ezve7kv7";
const ARCHIVE: &str = "debug/deps/.tmp0P7QEI.temp-archive";

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let id = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("ce-ade-maintenance-{}-{id}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let fixture = Self(dir);
        fixture.file("debug/.cargo-build-lock");
        fixture
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join("target").join(name)
    }

    fn file(&self, name: &str) -> PathBuf {
        let path = self.path(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"keep").unwrap();
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn quick_cleans_only_known_outputs_and_can_repeat() {
    let f = Fixture::new();
    f.file(&format!("{CACHE}/session/query-cache.bin"));
    f.file(&format!("{ARCHIVE}/tmp.a"));
    f.file("provider-gate/debug/.cargo-lock");
    f.file(&format!("provider-gate/{CACHE}/object.o"));
    let keep = [
        "debug/deps/libserde.rlib",
        "debug/deps/other.temp-archive/tmp.a",
        "debug/incremental/notes/content",
        "debug/ce-ade.exe",
        "release/bundle/nsis/installer.exe",
        "provider-gate/passed.json",
        "unmanaged/debug/incremental/ce_ade_lib-00bp6ezve7kv7/data",
    ]
    .map(|name| f.file(name));
    assert_eq!(
        maintain(&f.0, false, SystemTime::now()).unwrap(),
        Outcome::Cleaned(2, 1)
    );
    assert!(!f.path(CACHE).exists() && !f.path(ARCHIVE).exists());
    assert!(keep.iter().all(|p| fs::read(p).unwrap() == b"keep"));
    assert!(!f.path(STAMP).exists());
    assert_eq!(
        maintain(&f.0, false, SystemTime::now()).unwrap(),
        Outcome::Cleaned(0, 0)
    );
}

#[test]
fn auto_checks_nested_files_and_remembers_daily_limit() {
    let f = Fixture::new();
    let recent = f.file(&format!("{CACHE}/session/data"));
    f.file(&format!("{ARCHIVE}/tmp.a"));
    let now = SystemTime::now() + DAY * 8;
    File::options()
        .write(true)
        .open(recent)
        .unwrap()
        .set_modified(now - DAY * 6)
        .unwrap();
    assert_eq!(maintain(&f.0, true, now).unwrap(), Outcome::Cleaned(0, 1));
    assert!(f.path(CACHE).is_dir());
    assert!(!f.path(ARCHIVE).exists());
    assert_eq!(
        maintain(&f.0, true, now + DAY / 2).unwrap(),
        Outcome::NotDue
    );
    assert_eq!(
        maintain(&f.0, true, now + DAY).unwrap(),
        Outcome::Cleaned(1, 0)
    );
}

#[test]
fn busy_profile_prevents_partial_clean_and_does_not_mark_success() {
    let f = Fixture::new();
    f.file(&format!("{CACHE}/data"));
    let now = SystemTime::now() + DAY * 8;
    for lock in [".cargo-lock", ".cargo-artifact-lock", ".cargo-build-lock"] {
        let path = f.file(&format!("release/{lock}"));
        let file = File::options().read(true).write(true).open(path).unwrap();
        file.lock().unwrap();
        for auto in [true, false] {
            assert_eq!(maintain(&f.0, auto, now).unwrap(), Outcome::Busy);
        }
        assert!(f.path(CACHE).exists() && !f.path(STAMP).exists());
    }
    assert_eq!(maintain(&f.0, true, now).unwrap(), Outcome::Cleaned(1, 0));
}

#[test]
fn missing_or_unlocked_profiles_are_untouched() {
    let f = Fixture::new();
    let path = f.file(&format!("agent-cli-test/{CACHE}/data"));
    assert_eq!(
        maintain(&f.0, false, SystemTime::now()).unwrap(),
        Outcome::Cleaned(0, 0)
    );
    assert!(path.exists());
    assert!(!f.path("release").exists());
}

#[test]
fn linked_cache_cannot_escape_target() {
    let f = Fixture::new();
    let outside = f.file("outside/keep");
    let link = f.path(CACHE);
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.parent().unwrap(), &link).unwrap();
    #[cfg(windows)]
    {
        let status = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "New-Item -ItemType Junction -Path $env:LINK_DIR -Target $env:OUTSIDE_DIR -ErrorAction Stop | Out-Null"])
            .env("LINK_DIR", &link).env("OUTSIDE_DIR", outside.parent().unwrap())
            .status().unwrap();
        assert!(status.success());
    }
    assert_eq!(
        maintain(&f.0, false, SystemTime::now()).unwrap(),
        Outcome::Cleaned(0, 0)
    );
    assert!(link.exists() && outside.exists());
}
