//! Standing instructions from `<project>/.ce-ade/rules.md` and `<project>/.ce-ade/rules/*.md`.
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
    let main = root.join(".ce-ade").join("rules.md");
    if main.is_file() {
        files.push(main);
    }
    let dir = root.join(".ce-ade").join("rules");
    if dir.is_dir() {
        let mut extra = Vec::new();
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_markdown(&path) {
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

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn label_of(root: &Path, path: &Path) -> String {
    path.strip_prefix(root.join(".ce-ade"))
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::prepend;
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
    fn rules_md_and_extra_files_are_sent_in_order() {
        let root = temp_project("files");
        fs::write(
            root.join(".ce-ade").join("rules.md"),
            "  Prefer small diffs.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("b-tests.md"),
            "Add a test.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("a-style.md"),
            "Use the existing names.\n",
        )
        .unwrap();
        fs::write(
            root.join(".ce-ade").join("rules").join("notes.txt"),
            "skip me\n",
        )
        .unwrap();
        fs::write(root.join(".ce-ade").join("rules").join("empty.md"), "  \n").unwrap();
        let prompt = prepend(&root, "fix the bug");
        let rules = prompt.find("--- rules.md ---").expect(&prompt);
        let style = prompt.find("--- rules/a-style.md ---").expect(&prompt);
        let tests = prompt.find("--- rules/b-tests.md ---").expect(&prompt);
        assert!(rules < style && style < tests, "{prompt}");
        assert!(prompt.contains("Prefer small diffs."), "{prompt}");
        assert!(prompt.contains("Use the existing names."), "{prompt}");
        assert!(prompt.contains("Add a test."), "{prompt}");
        assert!(!prompt.contains("skip me"), "{prompt}");
        assert!(prompt.ends_with("fix the bug"), "{prompt}");
        let _ = fs::remove_dir_all(&root);
    }
}
