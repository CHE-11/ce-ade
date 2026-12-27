//! Agent visibility rules. Managed files are hard denies. Standard .agentignore
//! files use Git precedence within the selected project, including exceptions.

use crate::ignore_files::{AGENT, STANDARD};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

#[cfg(test)]
pub const RULES: &str = AGENT.current;
const MAX_BYTES: u64 = 256 * 1024;
const MAX_LISTED: usize = 200;

fn sources() -> impl Iterator<Item = &'static str> {
    AGENT.paths().chain(STANDARD.paths())
}

pub(crate) fn is_rule_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    name.eq_ignore_ascii_case(STANDARD.current)
        || (name.eq_ignore_ascii_case("agent.ignore") || name.eq_ignore_ascii_case(".agent_ignore"))
            && AGENT.paths().any(|file| Path::new(path).ends_with(file))
}

type Stamp = (SystemTime, u64);
pub(crate) type RootStamp = Vec<Option<Stamp>>;

fn fingerprint(path: &Path) -> Option<Stamp> {
    let meta = path.symlink_metadata().ok()?;
    meta.is_file().then(|| (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len()))
}

pub(crate) fn root_stamp(root: &Path) -> RootStamp {
    sources().map(|name| fingerprint(&root.join(name))).collect()
}

struct Rules {
    path: PathBuf,
    hard: bool,
    lines: Vec<String>,
    set: Gitignore,
    stamp: Stamp,
}

// Reuse compiled patterns across individual tool calls. Cache misses for absent
// files only within a single batch, so adding an ignore file takes effect at once.
static CACHE: LazyLock<Mutex<HashMap<PathBuf, Arc<Rules>>>> = LazyLock::new(Default::default);

/// A save or replacement can preserve both length and modification time.
pub(crate) fn invalidate(root: &Path) {
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|path, _| !path.starts_with(root));
}

fn load(base: &Path, name: &str) -> Option<Arc<Rules>> {
    let path = base.join(name);
    let stamp = fingerprint(&path)?;
    let hard = AGENT.matches(name);
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(rules) = cache.get(&path) {
            if rules.stamp == stamp && rules.hard == hard {
                return Some(rules.clone());
            }
        }
    }
    let mut buf = Vec::new();
    File::open(&path).ok()?.take(MAX_BYTES).read_to_end(&mut buf).ok()?;
    let mut builder = GitignoreBuilder::new(base);
    builder.case_insensitive(cfg!(windows)).ok()?;
    let mut lines = Vec::new();
    let text = String::from_utf8_lossy(&buf);
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') || (hard && line.starts_with('!')) {
            continue;
        }
        if builder.add_line(None, line).is_ok() {
            lines.push(line.to_owned());
        }
    }
    let rules = Arc::new(Rules { path, hard, lines, set: builder.build().ok()?, stamp });
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= 128 {
        cache.clear();
    }
    cache.insert(rules.path.clone(), rules.clone());
    Some(rules)
}

fn directory_rules(base: &Path) -> Vec<Arc<Rules>> {
    sources()
        .filter_map(|name| load(base, name))
        .filter(|rules| !rules.lines.is_empty())
        .collect()
}

#[derive(Default)]
struct Batch {
    directories: HashMap<PathBuf, Vec<Arc<Rules>>>,
}

impl Batch {
    fn blocked_by(&mut self, root: &Path, relative: &Path, is_dir: bool) -> Option<Arc<Rules>> {
        let mut base = root.to_owned();
        let mut active = Vec::new();
        let mut components = relative.components().peekable();
        while let Some(part) = components.next() {
            // The configuration files already apply from the project root.
            // Do not parse them a second time relative to their own folder.
            if base == root || (!base.ends_with(".ce-ade") && !base.ends_with(".ce-ade/ignore")) {
                let local = self.directories.entry(base.clone()).or_insert_with(|| directory_rules(&base));
                active.extend(local.iter().cloned());
            }
            base.push(part);
            let folder = is_dir || components.peek().is_some();
            // Resolve each parent first. Git cannot re-include a child of an
            // excluded directory. A local exception only wins over standard rules.
            let mut exception = false;
            for rules in active.iter().rev() {
                if exception && !rules.hard {
                    continue;
                }
                let result = rules.set.matched(&base, folder);
                if result.is_ignore() {
                    return Some(rules.clone());
                }
                exception |= result.is_whitelist();
            }
        }
        None
    }
}

fn candidate(relative: &str) -> Option<PathBuf> {
    let text = relative.replace('\\', "/");
    let path = PathBuf::from(text.trim_matches('/'));
    path.components().all(|part| matches!(part, Component::Normal(_))).then_some(path)
}

pub fn is_blocked(root: &Path, relative: &str, is_dir: bool) -> bool {
    let Some(path) = candidate(relative) else { return true };
    Batch::default().blocked_by(root, &path, is_dir).is_some()
}

/// Snapshot ancestor rules once per directory for a walk or Explorer batch.
pub fn matcher(root: &Path) -> impl Fn(&str, bool) -> bool + Send + Sync + 'static {
    let root = root.to_owned();
    let batch = Mutex::new(Batch::default());
    move |relative, is_dir| {
        let Some(path) = candidate(relative) else { return true };
        batch.lock().unwrap_or_else(|e| e.into_inner()).blocked_by(&root, &path, is_dir).is_some()
    }
}

/// Why this path cannot be given to the agent, if it is blocked.
pub fn block_reason(root: &Path, relative: &str) -> Option<String> {
    let folder = relative.ends_with(['/', '\\']);
    let shown = relative.trim_matches(['/', '\\']).replace('\\', "/");
    let Some(path) = candidate(&shown) else {
        return Some(format!("{shown} is outside the project."));
    };
    let is_dir = folder || root.join(&path).is_dir();
    let rules = Batch::default().blocked_by(root, &path, is_dir)?;
    let source = rules.path.strip_prefix(root).unwrap_or(&rules.path).to_string_lossy().replace('\\', "/");
    Some(format!("{shown} is blocked by {source}."))
}

const WRAP_LEAD: &str = "Do not read, search, list, edit, or reveal blocked paths. Apply .agentignore files from this project root down to each directory using Git precedence. Managed rules always block, even with ! exceptions.\n";
const LEGACY_WRAP_LEADS: &[&str] = &[
    "Paths matched by .ce-ade/ignore/agent.ignore are blocked. Do not read, search, list, edit, or run commands that reveal them. agent.ignore is a hard-deny list; ! exceptions do not apply there.\n",
    "Paths matched by .ce-ade/.agentignore or .ce-ade/.agent_ignore are blocked. Do not read, search, list, edit, or run commands that reveal them. .agent_ignore is a hard-deny list; ! exceptions do not apply there.\n",
    "Paths matched by .ce-ade/.agentignore are blocked. Do not read, search, list, edit, or run commands that reveal them.\n",
];

/// Drops the prefix `wrap_prompt` added. Listed rules end at the first blank line.
pub(crate) fn unwrap_prompt(text: &str) -> &str {
    let Some(rest) = text
        .strip_prefix(WRAP_LEAD)
        .or_else(|| LEGACY_WRAP_LEADS.iter().find_map(|lead| text.strip_prefix(lead)))
    else {
        return text;
    };
    match rest.find("\n\n") {
        Some(index) => &rest[index + 2..],
        None => text,
    }
}

/// Keep the multi-project prompt and individual chat prompts in sync. No
/// recursive scan is needed, nested rules are loaded when paths are checked.
pub(crate) fn guidance(root: &Path) -> Option<String> {
    let files = directory_rules(root);
    if files.is_empty() {
        return None;
    }
    let mut listed = WRAP_LEAD.to_owned();
    let mut remaining = MAX_LISTED;
    for rules in files {
        let name = rules.path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
        let kind = if rules.hard { "managed" } else { "Git syntax" };
        listed.push_str(&format!("{name} ({kind}):\n"));
        for line in &rules.lines {
            if remaining == 0 {
                listed.push_str("…\n");
                return Some(listed);
            }
            listed.push_str(line);
            listed.push('\n');
            remaining -= 1;
        }
    }
    Some(listed)
}

pub fn wrap_prompt(root: &Path, prompt: &str) -> String {
    match guidance(root) {
        Some(rules) => format!("{rules}\n{prompt}"),
        None => prompt.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::{block_reason, is_blocked, unwrap_prompt, wrap_prompt};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_project(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-agentignore-{name}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join(".ce-ade").join("ignore")).unwrap();
        dir
    }

    #[test]
    fn a_missing_file_blocks_nothing() {
        let root = temp_project("missing");
        assert!(!is_blocked(&root, "secrets/key.pem", false));
        assert_eq!(wrap_prompt(&root, "hello"), "hello");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rules_block_files_folders_and_anchored_paths_and_ignore_negation() {
        let root = temp_project("rules");
        fs::create_dir(root.join("secrets")).unwrap();
        fs::write(
            root.join(super::RULES),
            "\u{feff}# secrets\n/secrets/\n*.pem\n!public.pem\n\n[bad\n",
        )
        .unwrap();
        assert!(is_blocked(&root, "secrets/key.txt", false));
        assert!(is_blocked(&root, "secrets", true));
        assert!(is_blocked(&root, "keys/id.pem", false));
        assert!(is_blocked(&root, "public.pem", false));
        assert!(!is_blocked(&root, "src/secrets/key.txt", false));
        assert!(!is_blocked(&root, "src/main.ts", false));
        assert!(block_reason(&root, "secrets").is_some());
        assert_eq!(
            block_reason(&root, "keys/id.pem").as_deref(),
            Some("keys/id.pem is blocked by .ce-ade/ignore/.agentignore.")
        );
        let wrapped = wrap_prompt(&root, "look here");
        assert!(wrapped.contains("/secrets/"), "{wrapped}");
        assert!(wrapped.contains("*.pem"), "{wrapped}");
        assert!(!wrapped.contains("!public.pem"), "{wrapped}");
        assert!(wrapped.ends_with("look here"), "{wrapped}");
        assert!(!wrapped.contains("# secrets"), "{wrapped}");
        assert_eq!(unwrap_prompt(&wrapped), "look here");
        assert_eq!(unwrap_prompt("hello"), "hello");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn nested_rules_use_git_precedence_and_cannot_override_hard_denies() {
        let root = temp_project("nested");
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::write(root.join(super::RULES), "src/key.pem\n!src/key.pem\n").unwrap();
        fs::write(root.join(".agentignore"), "\u{feff}  # comment\n  *.log  \n!public.log\nprivate/\n!private/ok\n").unwrap();
        fs::write(root.join("src/.agentignore"), "!keep.log\n/private?.txt\n**/temp/*.bin\n!key.pem\n").unwrap();
        fs::write(root.join("src/deep/.agentignore"), "keep.log\n").unwrap();
        let blocked = super::matcher(&root);
        for path in ["src/key.pem", "src/error.log", "keep.log", "private/ok", "src/private1.txt",
            "src/deep/temp/a.bin", "src/deep/keep.log", r"src\deep\keep.log"] {
            assert!(blocked(path, false), "{path}");
        }
        for path in ["public.log", "src/keep.log", "src/deep/private1.txt", "private1.txt", "temp/a.bin"] {
            assert!(!blocked(path, false), "{path}");
        }
        assert_eq!(block_reason(&root, "src/private1.txt").as_deref(),
            Some("src/private1.txt is blocked by src/.agentignore."));
        assert!(!is_blocked(&root.join("src"), "error.log", false));
        let wrapped = wrap_prompt(&root, "hello");
        assert!(wrapped.contains(".agentignore (Git syntax):\n*.log\n!public.log"));
        assert!(!wrapped.contains("!src/key.pem"));
        assert_eq!(unwrap_prompt(&wrapped), "hello");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn changes_apply_between_batches_and_old_rules_remain_hard_denies() {
        let root = temp_project("changes");
        fs::create_dir(root.join("src")).unwrap();
        let nested = root.join("src/.agentignore");
        fs::write(root.join(".ce-ade/ignore/agent.ignore"), "private/\n!private/open\n").unwrap();
        assert!(is_blocked(&root, "private/open", false));
        assert!(!is_blocked(&root, "src/info", false));
        fs::write(&nested, "info\n").unwrap();
        assert!(is_blocked(&root, "src/info", false));
        fs::write(&nested, "other\n").unwrap();
        assert!(!is_blocked(&root, "src/info", false));
        assert!(is_blocked(&root, "src/other", false));
        fs::remove_file(nested).unwrap();
        assert!(!is_blocked(&root, "src/other", false));
        for lead in super::LEGACY_WRAP_LEADS {
            assert_eq!(unwrap_prompt(&format!("{lead}private/\n\nhello")), "hello");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_files_retain_their_original_exception_behavior() {
        let root = temp_project("legacy");
        fs::write(root.join(".ce-ade/.agentignore"), "*.txt\n!public.txt\n!id.pem\n").unwrap();
        fs::write(root.join(".ce-ade/.agent_ignore"), "*.pem\n!id.pem\n").unwrap();
        assert!(is_blocked(&root, "secrets/key.txt", false));
        assert!(!is_blocked(&root, "public.txt", false));
        assert!(is_blocked(&root, "keys/id.pem", false));
        fs::write(root.join(".agentignore"), "!new.txt\n").unwrap();
        assert!(!is_blocked(&root, "new.txt", false));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parent_paths_return_a_block_reason() {
        let root = temp_project("parent-path");
        assert_eq!(
            block_reason(&root, "../secret.txt").as_deref(),
            Some("../secret.txt is outside the project.")
        );
        let _ = fs::remove_dir_all(&root);
    }
}
