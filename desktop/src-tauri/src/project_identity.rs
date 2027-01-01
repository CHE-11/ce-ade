use crate::{app_settings, fs_edit::atomic_write, project_ade::project_key};
use serde_json::Value;
use std::{fs, io::Write, path::Path};
use uuid::Uuid;

const WARNING: &str = "// DO NOT REMOVE FROM REPO OR THE PROJECT WONT RELINK IN CE-ADE.";

// Mask comments without changing byte offsets, so edits leave other fields intact.
fn masked(text: &str) -> Result<String, String> {
    let mut bytes = text.as_bytes().to_vec();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
            }
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    bytes[i] = b' ';
                    i += 1;
                }
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                let end = text[i + 2..]
                    .find("*/")
                    .ok_or("Unclosed comment in ade.json")?
                    + i
                    + 4;
                bytes[i..end].fill(b' ');
                i = end;
            }
            _ => i += 1,
        }
    }
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

pub fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(&masked(text.trim_start_matches('\u{feff}'))?)
        .map_err(|e| format!("Invalid ade.json: {e}"))
}

fn update(
    text: &str,
    expected: Option<Uuid>,
    replace: Option<Uuid>,
) -> Result<(String, String), String> {
    let raw = text.trim_start_matches('\u{feff}');
    let clean = masked(raw)?;
    let object = parse(raw)?;
    let fields = object
        .as_object()
        .ok_or("ade.json must contain an object")?;
    let current = match fields.get("project_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s)) => {
            Some(Uuid::parse_str(s.trim()).map_err(|_| "Invalid project_id in ade.json")?)
        }
        _ => return Err("Invalid project_id in ade.json".into()),
    };
    if replace.is_some() && replace != current {
        return Err("The checkout identity changed. Add it again.".into());
    }
    if current.is_some() && expected.is_some() && current != expected {
        return Err("This folder belongs to another project. Select the original checkout.".into());
    }
    let id = if replace.is_some() {
        Uuid::new_v4()
    } else {
        current.or(expected).unwrap_or_else(Uuid::new_v4)
    }
    .to_string();
    let open = clean.find('{').unwrap() + 1;
    let mut body = raw[open..].to_owned();
    // Read only top-level keys. serde has already validated all value syntax.
    let mut depth = 0;
    let mut found = false;
    let mut i = open;
    let bytes = clean.as_bytes();
    while i < bytes.len() {
        match bytes[i] {
            b'{' | b'[' => depth += 1,
            b'}' if depth == 0 => break,
            b'}' | b']' => depth -= 1,
            b'"' => {
                let start = i;
                i += 1;
                while bytes[i] != b'"' {
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                let tail = clean[i + 1..].trim_start();
                if depth == 0
                    && tail.starts_with(':')
                    && serde_json::from_str::<String>(&clean[start..=i]).unwrap() == "project_id"
                {
                    if found {
                        return Err("Duplicate project_id in ade.json".into());
                    }
                    found = true;
                    let value = tail[1..].trim_start();
                    let end = clean.len() - value.len() + value.find([',', '}']).unwrap();
                    let value_end = clean[..end].trim_end().len();
                    let mut to = if bytes[end] == b',' {
                        end + 1
                    } else {
                        value_end
                    };
                    let rest = &raw[to..];
                    let line = rest.lines().next().unwrap_or("").trim();
                    if line == WARNING || line == "// text" {
                        to += rest.find('\n').unwrap_or(rest.len());
                    }
                    let trailing = if bytes[end] == b',' {
                        &raw[value_end..end]
                    } else {
                        ""
                    };
                    body.replace_range(start - open..to - open, trailing);
                    if bytes[end] == b'}' {
                        if let Some(comma) = clean[..start].rfind(',') {
                            body.remove(comma - open);
                        }
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    let comma = if fields.len() > usize::from(found) {
        ","
    } else {
        ""
    };
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let prefix = &text[..text.len() - raw.len() + open];
    let content = body.trim_start_matches([' ', '\t', '\r', '\n']);
    let whitespace = &body[..body.len() - content.len()];
    let indent = whitespace
        .rsplit_once('\n')
        .map(|(_, indent)| indent)
        .unwrap_or(if content.starts_with('}') { "" } else { "  " });
    let next =
        format!("{prefix}{nl}  \"project_id\": \"{id}\"{comma} {WARNING}{nl}{indent}{content}");
    let checked = parse(&next)?;
    if checked["project_id"] != id
        || fields
            .iter()
            .any(|(key, value)| key != "project_id" && checked.get(key) != Some(value))
    {
        return Err("Cannot safely update ade.json.".into());
    }
    Ok((id, next))
}

const STARTER_FILES: &[(&str, &str)] = &[
    ("tasks.yml", "# Uncomment the example and replace the command with your project's test command.\n# Test:\n#   command: pnpm test\n#   group: test\n"),
    ("ignore/.agentignore", "# Block agent access to matching project paths. Gitignore patterns, no ! exceptions.\n# .env\n"),
    ("ignore/.indexignore", "# Exclude matching paths from the project index.\n# build/\n"),
    ("ignore/.suggestionignore", "# Disable inline suggestions in matching files.\n# *.generated.ts\n"),
    ("rules/rules.mdc", "---\ndescription: Project conventions\nalwaysApply: true\n---\n\n# Project rules\n\n<!-- Add project conventions, test commands and constraints here. -->\n"),
    ("skills/template/SKILL.md", "---\nname: template\ndescription: Example only. Replace this with when to use the skill.\n---\n\n# Skill template\n\n<!-- Rename the folder and name together. Describe the goal, steps and how to verify the result. -->\n"),
];

fn create_starter_file(folder: &Path, relative: &str, contents: &str) -> std::io::Result<()> {
    let mut path = folder.to_owned();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        if parts.peek().is_some() {
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    if !path.symlink_metadata()?.is_dir() {
                        return Ok(());
                    }
                }
                Err(e) => return Err(e),
            }
        }
    }
    match fs::File::create_new(path) {
        Ok(mut file) => file.write_all(contents.as_bytes()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e),
    }
}

fn resolve(root: &Path, expected: Option<Uuid>, replace: Option<Uuid>) -> Result<String, String> {
    if !root.is_dir() {
        return Err("Project folder is unavailable.".into());
    }
    let folder = root.join(".ce-ade");
    if folder.is_symlink() {
        return Err("Cannot write through a linked .ce-ade directory.".into());
    }
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let file = folder.join("ade.json");
    if file.is_symlink() {
        return Err("Cannot write through a linked ade.json.".into());
    }
    let (text, new_config) = match fs::read_to_string(&file) {
        Ok(text) => (text, false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => ("{}\n".into(), true),
        Err(e) => return Err(e.to_string()),
    };
    let (id, next) = update(&text, expected, replace)?;
    if next != text {
        atomic_write(&file, next.as_bytes())?;
    }
    crate::ignore_files::migrate(root);
    if new_config {
        // Optional templates must never prevent the project from opening.
        for &(relative, contents) in STARTER_FILES {
            if relative == "tasks.yml"
                && (folder.join("tasks.yaml").exists() || crate::workspace_discovery::has_legacy_tasks(root))
            {
                continue;
            }
            if let Err(error) = create_starter_file(&folder, relative, contents) {
                eprintln!("Could not create .ce-ade/{relative}: {error}");
            }
        }
    }
    Ok(id)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIdentity {
    id: String,
    previous: Option<String>,
}

#[tauri::command]
pub async fn resolve_project_identity(
    path: String,
    expected: Option<Uuid>,
    replace: Option<Uuid>,
) -> Result<ProjectIdentity, String> {
    crate::spawn_git(move || {
        let _guard = identity_lock()?;
        let registry = load_registry()?;
        let id = resolve(Path::new(&path), expected, replace)?;
        let previous = registry.get(&format!("checkout:{id}")).cloned();
        Ok(ProjectIdentity { id, previous })
    })
    .await?
}

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

static OWNERS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

fn identity_lock() -> Result<fs::File, String> {
    let dir = app_settings::default_settings_folder();
    lock_in(&dir)
}

fn lock_in(dir: &Path) -> Result<fs::File, String> {
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let guard = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("identity.lock"))
        .map_err(|e| e.to_string())?;
    guard.lock().map_err(|e| e.to_string())?;
    Ok(guard)
}

pub fn session_owner(record: &str, cwd: &str, project: &str) -> bool {
    let owners = OWNERS.lock().unwrap_or_else(|e| e.into_inner());
    let expected = owners.get(&project_key(project));
    if let Some(owner) = owners.get(&format!("chat:{record}")) {
        if let Some(expected) = expected {
            return owner == expected;
        }
    }
    drop(owners);
    // A chat that a paired device started has no saved owner, because the daemon cannot assign one.
    cwd.is_empty() || project_key(cwd) == project_key(project) || crate::git::worktrees::managed_for(project, cwd)
}

pub fn remember_chat(project: &str, record: &str) -> Result<(), String> {
    let id = owner(project);
    if Uuid::parse_str(&id).is_err() || record.is_empty() {
        return Ok(());
    }
    let key = format!("chat:{record}");
    if OWNERS.lock().unwrap_or_else(|e| e.into_inner()).get(&key) == Some(&id) {
        return Ok(());
    }
    let _guard = identity_lock()?;
    let mut registry = load_registry()?;
    if registry.get(&key).is_some_and(|existing| existing != &id) {
        return Err("Chat belongs to another project.".into());
    }
    registry.insert(key.clone(), id.clone());
    save_registry(&registry)?;
    OWNERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, id);
    Ok(())
}

fn load_registry() -> Result<HashMap<String, String>, String> {
    let path = app_settings::default_settings_folder().join("project-identities.json");
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn save_registry(registry: &HashMap<String, String>) -> Result<(), String> {
    let path = app_settings::default_settings_folder().join("project-identities.json");
    atomic_write(
        &path,
        &serde_json::to_vec(registry).map_err(|e| e.to_string())?,
    )
}

pub fn registered_id(path: &str) -> Option<String> {
    OWNERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&project_key(path))
        .cloned()
}

pub fn owner(path: &str) -> String {
    registered_id(path).unwrap_or_else(|| project_key(path))
}

#[tauri::command]
pub async fn bind_project_identity(
    app: tauri::AppHandle,
    path: String,
    id: Uuid,
    previous: Option<String>,
) -> Result<(), String> {
    crate::spawn_git(move || {
        let _guard = identity_lock()?;
        let mut registry = load_registry()?;
        let current = fs::read_to_string(Path::new(&path).join(".ce-ade/ade.json"))
            .map_err(|e| e.to_string())?;
        let id = id.to_string();
        if parse(&current)?["project_id"].as_str() != Some(&id) {
            return Err("Project ID changed during registration.".into());
        }
        let key = crate::project_ade::project_key(&path);
        let root = crate::agent_plans::plans_dir(&app)?;
        let last = registry.get(&format!("checkout:{id}")).cloned();
        if last.as_ref().is_some_and(|old| {
            previous
                .as_ref()
                .is_none_or(|p| project_key(p) != project_key(old))
        }) {
            return Err("Checkout changed during registration. Try again.".into());
        }
        let old = previous.unwrap_or_else(|| path.clone());
        if project_key(&old) != key {
            if !last.is_some_and(|p| project_key(&p) == project_key(&old))
                && !app_settings::app_settings(&app)?.projects.iter().any(|p| {
                    p.local_path
                        && project_key(&p.path) == project_key(&old)
                        && (p.id == id || Uuid::parse_str(&p.id).is_err())
                })
            {
                return Err("The previous checkout could not be verified.".into());
            }
            crate::agent_plans::migrate(&root, &old, &id)?;
        }
        crate::agents::relocate_chats(&old, &path, &id, &mut registry)?;
        crate::agent_plans::migrate(&root, &path, &id)?;
        registry.insert(format!("checkout:{id}"), path);
        save_registry(&registry)?;
        let mut owners = OWNERS.lock().unwrap_or_else(|e| e.into_inner());
        owners.retain(|key, value| key.starts_with("chat:") || *value != id);
        owners.extend(
            registry
                .into_iter()
                .filter(|(key, _)| key.starts_with("chat:")),
        );
        owners.insert(key, id);
        Ok(())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn starter_files_are_only_added_with_a_new_config() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let folder = root.join(".ce-ade");
        fs::create_dir_all(folder.join("ignore")).unwrap();
        let agent = folder.join("ignore/.agentignore");
        fs::write(&agent, "private/").unwrap();
        let id = resolve(&root, None, None).unwrap();
        assert_eq!(fs::read_to_string(agent).unwrap(), "private/");
        let tasks = folder.join("tasks.yml");
        let template = fs::read_to_string(&tasks).unwrap();
        let parsed = crate::project_ade::parse_tasks(&template, &root).unwrap();
        assert!(parsed.tasks.is_empty() && parsed.warnings.is_empty());
        assert!(folder.join("ignore/.indexignore").is_file());
        assert!(folder.join("ignore/.suggestionignore").is_file());
        let rules = folder.join("rules/rules.mdc");
        let skill = folder.join("skills/template/SKILL.md");
        assert!(fs::read_to_string(&rules).unwrap().contains("alwaysApply: true"));
        assert!(fs::read_to_string(&skill).unwrap().contains("name: template"));
        fs::remove_file(&skill).unwrap();
        fs::remove_file(&tasks).unwrap();
        fs::write(&rules, "custom").unwrap();
        assert_eq!(resolve(&root, None, None).unwrap(), id);
        assert!(!skill.exists());
        assert!(!tasks.exists());
        assert_eq!(fs::read_to_string(rules).unwrap(), "custom");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn agent_rules_migrate_on_open_without_replacing_existing_files() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let old = root.join(".ce-ade/ignore/agent.ignore");
        let new = root.join(".ce-ade/ignore/.agentignore");
        let id = resolve(&root, None, None).unwrap();
        assert!(new.is_file() && !old.exists());
        fs::rename(&new, &old).unwrap();
        let original = "\u{feff}private/\r\n!private/example\r\n";
        fs::write(&old, original).unwrap();
        assert_eq!(resolve(&root, None, None).unwrap(), id);
        assert_eq!(fs::read_to_string(&new).unwrap(), original);
        assert!(!old.exists());

        fs::write(&old, "other/").unwrap();
        assert_eq!(resolve(&root, None, None).unwrap(), id);
        assert_eq!(fs::read_to_string(&new).unwrap(), original);
        assert_eq!(fs::read_to_string(&old).unwrap(), "other/");
        assert!(crate::agent_ignore::is_blocked(&root, "other/file", false));
        assert!(crate::agent_ignore::is_blocked(&root, "private/example", false));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn earlier_names_migrate_on_first_open_and_reopen() {
        for (old, new) in [
            (".ce-ade/ignore/agent.ignore", ".ce-ade/ignore/.agentignore"),
            (".ce-ade/ignore/index.ignore", ".ce-ade/ignore/.indexignore"),
            (".ce-ade/ignore/suggestion.ignore", ".ce-ade/ignore/.suggestionignore"),
            (".ce-ade/ignore/suggest.ignore", ".ce-ade/ignore/.suggestionignore"),
            (".ce-ade/.index_ignore", ".ce-ade/ignore/.indexignore"),
            (".ce-ade/.suggestion_ignore", ".ce-ade/ignore/.suggestionignore"),
            (".ce-ade/.agent_ignore", ".ce-ade/ignore/.agentignore"),
            (".ce-ade/.agentignore", ".agentignore"),
        ] {
            let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
            let old = root.join(old);
            let new = root.join(new);
            fs::create_dir_all(old.parent().unwrap()).unwrap();
            let original = "\u{feff}# naïve\r\n*.log\r\n!public.log";
            fs::write(&old, original).unwrap();
            let id = resolve(&root, None, None).unwrap();
            for _ in 0..2 {
                assert_eq!(fs::read(&new).unwrap(), original.as_bytes(), "{}", new.display());
                assert!(!old.exists());
                assert_eq!(resolve(&root, None, None).unwrap(), id);
                fs::rename(&new, &old).unwrap();
                assert_eq!(resolve(&root, None, None).unwrap(), id);
            }
            if new == root.join(".agentignore") {
                assert!(crate::agent_ignore::is_blocked(&root, "other.log", false));
                assert!(!crate::agent_ignore::is_blocked(&root, "public.log", false));
            }
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn starter_tasks_preserve_existing_task_sources() {
        for (source, contents) in [
            (".ce-ade/tasks.yml", "Check: cargo check\n"),
            (".ce-ade/tasks.yaml", "Check: cargo check\n"),
            ("ade.json", r#"{"tasks":{"Check":"cargo check"}}"#),
            ("ade.json", r#"{"hooks":{"beforeTurnComplete":["Check"]}}"#),
        ] {
            let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
            fs::create_dir_all(root.join(".ce-ade")).unwrap();
            fs::write(root.join(source), contents).unwrap();
            resolve(&root, None, None).unwrap();
            assert_eq!(fs::read_to_string(root.join(source)).unwrap(), contents);
            assert_eq!(root.join(".ce-ade/tasks.yml").exists(), source == ".ce-ade/tasks.yml");
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn simultaneous_adds_share_one_id() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let ids = std::thread::scope(|scope| {
            let handles = (0..4).map(|_| scope.spawn(|| {
                let _guard = lock_in(&root).unwrap();
                resolve(&root, None, None).unwrap()
            })).collect::<Vec<_>>();
            handles.into_iter().map(|thread| thread.join().unwrap()).collect::<Vec<_>>()
        });
        assert!(ids.iter().all(|id| *id == ids[0]));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn new_folder_move_and_read_only_config() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let old = root.join("old");
        let new = root.join("new");
        fs::create_dir_all(&old).unwrap();
        let id = resolve(&old, None, None).unwrap();
        fs::rename(old, &new).unwrap();
        assert_eq!(resolve(&new, None, None).unwrap(), id);
        let file = new.join(".ce-ade/ade.json");
        fs::write(&file, "{}").unwrap();
        let original = file.metadata().unwrap().permissions();
        let mut readonly = original.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&file, readonly).unwrap();
        assert!(resolve(&new, None, None).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{}");
        fs::set_permissions(&file, original).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn preserve_comments_and_unknown_fields() {
        let source = "{\r\n\t\"tasks\": {\"url\":\"https://x//y\"}, // retain\r\n\t\"project_id\":\"\" // note\r\n}\r\n";
        let (id, next) = update(source, None, None).unwrap();
        assert!(next.contains("// retain"));
        assert!(next.contains("// note"));
        assert!(next.contains("\r\n\t\"tasks\""));
        assert!(next.starts_with(&format!("{{\r\n  \"project_id\": \"{id}\", {WARNING}\r\n")));
        assert_eq!(update(&next, None, None).unwrap().1, next);
        assert!(update("{\"project_id\":\"\", \"project_id\":\"\"}", None, None).is_err());
    }
    #[test]
    fn identity_round_trip() {
        for source in [
            "{}",
            "{\"project_id\":\"\"}",
            "{\"tasks\":{\"url\":\"https://a\"}, \"project_id\":\"\"}",
            "{\n  \"project_id\": \"\", // text\n  \"tasks\": {}\n}",
        ] {
            let (id, next) = update(source, None, None).unwrap();
            let uuid = Uuid::parse_str(&id).unwrap();
            assert_eq!(uuid.get_version_num(), 4);
            assert_eq!(
                parse(&next).unwrap()["tasks"],
                parse(source).unwrap()["tasks"]
            );
            assert_eq!(update(&next, None, None).unwrap().1, next);
            assert!(update(&next, Some(Uuid::new_v4()), None).is_err());
            assert_ne!(update(&next, None, Some(uuid)).unwrap().0, id);
        }
        for source in ["", "{", "[]", "{\"project_id\":\"bad\"}"] {
            assert!(update(source, None, None).is_err());
        }
    }
}
