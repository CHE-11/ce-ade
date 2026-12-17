//! Standing instructions from `<project>/.ce-ade/rules/*.mdc`.
//!
//! A missing file adds nothing. Empty files are skipped. The text is placed
//! ahead of the user's message so the agent follows it on every turn.

use std::fs;
use std::path::Path;

const MAX_CHARS: usize = 48_000;

/// Puts project rules ahead of `prompt`. No rules leaves `prompt` unchanged.
pub fn prepend(root: &Path, prompt: &str) -> String {
    let rules = read(root);
    if rules.is_empty() {
        return prompt.to_string();
    }
    format!("Follow these project rules from .ce-ade on every turn.\n\n{rules}\n{prompt}")
}

fn read(root: &Path) -> String {
    let mut files = Vec::new();
    let agents_md = root.join("AGENTS.md");
    if agents_md.is_file() {
        files.push(agents_md);
    }
    let ce_ade_dir = root.join(".ce-ade").join("rules");
    if ce_ade_dir.is_dir() {
        let mut extra = Vec::new();
        if let Ok(entries) = fs::read_dir(&ce_ade_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_ce_ade_rule(&path) {
                    extra.push(path);
                }
            }
        }
        extra.sort_by(|left, right| {
            let left_name = left
                .file_name()
                .map(|name| name.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let right_name = right
                .file_name()
                .map(|name| name.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            (left_name != "rules.mdc", left_name).cmp(&(right_name != "rules.mdc", right_name))
        });
        files.extend(extra);
    }
    let cursor_dir = root.join(".cursor").join("rules");
    if cursor_dir.is_dir() {
        let mut extra = Vec::new();
        if let Ok(entries) = fs::read_dir(&cursor_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_cursor_rule(&path) {
                    extra.push(path);
                }
            }
        }
        extra.sort_by(|left, right| {
            left.file_name()
                .map(|name| name.to_string_lossy().to_lowercase())
                .unwrap_or_default()
                .cmp(
                    &right
                        .file_name()
                        .map(|name| name.to_string_lossy().to_lowercase())
                        .unwrap_or_default(),
                )
        });
        files.extend(extra);
    }
    let mut body = String::new();
    let mut omitted = false;
    for path in files {
        if body.chars().count() >= MAX_CHARS {
            omitted = true;
            break;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let label = label_of(root, &path);
        let block = format!("--- {label} ---\n{text}\n\n");
        let room = MAX_CHARS.saturating_sub(body.chars().count());
        if block.chars().count() > room {
            body.extend(block.chars().take(room));
            omitted = true;
            break;
        }
        body.push_str(&block);
    }
    if omitted {
        body.push_str("[Further rules were omitted because .ce-ade rules are too long.]\n\n");
    }
    body
}

fn is_ce_ade_rule(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mdc"))
}

fn is_cursor_rule(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("mdc"))
}

fn label_of(root: &Path, path: &Path) -> String {
    if let Ok(rel) = path.strip_prefix(root.join(".ce-ade")) {
        return rel.to_string_lossy().replace('\\', "/");
    }
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

const LEAD: &str = "Follow these project rules from .ce-ade on every turn.\n\n";
const OMITTED: &str = "[Further rules were omitted because .ce-ade rules are too long.]\n\n";

/// Rules text `prepend` would put in front of a prompt. Empty when this project has no rules.
pub(crate) fn read_rules(root: &Path) -> String {
    read(root)
}

/// Drops the prefix `prepend` added. `rules` is the project's current rules text; an exact
/// match wins, and the saved shape is used when the files have changed since the turn.
pub(crate) fn unwrap_prompt(text: &str, rules: &str) -> String {
    if !rules.is_empty() {
        let prefix = format!("{LEAD}{rules}\n");
        if let Some(rest) = text.strip_prefix(&prefix) {
            return rest.to_string();
        }
    }
    unwrap_rules(text).unwrap_or(text).to_string()
}

fn unwrap_rules(text: &str) -> Option<&str> {
    let mut rest = text.strip_prefix(LEAD)?;
    let mut saw_block = false;
    loop {
        if let Some(stripped) = rest.strip_prefix(OMITTED) {
            return Some(stripped.strip_prefix('\n').unwrap_or(stripped));
        }
        let (line, after) = split_line(rest)?;
        if !is_rules_header(line) {
            return saw_block.then_some(rest);
        }
        saw_block = true;
        if let Some(next) = next_rules_block(after) {
            rest = &after[next..];
            continue;
        }
        let split = after.find("\n\n\n")?;
        return Some(&after[split + 3..]);
    }
}

fn split_line(text: &str) -> Option<(&str, &str)> {
    let end = text.find('\n')?;
    Some((&text[..end], &text[end + 1..]))
}

fn is_rules_header(line: &str) -> bool {
    let line = line.trim_end_matches('\r');
    let Some(inner) = line
        .strip_prefix("--- ")
        .and_then(|value| value.strip_suffix(" ---"))
    else {
        return false;
    };
    // Keep `rules.md` and `rules/*.md` strictly to unwrap historical saved transcripts.
    if inner == "rules.md" || inner == "AGENTS.md" {
        return true;
    }
    if let Some(name) = inner.strip_prefix("rules/") {
        return !name.is_empty()
            && !name.contains('/')
            && (name.to_ascii_lowercase().ends_with(".md")
                || name.to_ascii_lowercase().ends_with(".mdc"));
    }
    if let Some(name) = inner.strip_prefix(".cursor/rules/") {
        return !name.is_empty()
            && !name.contains('/')
            && (name.to_ascii_lowercase().ends_with(".md")
                || name.to_ascii_lowercase().ends_with(".mdc"));
    }
    false
}

/// Byte index of the next rules block inside a block body, if one follows.
fn next_rules_block(body: &str) -> Option<usize> {
    let mut search = 0;
    while let Some(found) = body[search..].find("\n\n--- ") {
        let at = search + found + 2;
        let line_end = body[at..].find('\n').unwrap_or(body.len() - at);
        let line = &body[at..at + line_end];
        if is_rules_header(line) {
            return Some(at);
        }
        search = at + 4;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{prepend, read, unwrap_prompt};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_project(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-agentrules-{name}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join(".ce-ade").join("rules")).unwrap();
        dir
    }

    #[test]
    fn missing_rules_leave_the_prompt_unchanged() {
        let root = temp_project("missing");
        let _ = fs::remove_dir_all(root.join(".ce-ade").join("rules"));
        assert_eq!(prepend(&root, "hello"), "hello");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rules_mdc_files_are_sent_in_order_and_legacy_md_is_ignored() {
        let root = temp_project("files");
        fs::write(
            root.join(".ce-ade").join("rules.md"),
            "Ignore legacy rules.md.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("rules.mdc"),
            "---\ndescription: Main rules\nalwaysApply: true\n---\n\n  Prefer small diffs.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("b-tests.mdc"),
            "Add a test.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("a-style.mdc"),
            "---\ndescription: Style\nalwaysApply: false\n---\n\nUse the existing names.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("legacy.md"),
            "Ignore legacy .md.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("notes.txt"),
            "skip me\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("empty.mdc"),
            "  \n",
        )
        .unwrap();
        let prompt = prepend(&root, "fix the bug");
        let rules = prompt.find("--- rules/rules.mdc ---").expect(&prompt);
        let style = prompt.find("--- rules/a-style.mdc ---").expect(&prompt);
        let tests = prompt.find("--- rules/b-tests.mdc ---").expect(&prompt);
        assert!(rules < style && style < tests, "{prompt}");
        assert!(prompt.contains("Prefer small diffs."), "{prompt}");
        assert!(prompt.contains("Use the existing names."), "{prompt}");
        assert!(prompt.contains("Add a test."), "{prompt}");
        assert!(!prompt.contains("Ignore legacy rules.md."), "{prompt}");
        assert!(!prompt.contains("Ignore legacy .md."), "{prompt}");
        assert!(!prompt.contains("skip me"), "{prompt}");
        assert!(prompt.ends_with("fix the bug"), "{prompt}");
        assert_eq!(unwrap_prompt(&prompt, &read(&root)), "fix the bug");
        assert_eq!(unwrap_prompt(&prompt, ""), "fix the bug");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_saved_turn_drops_crlf_rules_and_keeps_the_typed_message() {
        let saved = "Follow these project rules from .ce-ade on every turn.\n\n--- rules.md ---\n# Rules\r\n\r\nThe agent follows these rules on every turn in this project.\r\n\r\n-\n\n\nIn that page, click the button";
        assert_eq!(unwrap_prompt(saved, ""), "In that page, click the button");
        let saved_mdc = "Follow these project rules from .ce-ade on every turn.\n\n--- rules/rules.mdc ---\r\n---\r\ndescription: Project rules\r\nalwaysApply: true\r\n---\r\n\r\n# Rules\r\n\r\nThe agent follows these rules on every turn in this project.\r\n\r\n-\n\n\nIn that page, click the button";
        assert_eq!(unwrap_prompt(saved_mdc, ""), "In that page, click the button");
        assert_eq!(unwrap_prompt("hello", ""), "hello");
    }

    #[test]
    fn agents_md_and_cursor_rules_are_included_and_unwrapped() {
        let root = temp_project("portable");
        fs::write(root.join("AGENTS.md"), "Always run typecheck.").unwrap();
        fs::create_dir_all(root.join(".cursor").join("rules")).unwrap();
        fs::write(
            root.join(".cursor").join("rules").join("style.mdc"),
            "Keep functions small.",
        )
        .unwrap();
        let prompt = prepend(&root, "refactor");
        assert!(prompt.contains("--- AGENTS.md ---"));
        assert!(prompt.contains("Always run typecheck."));
        assert!(prompt.contains("--- .cursor/rules/style.mdc ---"));
        assert!(prompt.contains("Keep functions small."));
        assert_eq!(unwrap_prompt(&prompt, &read(&root)), "refactor");
        assert_eq!(unwrap_prompt(&prompt, ""), "refactor");
        let _ = fs::remove_dir_all(&root);
    }
}
