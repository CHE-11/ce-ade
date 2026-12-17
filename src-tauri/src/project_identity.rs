use crate::{app_settings, fs_edit::atomic_write, project_ade::project_key};
use serde_json::Value;
use std::{fs, path::Path};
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
    let text = match fs::read_to_string(&file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "{}\n".into(),
        Err(e) => return Err(e.to_string()),
    };
    let (id, next) = update(&text, expected, replace)?;
    if next != text {
        atomic_write(&file, next.as_bytes())?;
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
    cwd.is_empty() || project_key(cwd) == project_key(project)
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
