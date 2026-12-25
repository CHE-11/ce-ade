//! Makes Grok ask about everything. On its own it reads any file, and runs commands it calls
//! read-only, without asking. A plugin that only this Grok process loads adds a hook that answers
//! `ask`, so every call reaches ce-ade's rules. Grok refuses a call whose hook fails.
use super::*;
use crate::agents::protection;

pub(crate) const HOOK_FLAG: &str = "--ce-ade-grok-hook";
/// These touch no file and run nothing.
const HARMLESS: &str = "^(?!(todo_write|web_search|get_command_or_subagent_output|kill_command_or_subagent)$)";
const REASON: &str = "ce-ade";

/// Grok loads a chat's plugin from the same folder again when it reopens the chat, so there is one that stays.
pub(super) struct Plugin(PathBuf);

impl Plugin {
    pub fn new(folder: &Path) -> Result<Self, String> {
        let failed = |error: std::io::Error| format!("Could not prepare Grok's approvals: {error}");
        let program = crate::files::display_path(&std::env::current_exe().map_err(failed)?);
        let plugin = Self(folder.to_owned());
        for part in ["hooks", "started"] {
            std::fs::create_dir_all(folder.join(part)).map_err(failed)?;
        }
        // Another chat can be reading these files. The program changes with each version of ce-ade.
        for (name, content) in [("plugin.json", json!({"name": "ce-ade-approvals", "version": "1.0.0"})), ("hooks/hooks.json", hooks(&program, &folder.join("started")))] {
            crate::fs_edit::atomic_write(&folder.join(name), content.to_string().as_bytes()).map_err(|error| format!("Could not prepare Grok's approvals: {error}"))?;
        }
        Ok(plugin)
    }

    pub fn folder(&self) -> String {
        self.0.display().to_string()
    }

    fn mark(&self, session: &str) -> PathBuf {
        self.0.join("started").join(session)
    }

    /// Call before a saved chat is reopened. Its old mark proves nothing.
    pub fn forget(&self, session: &str) {
        let _ = std::fs::remove_file(self.mark(session));
    }

    /// Grok only warns when it leaves a plugin out. Without the hook it would not ask, so the chat must not start.
    pub fn wait(&self, session: &str, longest: Duration) -> Result<(), String> {
        let end = Instant::now() + longest;
        while !valid(session) || !self.mark(session).exists() {
            if Instant::now() >= end {
                return Err("Grok did not load ce-ade's approvals, so ce-ade did not start it.".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        self.forget(session);
        Ok(())
    }
}

fn valid(session: &str) -> bool {
    !session.is_empty() && session.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn hooks(program: &Path, started: &Path) -> Value {
    // With `args`, Grok starts the program without a shell.
    json!({"hooks": {
        "SessionStart": [{"hooks": [{"type": "command", "command": program, "args": [HOOK_FLAG, started], "timeout": 20}]}],
        "PreToolUse": [{"matcher": HARMLESS, "hooks": [{"type": "command", "command": program, "args": [HOOK_FLAG], "timeout": 20, "failClosed": true}]}],
    }})
}

/// What ce-ade's executable does when Grok runs it as the hook. `started` is only given at the start.
pub(crate) fn hook(started: Option<&Path>) {
    if let Some(started) = started {
        return mark(started, &std::env::var("GROK_SESSION_ID").unwrap_or_default());
    }
    use std::io::Write;
    let answer = json!({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask", "permissionDecisionReason": REASON}});
    let _ = writeln!(std::io::stdout(), "{answer}");
}

fn mark(started: &Path, session: &str) {
    if valid(session) {
        let _ = std::fs::write(started.join(session), "");
    }
}

/// Grok adds the hook to the title of what it asks about.
pub(super) fn plain_title(title: &str) -> &str {
    title.split_once(" \u{2014} hook 'plugin/ce-ade-approvals/").map_or(title, |(title, _)| title)
}

/// Grok checks these itself, also inside a folder search that ce-ade allowed.
pub(super) fn deny_secrets() -> impl Iterator<Item = String> {
    protection::SECRET_GLOBS.iter().flat_map(|glob| ["--deny".to_owned(), format!("Read({glob})")])
}

#[test]
fn grok_never_starts_without_its_hook() {
    let dir = tempfile::tempdir().unwrap();
    let plugin = Plugin::new(dir.path()).unwrap();
    assert!(plugin.wait("s-1", Duration::ZERO).is_err());
    let hooks: Value = serde_json::from_slice(&std::fs::read(dir.path().join("hooks/hooks.json")).unwrap()).unwrap();
    assert_eq!(hooks["hooks"]["PreToolUse"][0]["hooks"][0]["failClosed"], true);
    let started = Path::new(hooks["hooks"]["SessionStart"][0]["hooks"][0]["args"][1].as_str().unwrap());
    mark(started, "s-2");
    mark(started, "../s-1");
    assert!(plugin.wait("s-1", Duration::ZERO).is_err(), "another chat's mark proves nothing");
    mark(started, "s-1");
    plugin.wait("s-1", Duration::ZERO).unwrap();
    // Reopening needs a new mark, from the same folder.
    let again = Plugin::new(dir.path()).unwrap();
    assert!(again.wait("s-1", Duration::ZERO).is_err());
    assert_eq!(plain_title("Read `a` \u{2014} hook 'plugin/ce-ade-approvals/hooks:pre_tool_use[0].hooks[0]' asks: ce-ade"), "Read `a`");
}
