//! Makes Antigravity ask about everything. On its own it reads the temp folder and its own data folder
//! without asking, also in its `default` mode, and the user can have allowed more. `agy acp` takes no rules as arguments (it ignores `agy --settings`), but
//! it can read its settings from a folder of ce-ade's own. Conversations and the sign-in stay shared.
use super::*;
use std::time::SystemTime;

/// Inside Antigravity's own data folder. It silently ignores a folder anywhere else.
const FOLDER: &str = "ce-ade";
/// Antigravity checks these before what the user allowed in its own settings.
const ASK: [&str; 6] = ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"];

pub(super) struct Rules { folder: PathBuf, started: SystemTime }

impl Rules {
    /// Call right before Antigravity starts. The user can have changed their settings since the last time.
    pub fn new(home: &Path) -> Result<Self, String> {
        let failed = |error: String| format!("Could not prepare Antigravity's approvals: {error}");
        let data = home.join(".gemini").join("antigravity-cli");
        let folder = data.join(FOLDER);
        std::fs::create_dir_all(&folder).map_err(|error| failed(error.to_string()))?;
        // Antigravity also starts with its defaults when it cannot read this file.
        let user = std::fs::read_to_string(data.join("settings.json")).ok()
            .and_then(|text| serde_json::from_str(&crate::mcp_discover::strip_jsonc(text.trim_start_matches('\u{feff}'))).ok());
        let (file, ours) = (folder.join("settings.json"), settings(user).to_string());
        // Another chat can be reading it.
        if std::fs::read(&file).ok().as_deref() != Some(ours.as_bytes()) {
            crate::fs_edit::atomic_write(&file, ours.as_bytes()).map_err(failed)?;
        }
        Ok(Self { folder, started: SystemTime::now() })
    }

    pub fn args() -> [&'static str; 3] {
        ["acp", "--cli_dir_name", FOLDER]
    }

    /// Antigravity does not say when it leaves the folder out, and then it would not ask. It starts a
    /// log in the folder that it uses, so without a new one the chat must not start.
    pub fn wait(&self, longest: Duration) -> Result<(), String> {
        let end = Instant::now() + longest;
        while !self.used() {
            if Instant::now() >= end {
                return Err("Antigravity did not load ce-ade's approvals, so ce-ade did not start it. Update Antigravity, then try again.".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }

    fn used(&self) -> bool {
        // A chat that already runs keeps writing to its own log, so only the time of creation counts.
        std::fs::read_dir(self.folder.join("log")).into_iter().flatten().flatten().any(|file| {
            file.metadata().and_then(|about| about.created().or_else(|_| about.modified())).is_ok_and(|made| made >= self.started)
        })
    }
}

/// The user's settings, with every approval left to ce-ade. What they denied stays denied.
fn settings(user: Option<Value>) -> Value {
    let mut settings = user.filter(Value::is_object).unwrap_or_else(|| json!({}));
    let deny = settings["permissions"]["deny"].as_array().cloned().unwrap_or_default();
    settings["permissions"] = json!({"allow": [], "ask": ASK, "deny": deny});
    settings["agentMode"] = json!("");
    settings["toolPermission"] = json!("request-review");
    settings["allowNonWorkspaceAccess"] = json!(false);
    settings
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_users_settings_stay_and_cannot_skip_an_approval() {
        let user = json!({"model": "m", "agentMode": "auto", "toolPermission": "always-proceed", "allowNonWorkspaceAccess": true,
            "permissions": {"allow": ["read_file(*)", "command(git)"], "deny": ["read_file(/keys)"]}});
        let ours = settings(Some(user));
        assert_eq!(ours["model"], "m");
        assert_eq!(ours["permissions"], json!({"allow": [], "ask": ASK, "deny": ["read_file(/keys)"]}));
        assert_eq!((&ours["agentMode"], &ours["toolPermission"], &ours["allowNonWorkspaceAccess"]), (&json!(""), &json!("request-review"), &json!(false)));
        for odd in [None, Some(json!([])), Some(json!({"permissions": null})), Some(json!({"permissions": {"deny": "x"}}))] {
            assert_eq!(settings(odd)["permissions"], json!({"allow": [], "ask": ASK, "deny": []}));
        }
    }

    #[test]
    fn antigravity_never_starts_without_its_rules() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".gemini").join("antigravity-cli");
        std::fs::create_dir_all(&data).unwrap();
        let own = "\u{feff}{\n  // mine\n  \"model\": \"m\"\n}";
        std::fs::write(data.join("settings.json"), own).unwrap();
        let first = Rules::new(home.path()).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(data.join(FOLDER).join("settings.json")).unwrap()).unwrap();
        assert_eq!((&written["model"], &written["permissions"]["ask"][0]), (&json!("m"), &json!("read_file(*)")));
        assert_eq!(std::fs::read_to_string(data.join("settings.json")).unwrap(), own, "the user's own file is only read");
        assert!(first.wait(Duration::ZERO).is_err());
        let log = data.join(FOLDER).join("log");
        std::fs::create_dir_all(&log).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        std::fs::write(log.join("a.log"), "started").unwrap();
        first.wait(Duration::ZERO).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let second = Rules::new(home.path()).unwrap();
        assert!(second.wait(Duration::ZERO).is_err(), "an earlier start proves nothing");
    }
}
