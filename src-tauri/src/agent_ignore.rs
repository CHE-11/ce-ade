//! Project-level gitignore-style rules for paths the agent cannot see.
//!
//! A missing file blocks nothing. Comments and blank lines are skipped.
//! A line the gitignore parser rejects is skipped so one bad line does not
//! drop the rest of the file.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use ignore::Match;
use ignore::gitignore::{Gitignore, GitignoreBuilder};

const MAX_BYTES: usize = 256 * 1024;
const MAX_LISTED: usize = 200;

struct Cached {
    key: String,
    fingerprints: [Option<(SystemTime, u64)>; 2],
    lines: Vec<String>,
    sets: [Gitignore; 2],
}

static CACHE: Mutex<Option<Cached>> = Mutex::new(None);

fn cache_lock() -> std::sync::MutexGuard<'static, Option<Cached>> {
    CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn project_key(root: &Path) -> String {
    let text = root.to_string_lossy().replace('\\', "/");
    let trimmed = text.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn ignore_paths(root: &Path) -> [PathBuf; 2] {
    [".agentignore", ".agent_ignore"].map(|name| root.join(".ce-ade").join(name))
}

fn fingerprint(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some((
        meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        meta.len(),
    ))
}

fn read_rules(path: &Path, hard_deny: bool) -> (Vec<String>, Gitignore) {
    let root = path
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let mut builder = GitignoreBuilder::new(&root);
    let mut lines = Vec::new();
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => {
            return (lines, builder.build().unwrap_or_else(|_| empty_set(&root)));
        }
    };
    let mut buf = vec![0_u8; MAX_BYTES];
    let read = file.read(&mut buf).unwrap_or(0);
    buf.truncate(read);
    let text = String::from_utf8_lossy(&buf);
    for line in text.lines() {
        if hard_deny && line.trim_start().starts_with('!') {
            continue;
        }
        if builder.add_line(Some(path.to_path_buf()), line).is_err() {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        lines.push(trimmed.to_string());
    }
    let set = builder.build().unwrap_or_else(|_| empty_set(&root));
    (lines, set)
}

fn empty_set(root: &Path) -> Gitignore {
    GitignoreBuilder::new(root)
        .build()
        .unwrap_or_else(|_| GitignoreBuilder::new(".").build().expect("empty gitignore"))
}

fn load(root: &Path) -> (Vec<String>, [Gitignore; 2]) {
    let paths = ignore_paths(root);
    let key = project_key(root);
    let fingerprints = paths.each_ref().map(|path| fingerprint(path));
    {
        let cache = cache_lock();
        if let Some(cached) = cache.as_ref() {
            if cached.key == key && cached.fingerprints == fingerprints {
                return (cached.lines.clone(), cached.sets.clone());
            }
        }
    }
    let loaded = std::array::from_fn(|index| {
        let path = &paths[index];
        if fingerprints[index].is_some() {
            read_rules(path, index == 1)
        } else {
            (Vec::new(), empty_set(root))
        }
    });
    let [(mut lines, legacy_set), (hard_lines, hard_set)] = loaded;
    lines.extend(hard_lines);
    let sets = [legacy_set, hard_set];
    let mut cache = cache_lock();
    *cache = Some(Cached {
        key,
        fingerprints,
        lines: lines.clone(),
        sets: sets.clone(),
    });
    (lines, sets)
}

fn candidate(root: &Path, relative: &str) -> Option<PathBuf> {
    let text = relative.replace('\\', "/");
    let text = text.trim().trim_matches('/');
    if text.is_empty()
        || text
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    Some(root.join(text))
}

/// True when `relative` matches a rule in either project agent ignore file.
pub fn is_blocked(root: &Path, relative: &str, is_dir: bool) -> bool {
    matcher(root)(relative, is_dir)
}

/// Snapshot both rule sets once for an Explorer batch.
pub fn matcher(root: &Path) -> impl Fn(&str, bool) -> bool + '_ {
    let (_, sets) = load(root);
    move |relative, is_dir| {
        let Some(path) = candidate(root, relative) else {
            return relative.split(['/', '\\']).any(|part| part == "..");
        };
        sets.iter().any(|set| set.matched_path_or_any_parents(&path, is_dir).is_ignore())
    }
}

/// Why this path cannot be given to the agent, if it is blocked.
pub fn block_reason(root: &Path, relative: &str) -> Option<String> {
    let folder = relative.trim().replace('\\', "/").ends_with('/');
    let relative = relative.trim().trim_matches(['/', '\\']);
    let shown = relative.replace('\\', "/");
    let Some(path) = candidate(root, relative) else {
        return is_blocked(root, relative, folder).then(|| format!("{shown} is outside the project."));
    };
    let is_dir = folder || path.is_dir();
    if !is_blocked(root, relative, is_dir) {
        return None;
    }
    let (_, sets) = load(root);
    let source = if matches!(sets[1].matched_path_or_any_parents(&path, is_dir), Match::Ignore(_)) {
        ".ce-ade/.agent_ignore"
    } else {
        ".ce-ade/.agentignore"
    };
    Some(format!("{shown} is blocked by {source}."))
}

const WRAP_LEAD: &str = "Paths matched by .ce-ade/.agentignore or .ce-ade/.agent_ignore are blocked. Do not read, search, list, edit, or run commands that reveal them. .agent_ignore is a hard-deny list; ! exceptions do not apply there.\n";
const LEGACY_WRAP_LEAD: &str = "Paths matched by .ce-ade/.agentignore are blocked. Do not read, search, list, edit, or run commands that reveal them.\n";

/// Drops the prefix `wrap_prompt` added. Listed rules end at the first blank line.
pub(crate) fn unwrap_prompt(text: &str) -> &str {
    let Some(rest) = text.strip_prefix(WRAP_LEAD).or_else(|| text.strip_prefix(LEGACY_WRAP_LEAD)) else {
        return text;
    };
    match rest.find("\n\n") {
        Some(index) => &rest[index + 2..],
        None => text,
    }
}

/// Puts the ignore rules ahead of the prompt. An empty file leaves the prompt unchanged.
pub fn wrap_prompt(root: &Path, prompt: &str) -> String {
    let (lines, _) = load(root);
    if lines.is_empty() {
        return prompt.to_string();
    }
    let mut listed = String::new();
    for line in lines.iter().take(MAX_LISTED) {
        listed.push_str(line);
        listed.push('\n');
    }
    if lines.len() > MAX_LISTED {
        listed.push_str("…\n");
    }
    format!("{WRAP_LEAD}{listed}\n{prompt}")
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
        fs::create_dir_all(dir.join(".ce-ade")).unwrap();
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
    fn rules_block_files_and_folders_and_honor_negation() {
        let root = temp_project("rules");
        fs::write(
            root.join(".ce-ade").join(".agentignore"),
            "# secrets\nsecrets/\n*.pem\n!public.pem\n\n[bad\n",
        )
        .unwrap();
        assert!(is_blocked(&root, "secrets/key.txt", false));
        assert!(is_blocked(&root, "secrets", true));
        assert!(is_blocked(&root, "keys/id.pem", false));
        assert!(!is_blocked(&root, "public.pem", false));
        assert!(!is_blocked(&root, "src/main.ts", false));
        assert_eq!(
            block_reason(&root, "keys/id.pem").as_deref(),
            Some("keys/id.pem is blocked by .ce-ade/.agentignore.")
        );
        let wrapped = wrap_prompt(&root, "look here");
        assert!(wrapped.contains("secrets/"), "{wrapped}");
        assert!(wrapped.contains("*.pem"), "{wrapped}");
        assert!(wrapped.ends_with("look here"), "{wrapped}");
        assert!(!wrapped.contains("# secrets"), "{wrapped}");
        assert_eq!(unwrap_prompt(&wrapped), "look here");
        assert_eq!(unwrap_prompt("hello"), "hello");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn hard_deny_rules_cannot_be_overridden_by_negation() {
        let root = temp_project("hard-deny");
        fs::create_dir(root.join("secrets")).unwrap();
        fs::write(root.join(".ce-ade").join(".agentignore"), "!secret.pem\n").unwrap();
        fs::write(root.join(".ce-ade").join(".agent_ignore"), "*.pem\n!secret.pem\nsecrets/\n").unwrap();
        assert!(is_blocked(&root, "secret.pem", false));
        assert!(block_reason(&root, "secrets").is_some());
        assert_eq!(
            block_reason(&root, "secret.pem").as_deref(),
            Some("secret.pem is blocked by .ce-ade/.agent_ignore.")
        );
        assert!(wrap_prompt(&root, "hello").contains("*.pem"));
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
