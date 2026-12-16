// Run serialization tests without loading the desktop runtime.
#[path = "../src/editor_settings.rs"]
mod editor_settings;

use editor_settings::EditorSettings;
use std::{fs, process::Command};

#[test]
fn preferences_survive_process_restart() {
    const FIXTURE: &str = "CE_ADE_EDITOR_TEST_FIXTURE";
    let expected = EditorSettings {
        completion_projects: vec!["c:/projects/one".into()],
        completion_always_ignore: ".env*\n**/private/**".into(),
        completion_model: "sample/model".into(),
        completion_delay: 475,
        completion_tokens: 128,
        completion_multiline: false,
        font_size: 17,
        ..Default::default()
    };
    if let Some(path) = std::env::var_os(FIXTURE) {
        let loaded: EditorSettings = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(loaded, expected);
        return;
    }
    let executable = std::env::current_exe().unwrap();
    let path = executable.with_extension(format!("{}.json", std::process::id()));
    fs::write(&path, serde_json::to_vec(&expected).unwrap()).unwrap();
    let status = Command::new(executable)
        .args(["--exact", "preferences_survive_process_restart"])
        .env(FIXTURE, &path)
        .status();
    fs::remove_file(path).unwrap();
    assert!(status.unwrap().success());
}
