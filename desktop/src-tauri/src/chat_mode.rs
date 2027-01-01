use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};
use uuid::Uuid;

pub const ROOT: &str = "chats";
pub(crate) const OLD_ROOT: &str = "chat-mode-ai-chats";
pub(crate) const WORKSPACES: &str = "workspaces";

pub(crate) fn migrate(parent: &Path) -> Result<(), String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let old = checked(parent.join(OLD_ROOT))?;
    if !old.try_exists().map_err(|e| e.to_string())? { return Ok(()); }
    let new = checked(parent.join(ROOT))?;
    if !old.is_dir() || new.try_exists().map_err(|e| e.to_string())? {
        return Err(format!("Cannot rename {} to {}. Resolve the conflicting paths and retry.", old.display(), new.display()));
    }
    fs::rename(old, new).map_err(|e| format!("Could not rename Chat Mode history: {e}"))
}

pub(crate) fn workspace_history(config: &Path) -> Result<PathBuf, String> {
    let root = directory(&initialize(config)?, WORKSPACES)?;
    for name in ["conversations", "deleted", "pending", "read"] {
        directory(&root, name)?;
    }
    directory(&root.join("pending"), "last-written")?;
    Ok(root)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: Uuid,
    name: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    Open,
    SearchChats { query: String },
    Persist { state: Value },
    CreateProject { name: String },
    RenameProject { project: Uuid, name: String },
    Files { project: Uuid },
    ImportFile { project: Uuid, name: String, data: String },
    PasteFiles { project: Uuid },
    PreviewImage { project: Uuid, name: String },
    FileDirectory { project: Uuid, name: String },
    ProjectDirectory { project: Uuid },
    SharedDirectory,
    CreateFile { project: Uuid, name: String },
    ReadFile { project: Uuid, name: String },
    ApplyEdit { project: Uuid, conversation: String, grant: Uuid, name: String, text: String, original: String, saved: Option<String> },
    SaveFile { project: Uuid, name: String, text: String, original: String },
}

fn checked(path: PathBuf) -> Result<PathBuf, String> {
    match path.symlink_metadata() {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("Chat Mode cannot use linked files or folders.".into());
                }
            }
            if meta.is_symlink() { return Err("Chat Mode cannot follow links.".into()); }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.to_string()),
    }
    Ok(path)
}

fn directory(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let path = checked(parent.join(name))?;
    if !path.exists() {
        fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    }
    if !path.is_dir() { return Err("Chat Mode folder unavailable.".into()); }
    Ok(path)
}

pub(crate) fn initialize(config: &Path) -> Result<PathBuf, String> {
    if !config.is_dir() { return Err("Settings folder unavailable.".into()); }
    let ai = directory(config, crate::ai_chat::FOLDER_NAME)?;
    migrate(&ai)?;
    let root = directory(&ai, ROOT)?;
    for name in ["projects", "conversations", "deleted", "pending", "read", "files"] {
        directory(&root, name)?;
    }
    directory(&root.join("pending"), "last-written")?;
    Ok(root)
}

pub fn root(app: &tauri::AppHandle, expected: &str) -> Result<PathBuf, String> {
    let config = crate::app_storage::config(app)?;
    if config != Path::new(expected) { return Err("Settings folder changed. Reopen Chat Mode.".into()); }
    initialize(&config)
}

fn read<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn projects(root: &Path) -> Result<Vec<Project>, String> {
    read(&checked(root.join("projects.json"))?)
}

pub fn files(root: &Path, id: &str) -> Result<PathBuf, String> {
    let project = Uuid::parse_str(id).map_err(|_| "Invalid Chat Mode project.")?;
    if project.is_nil() {
        return directory(&directory(root, "unfiled")?, "files");
    }
    if !projects(root)?.iter().any(|p| p.id == project) { return Err("Unknown Chat Mode project.".into()); }
    let path = directory(&root.join("projects"), &project.to_string())?;
    directory(&path, "files")
}

pub fn file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let stem = name.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    if name.is_empty() || name != name.trim() || name.ends_with('.') ||
        name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) ||
        name.chars().any(char::is_control) || matches!(stem.as_str(), "CON"|"PRN"|"AUX"|"NUL"|"CONIN$"|"CONOUT$") ||
        (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 {
        return Err("Use a valid file name without a directory.".into());
    }
    checked(dir.join(name))
}

// Legacy attachments are single names scoped to a project. Only files/... can
// address the shared tree. Check every component, including intermediate links.
pub fn nested_file(dir: &Path, relative: &str) -> Result<PathBuf, String> {
    relative.split('/').try_fold(dir.to_owned(), |parent, part| file(&parent, part))
}

pub(crate) const PROJECT_FILE_PREFIX: &str = "project:";

/// A saved API Chat reference names a registered project and a file inside it,
/// never a filesystem path supplied by the chat or model.
pub(crate) fn workspace_file<'a>(projects: &[crate::app_settings::Project], name: &'a str)
    -> Result<(PathBuf, &'a str, PathBuf), String>
{
    let (id, relative) = name.strip_prefix(PROJECT_FILE_PREFIX).and_then(|name| name.split_once('/'))
        .ok_or("Invalid project file reference.")?;
    let project = projects.iter().find(|project| project.id == id && project.local_path)
        .ok_or("This attachment's project is not available on this computer.")?;
    let root = Path::new(&project.path);
    if !root.is_absolute() || !root.is_dir() {
        return Err("This attachment's project folder is unavailable.".into());
    }
    if relative.split('/').any(|part| part.eq_ignore_ascii_case(".git")) {
        return Err("Git metadata cannot be attached to API Chat.".into());
    }
    let canonical = root.canonicalize().map_err(|e| e.to_string())?;
    let target = nested_file(&canonical, relative)?;
    if !target.is_file() { return Err("The attached project file no longer exists or is not a file.".into()); }
    if let Some(reason) = crate::agent_ignore::block_reason(root, relative) { return Err(reason); }
    Ok((canonical, relative, target))
}

fn document(root: &Path, project: Uuid, name: &str) -> Result<PathBuf, String> {
    if let Some(relative) = name.strip_prefix("files/") {
        nested_file(&directory(root, "files")?, relative)
    } else {
        file(&files(root, &project.to_string())?, name)
    }
}

const IMPORT_LIMIT: usize = 20 * 1024 * 1024;

fn import_bytes(dir: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    use std::io::Write;
    if bytes.len() > IMPORT_LIMIT { return Err("Chat attachments must be 20 MB or smaller.".into()); }
    let path = file(dir, name)?;
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let suffix = path.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for i in 0..10000 {
        let candidate = if i == 0 { name.to_owned() } else { format!("{stem} ({i}){suffix}") };
        let target = file(dir, &candidate)?;
        let mut handle = match fs::File::create_new(&target) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        };
        if let Err(e) = handle.write_all(bytes) {
            drop(handle);
            let _ = fs::remove_file(target);
            return Err(e.to_string());
        }
        return Ok(candidate);
    }
    Err("Too many files with the same name.".into())
}

fn read_attachment(path: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() { return Err("Paste individual files, not folders or links.".into()); }
    if meta.len() > IMPORT_LIMIT as u64 { return Err("Chat attachments must be 20 MB or smaller.".into()); }
    let mut bytes = Vec::new();
    fs::File::open(path).map_err(|e| e.to_string())?.take(IMPORT_LIMIT as u64 + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

fn screenshot_png(image: arboard::ImageData<'_>) -> Result<Vec<u8>, String> {
    if image.bytes.len() > 128 * 1024 * 1024 { return Err("Clipboard image too large.".into()); }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width as u32, image.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&image.bytes).map_err(|e| e.to_string())?;
    }
    Ok(bytes)
}

fn execute(root: &Path, op: Operation) -> Result<Value, String> {
    use Operation::*;
    let state_path = checked(root.join("state.json"))?;
    let project_path = checked(root.join("projects.json"))?;
    match op {
        SearchChats { query } => return Ok(json!(crate::ai_chat::search_chat_mode(root, &query, false)?)),
        Open => return Ok(json!({"projects":projects(root)?, "state":read::<Value>(&state_path)?})),
        Persist { state } => crate::ai_chat::write_json(&state_path, &state)?,
        CreateProject { name } | RenameProject { name, .. } if name.trim().is_empty() =>
            return Err("Enter a project name.".into()),
        CreateProject { name } => {
            let mut list = projects(root)?;
            let id = Uuid::new_v4();
            directory(&directory(&root.join("projects"), &id.to_string())?, "files")?;
            list.push(Project { id, name });
            crate::ai_chat::write_json(&project_path, &list)?;
            return Ok(json!(list));
        }
        RenameProject { project, name } => {
            let mut list = projects(root)?;
            list.iter_mut().find(|p| p.id == project).ok_or("Unknown project.")?.name = name;
            crate::ai_chat::write_json(&project_path, &list)?;
            return Ok(json!(list));
        }
        Files { project } => {
            let dir = files(root, &project.to_string())?;
            let mut names = vec![];
            for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
                let name = entry.map_err(|e| e.to_string())?.file_name().to_string_lossy().into_owned();
                if file(&dir, &name)?.is_file() { names.push(name); }
            }
            names.sort();
            return Ok(json!(names));
        }
        ImportFile { project, name, data } => {
            if data.len() > IMPORT_LIMIT.div_ceil(3) * 4 { return Err("Chat attachments must be 20 MB or smaller.".into()); }
            let bytes = STANDARD.decode(data).map_err(|_| "Invalid clipboard data.")?;
            return import_bytes(&files(root, &project.to_string())?, &name, &bytes).map(Value::String);
        }
        PasteFiles { project } => {
            let dir = files(root, &project.to_string())?;
            let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
            let paths = match clipboard.get().file_list() {
                Err(arboard::Error::ContentNotAvailable) => Vec::new(),
                result => result.map_err(|e| e.to_string())?,
            };
            let mut names = Vec::new();
            if paths.is_empty() {
                match clipboard.get_image() {
                    Ok(image) => names.push(import_bytes(&dir, "image.png", &screenshot_png(image)?)?),
                    Err(arboard::Error::ContentNotAvailable) => (),
                    Err(e) => return Err(e.to_string()),
                }
            }
            drop(clipboard);
            for path in paths {
                let path = checked(path)?;
                let name = path.file_name().and_then(|s| s.to_str()).ok_or("Invalid file name.")?;
                names.push(import_bytes(&dir, name, &read_attachment(&path)?)?);
            }
            return Ok(json!(names));
        }
        PreviewImage { project, name } => {
            let mime = crate::ai_chat::image_mime(&name).ok_or("Unsupported image.")?;
            let path = document(root, project, &name)?;
            let data = STANDARD.encode(read_attachment(&path)?);
            return Ok(Value::String(format!("data:{mime};base64,{data}")));
        }
        FileDirectory { project, name } => {
            let dir = files(root, &project.to_string())?;
            if !file(&dir, &name)?.is_file() {
                return Err("The file is no longer on disk.".into());
            }
            return Ok(json!(dir));
        }
        ProjectDirectory { project } => return Ok(json!(files(root, &project.to_string())?)),
        SharedDirectory => return Ok(json!(directory(root, "files")?)),
        CreateFile { project, name } => {
            let path = file(&files(root, &project.to_string())?, &name)?;
            fs::File::create_new(path).map_err(|e| e.to_string())?;
        }
        ReadFile { project, name } => {
            let path = document(root, project, &name)?;
            if name.starts_with("files/") {
                if path.is_dir() {
                    let entries = crate::files::list_directory(&root.join("files"), &name[6..])?;
                    return Ok(json!(entries.into_iter().map(|e| e.name).collect::<Vec<_>>().join("\n")));
                }
                let bytes = read_attachment(&path)?;
                if bytes.contains(&0) { return Err("Cannot edit a binary file as text.".into()); }
                return String::from_utf8(bytes).map(Value::String).map_err(|e| e.to_string());
            }
            return fs::read_to_string(path).map(Value::String).map_err(|e| e.to_string());
        }
        ApplyEdit { project, conversation, grant, name, text, original, saved } => {
            use sha2::{Digest, Sha256};
            if text.contains('\0') || text.len() > 240_000 {
                return Err("Invalid file replacement.".into());
            }
            // Check exact turn ownership before resolving or reading the proposed path.
            let disk_hash = crate::ai_chat::take_edit(root, &project.to_string(), &conversation, &name, grant, &original, None)?;
            let baseline = saved.unwrap_or_else(|| original.clone());
            let hash: [u8; 32] = Sha256::digest(baseline.as_bytes()).into();
            if hash != disk_hash && baseline != original {
                return Err("The file has changed since it was attached.".into());
            }
            let (dir, relative) = match name.strip_prefix("files/") {
                Some(relative) => (checked(root.join("files"))?, relative),
                None => (files(root, &project.to_string())?, name.as_str()),
            };
            if !nested_file(&dir, relative)?.is_file() {
                return Err("The attached file no longer exists.".into());
            }
            if let Some(reason) = crate::agent_ignore::block_reason(&dir, relative) { return Err(reason); }
            return execute(root, SaveFile { project, name, text, original: baseline });
        }
        SaveFile { project, name, text, original } => {
            use std::io::Write;
            let path = document(root, project, &name)?;
            let dir = path.parent().ok_or("Missing file directory.")?;
            if fs::read_to_string(&path).map_err(|e| e.to_string())? != original {
                return Err("File changed on disk. Copy your edits before reopening.".into());
            }
            let tmp = dir.join(Uuid::new_v4().to_string());
            let mut handle = fs::File::create_new(&tmp).map_err(|e| e.to_string())?;
            handle.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
            drop(handle);
            fs::rename(tmp, path).map_err(|e| e.to_string())?;
        }
    }
    Ok(Value::Null)
}

fn execute_api_chat(root: &Path, op: Operation, projects: &[crate::app_settings::Project]) -> Result<Value, String> {
    match op {
        Operation::ReadFile { name, .. } if name.starts_with(PROJECT_FILE_PREFIX) => {
            let (_, _, path) = workspace_file(projects, &name)?;
            let bytes = read_attachment(&path)?;
            if bytes.contains(&0) { return Err("Cannot preview a binary file as text.".into()); }
            String::from_utf8(bytes).map(Value::String).map_err(|e| e.to_string())
        }
        Operation::PreviewImage { name, .. } if name.starts_with(PROJECT_FILE_PREFIX) => {
            let mime = crate::ai_chat::image_mime(&name).ok_or("Unsupported image.")?;
            let (_, _, path) = workspace_file(projects, &name)?;
            let data = STANDARD.encode(read_attachment(&path)?);
            Ok(Value::String(format!("data:{mime};base64,{data}")))
        }
        Operation::ApplyEdit { project, conversation, grant, name, text, original, .. }
            if name.starts_with(PROJECT_FILE_PREFIX) => {
            if text.contains('\0') || text.len() > 240_000 { return Err("Invalid file replacement.".into()); }
            let (_, _, path) = workspace_file(projects, &name)?;
            crate::ai_chat::take_edit(root, &project.to_string(), &conversation, &name, grant, &original, Some(&path))?;
            crate::fs_edit::apply_reviewed_text(&path, &original, &text)?;
            Ok(Value::Null)
        }
        op => execute(root, op),
    }
}

#[tauri::command]
pub async fn chat_mode(app: tauri::AppHandle, folder: String, operation: Operation) -> Result<Value, String> {
    crate::blocking(move || {
        let name = match &operation {
            Operation::ReadFile { name, .. } | Operation::PreviewImage { name, .. } |
            Operation::ApplyEdit { name, .. } => Some(name),
            _ => None,
        };
        // Loading settings can take the storage lock itself.
        let workspace_projects = if name.is_some_and(|name| name.starts_with(PROJECT_FILE_PREFIX)) {
            crate::app_settings::app_settings(&app)?.projects
        } else { Vec::new() };
        let _guard = crate::app_storage::storage_lock()?;
        let shared = root(&app, &folder)?;
        let since = crate::app_storage::chat_sync_since(&app)?;
        if let Operation::SearchChats { query } = &operation {
            return Ok(json!(crate::ai_chat::search_chat_mode(&shared, query, since.is_some())?));
        }
        // Tab state contains drafts, attachment references and chat titles.
        if matches!(operation, Operation::Open | Operation::Persist { .. }) {
            let local = crate::ai_chat::local_history(&shared)?;
            let state = checked(local.join("state.json"))?;
            if since != Some(0) || state.exists() {
                match operation {
                    Operation::Persist { state: value } => {
                        crate::ai_chat::write_json(&state, &value)?;
                        return Ok(Value::Null);
                    }
                    Operation::Open if state.exists() => {
                        return Ok(json!({"projects":projects(&shared)?, "state":read::<Value>(&state)?}));
                    }
                    _ => {}
                }
            }
        }
        execute_api_chat(&shared, operation, &workspace_projects)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use Operation::*;

    #[test]
    fn chat_mode_shared_files_are_nested_and_scoped() {
        let config = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&config).unwrap();
        let root = initialize(&config).unwrap();
        let dir = root.join("files");
        assert_eq!(execute(&root, SharedDirectory).unwrap(), json!(dir));
        fs::create_dir(dir.join("notes")).unwrap();
        fs::write(dir.join("notes/test.txt"), "first").unwrap();
        let project = Uuid::nil();
        let name = "files/notes/test.txt".to_owned();
        let save = || SaveFile { project, name: name.clone(), original: "first".into(), text: "second".into() };
        execute(&root, save()).unwrap();
        assert!(execute(&root, save()).is_err());
        assert_eq!(execute(&root, ReadFile { project, name }).unwrap(), "second");
        for invalid in ["files/../state.json", "files//x", "files/a/../../b", "files/C:/x", "files/a\\b"] {
            assert!(document(&root, project, invalid).is_err());
        }
        fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn chat_mode_paste_preserves_bytes_and_existing_files() {
        let config = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&config).unwrap();
        let root = initialize(&config).unwrap();
        execute(&root, CreateProject { name: "Paste".into() }).unwrap();
        let project = projects(&root).unwrap()[0].id;
        let pixels = arboard::ImageData { width: 1, height: 1, bytes: std::borrow::Cow::Borrowed(&[5, 6, 7, 255]) };
        assert!(screenshot_png(pixels).unwrap().starts_with(b"\x89PNG\r\n\x1a\n"));
        let paste = |name: &str, data: &str| execute(&root, ImportFile { project, name: name.into(), data: data.into() });
        assert_eq!(paste("image.png", "iVBORw==").unwrap(), "image.png");
        assert_eq!(paste("image.png", "YQ==").unwrap(), "image (1).png");
        assert_eq!(execute(&root, PreviewImage { project, name: "image.png".into() }).unwrap(), "data:image/png;base64,iVBORw==");
        assert!(paste("../oops", "YQ==").is_err());
        assert!(paste("invalid", "???").is_err());
        fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn migrate_history_once_and_leave_sidebar_alone() {
        let config = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let old = config.join("ai").join(OLD_ROOT);
        let sidebar = config.join("ai/conversations");
        fs::create_dir_all(&sidebar).unwrap();
        fs::write(sidebar.join("saved.json"), "old").unwrap();
        fs::create_dir_all(old.join("files")).unwrap();
        fs::write(old.join("files/note"), "saved").unwrap();
        let root = initialize(&config).unwrap();
        assert_eq!(initialize(&config).unwrap(), root);
        assert_eq!(workspace_history(&config).unwrap(), root.join("workspaces"));
        assert_eq!(fs::read_to_string(root.join("files/note")).unwrap(), "saved");
        assert_eq!(fs::read_to_string(sidebar.join("saved.json")).unwrap(), "old");
        assert!(!old.exists());
        fs::create_dir(&old).unwrap();
        assert!(initialize(&config).is_err());
        fs::remove_dir_all(config).unwrap();
    }
    #[test]
    fn chat_mode_projects_own_their_files() {
        let config = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&config).unwrap();
        let root = initialize(&config).unwrap();
        let name = "notes.txt".to_owned();
        for title in ["First", "Second"] {
            let list = execute(&root, CreateProject { name: title.into() }).unwrap();
            let project = serde_json::from_value(list.as_array().unwrap().last().unwrap()["id"].clone()).unwrap();
            let create = || CreateFile { project, name: name.clone() };
            execute(&root, create()).unwrap();
            assert!(execute(&root, create()).is_err());
            execute(&root, SaveFile { project, name: name.clone(), original: String::new(), text: title.into() }).unwrap();
            assert!(execute(&root, SaveFile { project, name: name.clone(), original: String::new(), text: "stale".into() }).is_err());
        }
        for p in projects(&initialize(&config).unwrap()).unwrap() {
            assert_eq!(execute(&root, ReadFile { project: p.id, name: name.clone() }).unwrap(), p.name);
            let directory = execute(&root, ProjectDirectory { project: p.id }).unwrap();
            let directory: PathBuf = serde_json::from_value(directory).unwrap();
            assert_eq!(directory, files(&root, &p.id.to_string()).unwrap());
        }
        assert!(files(&root, &Uuid::new_v4().to_string()).is_err());
        assert!(execute(&root, ProjectDirectory { project: Uuid::new_v4() }).is_err());
        for invalid in ["..", "../outside", "x\\y", "c:foo", "nul.txt", "trailing."] {
            assert!(file(&root, invalid).is_err());
        }
        assert_eq!(root, config.join("ai/chats"));
        assert!(!config.join("ai").join(OLD_ROOT).exists());
        assert!(!config.join("ai/conversations").exists());
        fs::remove_dir_all(config).unwrap();
    }
}
