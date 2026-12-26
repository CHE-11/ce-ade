//! Standing instructions from `<project>/.ce-ade/rules/*.mdc`.
//!
//! A missing file adds nothing. Empty files are skipped. The text is placed
//! ahead of the user's message so the agent follows it on every turn.

use ignore::overrides::OverrideBuilder;
use std::fs;
use std::path::Path;

const MAX_CHARS: usize = 48_000;

/// Puts project rules ahead of `prompt`. No rules leaves `prompt` unchanged.
pub fn prepend(root: &Path, prompt: &str, paths: &[String]) -> (String, Vec<String>) {
    let workspace = crate::all_projects::is_workspace_root(&root.to_string_lossy());
    let rules = collect_rules(root, paths, workspace);
    wrap_rules(LEAD, rules, prompt)
}

/// Puts knowledge-vault rules ahead of `prompt`. Coding-project rules stay out of this chat.
pub fn prepend_vault(root: &Path, prompt: &str, paths: &[String]) -> (String, Vec<String>) {
    wrap_rules(VAULT_LEAD, collect_vault_rules(root, paths), prompt)
}

fn wrap_rules(lead: &str, rules: String, prompt: &str) -> (String, Vec<String>) {
    if rules.is_empty() {
        return (prompt.to_string(), Vec::new());
    }
    let labels = rule_labels(&rules);
    (format!("{lead}{rules}{END}{prompt}"), labels)
}

// Match only the user's file context. Generated instructions and quoted chats
// frequently mention files unrelated to the current turn.
fn relative_path(root: &Path, path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    let base = crate::files::display_path(root).to_string_lossy().replace('\\', "/");
    let base = base.trim_end_matches('/');
    let path = if path.starts_with('/') || path.as_bytes().get(1) == Some(&b':') {
        let prefix = path.get(..base.len())?;
        if prefix != base && !(cfg!(windows) && prefix.eq_ignore_ascii_case(base)) {
            return None;
        }
        path[base.len()..].strip_prefix('/')?
    } else {
        &path
    };
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "." | "" => continue,
            ".." => { parts.pop()?; }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn applies(text: &str, paths: &[String]) -> bool {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim) != Some("---") {
        return true;
    }
    let mut header = String::new();
    loop {
        match lines.next() {
            Some(line) if line.trim() == "---" => break,
            Some(line) => {
                header.push_str(line);
                header.push('\n');
            }
            None => return true,
        }
    }
    // Cache only the selector. Rule bodies and referenced paths change independently.
    type Selector = Option<ignore::overrides::Override>;
    static SELECTORS: std::sync::Mutex<Vec<(String, Selector)>> = std::sync::Mutex::new(Vec::new());
    let cached = SELECTORS.lock().ok().and_then(|entries| {
        entries.iter().find(|(key, _)| key == &header).map(|(_, value)| value.clone())
    });
    let selector = cached.unwrap_or_else(|| {
        let compiled = compile_selector(&header);
        if header.len() <= 8192 && let Ok(mut entries) = SELECTORS.lock() {
            if entries.len() >= 64 { entries.remove(0); }
            entries.push((header, compiled.clone()));
        }
        compiled
    });
    selector.is_none_or(|set| paths.iter().any(|path| set.matched(path, false).is_whitelist()))
}

fn compile_selector(header: &str) -> Option<ignore::overrides::Override> {
    let meta = serde_yaml::from_str::<serde_yaml::Value>(header).ok()?;
    if meta["alwaysApply"].as_bool() != Some(false) {
        return None;
    }
    let globs = &meta["globs"];
    let patterns = globs.as_sequence().map(Vec::as_slice).unwrap_or(std::slice::from_ref(globs));
    let mut builder = OverrideBuilder::new("");
    let mut any = false;
    for value in patterns.iter().filter_map(|v| v.as_str()) {
        // Commas inside brace alternatives or character classes belong to the glob.
        let mut depth = 0usize;
        for part in value.split(|c| match c {
            '{' | '[' => { depth += 1; false }
            '}' | ']' => { depth = depth.saturating_sub(1); false }
            ',' | '\n' => depth == 0,
            _ => false,
        }) {
            let pattern = part.trim().trim_start_matches("./");
            if !pattern.is_empty() && builder.add(pattern).is_ok() {
                any = true;
            }
        }
    }
    // Preserve legacy rules with missing, empty or unreadable metadata.
    if any { builder.build().ok() } else { None }
}

pub(crate) fn read(root: &Path, paths: &[String]) -> String {
    collect_rules(root, paths, false)
}

fn collect_vault_rules(root: &Path, paths: &[String]) -> String {
    let relative: Vec<_> = paths.iter().filter_map(|p| relative_path(root, p)).collect();
    let dir = root.join(".ce-ade-vault").join("rules");
    let mut files = Vec::new();
    if dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && is_ce_ade_rule(&path) {
                    files.push(path);
                }
            }
        }
    }
    files.sort_by(|left, right| {
        let left_name = left.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
        let right_name = right.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
        (left_name != "rules.mdc", left_name).cmp(&(right_name != "rules.mdc", right_name))
    });
    let mut body = String::new();
    let mut omitted = false;
    for path in files {
        if body.chars().count() >= MAX_CHARS {
            omitted = true;
            break;
        }
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let text = text.trim();
        let label = path.strip_prefix(root.join(".ce-ade-vault")).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        if text.is_empty() || !applies(text, &relative) {
            continue;
        }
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
        body.push_str("[Further rules were omitted because .ce-ade-vault rules are too long.]\n\n");
    }
    body
}

fn collect_rules(root: &Path, paths: &[String], workspace: bool) -> String {
    let relative: Vec<_> = paths.iter().filter_map(|p| relative_path(root, p)).collect();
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
        let label = label_of(root, &path);
        let text = if workspace && label == "rules/rules.mdc" {
            // Generate per turn in memory so concurrent chats cannot swap rule sets.
            crate::all_projects::workspace_rules(root, paths)
        } else if let Ok(text) = fs::read_to_string(&path) {
            text
        } else {
            continue;
        };
        let text = text.trim();
        if text.is_empty() || (label.starts_with("rules/") && !applies(text, &relative)) {
            continue;
        }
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
const VAULT_LEAD: &str = "Follow these knowledge vault rules from .ce-ade-vault on every turn.\n\n";
const OMITTED: &str = "[Further rules were omitted because .ce-ade rules are too long.]\n\n";

const END: &str = "<!-- /ce-ade-rules -->\n\n";

fn rule_labels(body: &str) -> Vec<String> {
    body.lines().filter(|line| is_rules_header(line))
        .map(|line| line[4..line.len() - 4].to_string()).collect()
}

/// Read the exact selection from the saved prompt, even after files change.
pub(crate) fn unwrap_prompt(text: &str) -> (&str, Vec<String>) {
    let lead = if text.starts_with(VAULT_LEAD) { VAULT_LEAD } else { LEAD };
    let Some(body) = text.strip_prefix(lead) else {
        return (text, Vec::new());
    };
    if let Some((rules, message)) = body.split_once(END) {
        return (message, rule_labels(rules));
    }
    let Some(message) = unwrap_rules(text, lead) else {
        return (text, Vec::new());
    };
    (message, rule_labels(&body[..body.len() - message.len()]))
}

fn unwrap_rules<'a>(text: &'a str, lead: &str) -> Option<&'a str> {
    let mut rest = text.strip_prefix(lead)?;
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
    #[test]
    fn cached_selectors_follow_header_and_path_changes() {
        let rule = "---\nalwaysApply: false\nglobs: '*.rs'\n---\nbody";
        assert!(super::applies(rule, &["main.rs".into()]));
        assert!(!super::applies(rule, &["main.ts".into()]));
        assert!(super::applies(&rule.replace("*.rs", "*.ts"), &["main.ts".into()]));
    }

    use super::{prepend, prepend_vault, unwrap_prompt};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_project(name: &str) -> std::path::PathBuf {
        let dir = std::env::current_exe().unwrap().with_extension(format!(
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
    fn conditional_rules_use_only_current_file_references_and_survive_history() {
        let root = temp_project("match");
        let dir = root.join(".ce-ade/rules");
        fs::write(dir.join("rules.mdc"), "Always here").unwrap();
        fs::write(dir.join("app.mdc"), "---\r\nalwaysApply: false\r\nglobs: frontend/**/*.{ts,tsx}\r\n---\r\nApp\n\n\nMore").unwrap();
        fs::write(dir.join("rust.mdc"), "---\nalwaysApply: false\nglobs:\n  - 'src-tauri/**/*.rs'\n  - Cargo.toml\n---\nRust").unwrap();
        fs::write(dir.join("style.mdc"), "---\nalwaysApply: true\nglobs: '*.css'\n---\nStyle").unwrap();
        let body = "Generated instructions mention frontend/test.tsx";
        let (_, base) = prepend(&root, body, &[]);
        assert_eq!(base, ["rules/rules.mdc", "rules/style.mdc"]);
        let (sent, ui) = prepend(&root, body, &[r".\frontend\src\file.tsx".into()]);
        assert_eq!(ui, ["rules/rules.mdc", "rules/app.mdc", "rules/style.mdc"]);
        let absolute = root.join("src-tauri/src/lib.rs").to_string_lossy().into_owned();
        let (_, rust) = prepend(&root, body, &[absolute]);
        assert_eq!(rust, ["rules/rules.mdc", "rules/rust.mdc", "rules/style.mdc"]);
        assert_eq!(prepend(&root, body, &["Cargo.toml".into()]).1, rust);
        assert_eq!(prepend(&root, body, &["../frontend/main.ts".into()]).1, base);
        fs::remove_dir_all(root).unwrap();
        assert_eq!(unwrap_prompt(&sent), (body, ui));
    }

    #[test]
    fn compatibility_and_multiple_patterns() {
        for header in ["alwaysApply: false", "alwaysApply: false\nglobs: []",
                       "globs: '*.ts'", "alwaysApply: false\nglobs: ["] {
            assert!(super::applies(&format!("---\n{header}\n---\nBody"), &[]));
        }
        let rule = "---\nalwaysApply: false\nglobs: frontend/**/*.{ts,tsx}, *.css\n---\nBody";
        assert!(super::applies(rule, &["frontend/app.ts".into()]));
        assert!(super::applies(rule, &["nested/file.css".into()]));
        assert!(!super::applies(rule, &["other/file.ts".into()]));
    }

    #[test]
    fn missing_rules_leave_the_prompt_unchanged() {
        let root = temp_project("missing");
        let _ = fs::remove_dir_all(root.join(".ce-ade").join("rules"));
        assert_eq!(prepend(&root, "hello", &[]), ("hello".into(), vec![]));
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
        let (prompt, labels) = prepend(&root, "fix the bug", &[]);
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
        assert_eq!(unwrap_prompt(&prompt), ("fix the bug", labels));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_saved_turn_drops_crlf_rules_and_keeps_the_typed_message() {
        let saved = "Follow these project rules from .ce-ade on every turn.\n\n--- rules.md ---\n# Rules\r\n\r\nThe agent follows these rules on every turn in this project.\r\n\r\n-\n\n\nIn that page, click the button";
        assert_eq!(unwrap_prompt(saved).0, "In that page, click the button");
        let saved_mdc = "Follow these project rules from .ce-ade on every turn.\n\n--- rules/rules.mdc ---\r\n---\r\ndescription: Project rules\r\nalwaysApply: true\r\n---\r\n\r\n# Rules\r\n\r\nThe agent follows these rules on every turn in this project.\r\n\r\n-\n\n\nIn that page, click the button";
        assert_eq!(unwrap_prompt(saved_mdc).0, "In that page, click the button");
        assert_eq!(unwrap_prompt("hello").0, "hello");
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
        let (prompt, labels) = prepend(&root, "refactor", &[]);
        assert!(prompt.contains("--- AGENTS.md ---"));
        assert!(prompt.contains("Always run typecheck."));
        assert!(prompt.contains("--- .cursor/rules/style.mdc ---"));
        assert!(prompt.contains("Keep functions small."));
        assert_eq!(unwrap_prompt(&prompt), ("refactor", labels));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn vault_rules_are_sent_without_project_rules() {
        let root = temp_project("vault");
        fs::write(root.join(".ce-ade").join("rules").join("rules.mdc"), "Coding rule").unwrap();
        fs::create_dir_all(root.join(".ce-ade-vault").join("rules")).unwrap();
        fs::write(root.join(".ce-ade-vault").join("rules").join("rules.mdc"), "Write clearly.").unwrap();
        let (prompt, labels) = prepend_vault(&root, "revise the note", &[]);
        assert!(prompt.starts_with("Follow these knowledge vault rules from .ce-ade-vault on every turn."));
        assert!(prompt.contains("Write clearly."));
        assert!(!prompt.contains("Coding rule"));
        assert_eq!(labels, ["rules/rules.mdc"]);
        assert_eq!(unwrap_prompt(&prompt), ("revise the note", labels));
        let (coding, _) = prepend(&root, "revise the note", &[]);
        assert!(coding.contains("Coding rule"));
        assert!(!coding.contains("Write clearly."));
        let _ = fs::remove_dir_all(&root);
    }
}
