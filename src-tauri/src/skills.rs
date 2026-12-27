use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::files::display_path;

/// The folder in the settings library, in `.ce-ade` and in a plugin package that holds one folder per skill.
pub const SKILLS_FOLDER: &str = "skills";
pub const SKILL_FILE: &str = "SKILL.md";
const IMPORT_SOURCE_KEY: &str = "ce-ade-source";
const IMPORT_SOURCE_FILE: &str = ".ce-ade-source";
pub(crate) const MAX_SKILL_FILE_BYTES: u64 = 256 * 1024;
pub(crate) const MAX_INSTALL_FILES: usize = 200;
pub(crate) const MAX_INSTALL_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MAX_INSTALL_TOTAL_BYTES: u64 = 12 * 1024 * 1024;
const MAX_FIELD_CHARS: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    /// `<project>/.ce-ade/skills`, shared with the repo.
    Project,
    /// The shared skills tree in the settings folder.
    #[serde(alias = "always")]
    Library,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRoots {
    pub shared: String,
    pub library: String,
    /// Missing when no project is open. The folder may not exist yet.
    pub project: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub scope: SkillScope,
    /// Slash-separated folder path relative to its root.
    pub folder: String,
    /// Absolute path of the skill folder.
    pub path: String,
    /// `name` from the front matter, or the folder name.
    pub name: String,
    pub description: String,
    pub creator: Option<String>,
    pub import_source: Option<String>,
    pub user_created: bool,
    pub enabled: bool,
    pub has_skill_file: bool,
    /// Why SKILL.md could not be read or parsed. The skill is still listed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillListing {
    pub roots: SkillRoots,
    pub skills: Vec<SkillEntry>,
    /// Panel-only summaries. A scope root is never a movable skill directory.
    pub root_skills: Vec<SkillEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillBody {
    pub name: String,
    pub description: String,
    /// SKILL.md without its front matter.
    pub body: String,
    /// Absolute path of the skill folder.
    pub path: String,
}

#[derive(Debug, Default, Deserialize)]
struct FrontMatter {
    enabled: Option<serde_yaml::Value>,
    #[serde(default)]
    name: Option<serde_yaml::Value>,
    #[serde(default)]
    description: Option<serde_yaml::Value>,
    creator: Option<serde_yaml::Value>,
    author: Option<serde_yaml::Value>,
    #[serde(rename = "ce-ade-source")]
    import_source: Option<serde_yaml::Value>,
    github: Option<serde_yaml::Value>,
    metadata: Option<serde_yaml::Value>,
}

pub fn shared_root(settings_folder: &Path) -> PathBuf {
    crate::app_storage::library(settings_folder, SKILLS_FOLDER)
}

/// Skills that came with an installed plugin.
pub fn package_root(package: &Path) -> PathBuf {
    package.join(SKILLS_FOLDER)
}

/// Initialize the shared skills repository on first use.
pub fn ensure_shared_skills(settings: &Path) -> Result<(), String> {
    let root = shared_root(settings);
    if root.is_dir() {
        return Ok(());
    }
    let library = root.parent().unwrap_or(settings);
    fs::create_dir_all(library)
        .map_err(|error| format!("Could not create {}: {error}", library.display()))?;
    // Only the caller that created the directory should initialize it.
    match fs::create_dir(&root) {
        Ok(()) => crate::git::init_repo(&root).map_err(|error| {
            format!("Created {}, but Git initialization failed: {error}", root.display())
        }),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && root.is_dir() => Ok(()),
        Err(error) => Err(format!("Could not create {}: {error}", root.display())),
    }
}

pub fn project_root(project: &Path) -> PathBuf {
    project.join(".ce-ade").join(SKILLS_FOLDER)
}

/// The settings root is created so it can be browsed right away. The project root is left
/// alone until a skill is added, so a repo does not gain an empty `.ce-ade` folder.
pub fn roots(settings_folder: &Path, project: Option<&Path>) -> Result<SkillRoots, String> {
    let shared = shared_root(settings_folder);
    ensure_shared_skills(settings_folder)?;
    let path = display_path(&shared).display().to_string();
    Ok(SkillRoots {
        shared: path.clone(),
        library: path,
        project: project.map(|project| display_path(&project_root(project)).display().to_string()),
    })
}

pub(crate) fn root_for(roots: &SkillRoots, scope: SkillScope) -> Result<PathBuf, String> {
    match scope {
        SkillScope::Library => Ok(PathBuf::from(&roots.library)),
        SkillScope::Project => roots
            .project
            .as_ref()
            .map(PathBuf::from)
            .ok_or_else(|| "Open a project to use its skills.".to_string()),
    }
}

/// One path segment: no separators, no `..`, nothing Windows refuses in a folder name.
pub(crate) fn check_folder(folder: &str) -> Result<&str, String> {
    let folder = folder.trim();
    let invalid = ['<', '>', '"', '|', '?', '*', ':', '/', '\\'];
    if folder.is_empty()
        || folder == "."
        || folder == ".."
        || folder.ends_with(' ')
        || folder.ends_with('.')
        || folder
            .chars()
            .any(|ch| invalid.contains(&ch) || ch.is_control())
    {
        return Err(format!("\"{folder}\" is not a skill folder name."));
    }
    Ok(folder)
}

fn field(value: Option<serde_yaml::Value>) -> String {
    let text = match value {
        Some(serde_yaml::Value::String(text)) => text,
        Some(serde_yaml::Value::Number(number)) => number.to_string(),
        Some(serde_yaml::Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    };
    text.trim().chars().take(MAX_FIELD_CHARS).collect()
}

/// Splits `---` front matter from the body. Text without front matter is all body.
pub fn split_front_matter(text: &str) -> (Option<&str>, &str) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(rest) = text
        .strip_prefix("---\r\n")
        .or_else(|| text.strip_prefix("---\n"))
    else {
        return (None, text);
    };
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            let body = &rest[offset + line.len()..];
            return (Some(&rest[..offset]), body);
        }
        offset += line.len();
    }
    (None, text)
}

pub(crate) struct Parsed {
    enabled: bool,
    pub(crate) name: String,
    pub(crate) description: String,
    creator: Option<String>,
    import_source: Option<String>,
    user_created: bool,
    pub(crate) body: String,
}

pub(crate) fn parse_skill_file(text: &str) -> Result<Parsed, String> {
    let (front, body) = split_front_matter(text);
    let matter = match front {
        Some(front) if !front.trim().is_empty() => serde_yaml::from_str::<FrontMatter>(front)
            .map_err(|error| {
                format!("The front matter in {SKILL_FILE} is not valid YAML: {error}")
            })?,
        _ => FrontMatter::default(),
    };
    let metadata_field = |key: &str| {
        matter
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get(key))
            .cloned()
    };
    let import_source = [matter.import_source, matter.github, metadata_field("github")]
        .into_iter()
        .map(field)
        .find(|value| !value.is_empty());
    let user_created = field(metadata_field("ce-ade-origin")) == "user";
    let creator = [
        matter.creator,
        matter.author,
        metadata_field("creator"),
        metadata_field("author"),
    ]
    .into_iter()
    .map(field)
    .find(|value| !value.is_empty());
    Ok(Parsed {
        enabled: matter.enabled.and_then(|value| value.as_bool()).unwrap_or(false),
        name: field(matter.name),
        description: field(matter.description),
        creator,
        import_source,
        user_created,
        body: body.trim().to_string(),
    })
}

pub(crate) fn read_skill_file(folder: &Path) -> Result<Option<String>, String> {
    let path = folder.join(SKILL_FILE);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not inspect {SKILL_FILE}: {error}")),
    };
    if meta.is_symlink() {
        return Err(format!("{SKILL_FILE} cannot be a symbolic link."));
    }
    if !meta.is_file() {
        return Ok(None);
    }
    if meta.len() > MAX_SKILL_FILE_BYTES {
        return Err(format!("{SKILL_FILE} is larger than 256 KB."));
    }
    let bytes = fs::read(&path)
        .map_err(|error| format!("Could not read {}: {error}", display_path(&path).display()))?;
    let (text, _) =
        crate::fs_edit::decode(&bytes).ok_or_else(|| format!("{SKILL_FILE} is not text."))?;
    Ok(Some(text))
}

fn read_import_source(folder: &Path) -> Option<String> {
    let path = folder.join(IMPORT_SOURCE_FILE);
    let metadata = fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > (MAX_FIELD_CHARS * 4) as u64 {
        return None;
    }
    fs::read_to_string(path)
        .ok()
        .filter(|source| !source.is_empty())
}

fn skill_segment(name: &str) -> bool {
    !name.starts_with('.') && check_folder(name) == Ok(name) && !reserved_windows(name)
}

fn plain_directory(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions can lead outside the root or back to an ancestor.
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir()
}

fn skill_path(mut root: PathBuf, folder: &str) -> Result<PathBuf, String> {
    for part in folder.split('/') {
        if !skill_segment(part) {
            return Err(format!("Invalid skill path: {folder}"));
        }
        root.push(part);
        match fs::symlink_metadata(&root) {
            Ok(meta) if plain_directory(&meta) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err(format!("Invalid skill directory: {folder}")),
        }
    }
    Ok(root)
}

pub(crate) fn list_root(root: &Path, prefix: &str, scope: SkillScope, skills: &mut Vec<SkillEntry>) {
    let Ok(read) = fs::read_dir(root) else {
        return;
    };
    let mut folders: Vec<(String, PathBuf)> = read
        .filter_map(Result::ok)
        .filter_map(|item| Some((item.file_name().into_string().ok()?, item.path())))
        .filter(|(name, path)| {
            skill_segment(name) && fs::symlink_metadata(path).is_ok_and(|m| plain_directory(&m))
        })
        .collect();
    folders.sort_by_key(|(name, _)| name.to_lowercase());
    for (name, path) in folders {
        let folder = format!("{prefix}{name}");
        let file = read_skill_file(&path);
        if matches!(file, Ok(None)) {
            // A skill owns all its resources. Only descend through grouping folders.
            let before = skills.len();
            list_root(&path, &format!("{folder}/"), scope, skills);
            if skills.len() != before {
                continue;
            }
            // Keep the existing missing-file diagnostic for empty leaf folders.
        }
        skills.push(skill_entry(&path, scope, folder, name, file));
    }
}

fn skill_entry(
    path: &Path,
    scope: SkillScope,
    folder: String,
    name: String,
    file: Result<Option<String>, String>,
) -> SkillEntry {
    let mut entry = SkillEntry {
        scope,
        folder,
        path: display_path(path).display().to_string(),
        name,
        description: String::new(),
        creator: None,
        import_source: read_import_source(path),
        user_created: false,
        enabled: false,
        has_skill_file: false,
        error: None,
    };
    match file {
        Ok(Some(text)) => {
            entry.has_skill_file = true;
            match parse_skill_file(&text) {
                Ok(parsed) => {
                    if !parsed.name.is_empty() {
                        entry.name = parsed.name;
                    }
                    entry.description = parsed.description;
                    entry.enabled = parsed.enabled;
                    entry.creator = parsed.creator;
                    entry.import_source = entry.import_source.or(parsed.import_source);
                    entry.user_created = parsed.user_created && entry.import_source.is_none();
                }
                Err(error) => entry.error = Some(error),
            }
        }
        Ok(None) => entry.error = Some(format!("Add a {SKILL_FILE} to use this skill.")),
        Err(error) => {
            entry.has_skill_file = true;
            entry.error = Some(error);
        }
    }
    entry
}

/// Each scope is scanned separately, in folder-name order.
pub fn list(settings_folder: &Path, project: Option<&Path>) -> Result<SkillListing, String> {
    let roots = roots(settings_folder, project)?;
    let mut skills = Vec::new();
    let mut root_skills = Vec::new();
    for (scope, root) in [
        (SkillScope::Project, roots.project.as_deref()),
        (SkillScope::Library, Some(roots.library.as_str())),
    ] {
        let Some(root) = root else { continue };
        let path = Path::new(root);
        let file = read_skill_file(path);
        if !matches!(file, Ok(None)) {
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            root_skills.push(skill_entry(path, scope, String::new(), name, file));
        }
        list_root(path, "", scope, &mut skills);
    }
    Ok(SkillListing { roots, skills, root_skills })
}

pub fn body(
    settings_folder: &Path,
    project: Option<&Path>,
    scope: SkillScope,
    folder: &str,
) -> Result<SkillBody, String> {
    let roots = roots(settings_folder, project)?;
    body_at(root_for(&roots, scope)?, folder)
}

pub(crate) fn body_at(root: PathBuf, folder: &str) -> Result<SkillBody, String> {
    let path = skill_path(root, folder)?;
    let text = read_skill_file(&path)?
        .ok_or_else(|| format!("{} has no {SKILL_FILE}.", display_path(&path).display()))?;
    let parsed = parse_skill_file(&text)?;
    Ok(SkillBody {
        name: if parsed.name.is_empty() {
            folder.rsplit('/').next().unwrap_or(folder).to_string()
        } else {
            parsed.name
        },
        description: parsed.description,
        body: parsed.body,
        path: display_path(&path).display().to_string(),
    })
}

/// Library installs copy the whole skill, optionally to a different relative path.
pub fn move_skill(
    settings_folder: &Path,
    project: Option<&Path>,
    from: SkillScope,
    folder: &str,
    to: SkillScope,
    target_folder: Option<&str>,
) -> Result<String, String> {
    let roots = roots(settings_folder, project)?;
    let source = skill_path(root_for(&roots, from)?, folder)?;
    let destination = root_for(&roots, to)?;
    if target_folder.is_some() && (from != SkillScope::Library || from == to) {
        return Err("Only Library copies can specify an install path.".into());
    }
    let target_folder = target_folder.unwrap_or(folder);
    let target = skill_path(destination.clone(), target_folder)?;
    if from == SkillScope::Library {
        for parent in target.ancestors().skip(1).take_while(|path| *path != destination) {
            if parent.join(SKILL_FILE).is_file() {
                return Err("Cannot copy a skill inside another skill.".into());
            }
        }
    }
    let target_root = target.parent().ok_or("Missing target folder.")?;
    if from == to {
        return Ok(display_path(&source).display().to_string());
    }
    if !source.is_dir() {
        return Err(format!(
            "{} does not exist.",
            display_path(&source).display()
        ));
    }
    if target.exists() {
        return Err(format!(
            "A skill named \"{target_folder}\" is already in {}.",
            display_path(&target_root).display()
        ));
    }
    fs::create_dir_all(target_root).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(target_root).display()
        )
    })?;
    if from == SkillScope::Library {
        if !source.join(SKILL_FILE).is_file() {
            return Err("Choose a library skill with a SKILL.md file.".into());
        }
        copy_skill_tree(&source, &target)?;
    } else if fs::rename(&source, &target).is_err() {
        crate::fs_edit::copy_folder(&source, &target)?;
        fs::remove_dir_all(&source).map_err(|error| {
            format!(
                "Copied the skill, but could not remove {}: {error}",
                display_path(&source).display()
            )
        })?;
    }
    Ok(display_path(&target).display().to_string())
}

// Claim the destination exclusively and never follow links out of a skill.
fn copy_skill_tree(source: &Path, target: &Path) -> Result<(), String> {
    fs::create_dir(target).map_err(|e| e.to_string())?;
    let result = (|| {
        for item in fs::read_dir(source).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let path = item.path();
            let dest = target.join(item.file_name());
            let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if plain_directory(&meta) {
                copy_skill_tree(&path, &dest)?;
            } else if meta.is_file() {
                fs::copy(&path, dest).map_err(|e| e.to_string())?;
            } else {
                return Err("Cannot copy links or special files in a skill.".into());
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(target);
    }
    result
}

pub(crate) struct NewSkillFile {
    pub path: String,
    pub bytes: Vec<u8>,
}

pub(crate) enum InstallOne {
    Installed {
        folder: String,
        path: String,
        name: String,
        replaced: bool,
    },
    Conflict {
        folder: String,
    },
}

/// A path inside a skill folder: `SKILL.md`, `scripts/run.py`. Rejects `..` and absolute paths.
pub(crate) fn skill_relative(path: &str) -> Result<std::path::PathBuf, String> {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return Err(format!("\"{path}\" is not a file in the skill."));
    }
    let mut out = std::path::PathBuf::new();
    for part in path.split(['/', '\\']) {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(' ')
            || part.ends_with('.')
            || reserved_windows(part)
            || part
                .chars()
                .any(|ch| ['<', '>', '"', '|', '?', '*', ':'].contains(&ch) || ch.is_control())
        {
            return Err(format!("\"{path}\" is not a file in the skill."));
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        return Err(format!("\"{path}\" is not a file in the skill."));
    }
    Ok(out)
}

fn reserved_windows(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name);
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit())
}

/// Writes a skill folder. An existing folder is left in place unless `replace` is set, in which
/// case it goes to the Recycle Bin first.
pub(crate) fn install_skill(
    root: &Path,
    folder: &str,
    files: &[NewSkillFile],
    source: &str,
    replace: bool,
) -> Result<InstallOne, String> {
    let folder = check_folder(folder)?.to_string();
    if files.is_empty() || files.len() > MAX_INSTALL_FILES {
        return Err(format!(
            "A skill needs at least one file and at most {MAX_INSTALL_FILES}."
        ));
    }
    if !files.iter().any(|file| file.path == SKILL_FILE) {
        return Err(format!("This skill has no {SKILL_FILE}."));
    }
    let mut seen = std::collections::HashSet::new();
    let mut total = 0u64;
    let mut name = folder.clone();
    for file in files {
        skill_relative(&file.path)?;
        if !seen.insert(file.path.clone()) {
            return Err(format!("\"{}\" is listed twice.", file.path));
        }
        let len = file.bytes.len() as u64;
        let limit = if file.path == SKILL_FILE {
            MAX_SKILL_FILE_BYTES
        } else {
            MAX_INSTALL_FILE_BYTES
        };
        if len > limit {
            return Err(format!("\"{}\" is too large to add.", file.path));
        }
        total += len;
        if total > MAX_INSTALL_TOTAL_BYTES {
            return Err(format!(
                "This skill is larger than {} MB, so it was not added.",
                MAX_INSTALL_TOTAL_BYTES / (1024 * 1024)
            ));
        }
        if file.path == SKILL_FILE {
            if let Some((text, _)) = crate::fs_edit::decode(&file.bytes) {
                if let Ok(parsed) = parse_skill_file(&text) {
                    if !parsed.name.is_empty() {
                        name = parsed.name;
                    }
                }
            }
        }
    }

    fs::create_dir_all(root).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(root).display()
        )
    })?;
    let target = root.join(&folder);
    if target.exists() && !replace {
        return Ok(InstallOne::Conflict { folder });
    }
    if target.is_dir() && !target.join(SKILL_FILE).is_file() {
        return Err(format!("Cannot replace the folder \"{folder}\" with a skill."));
    }
    if target.exists() && crate::files::is_same_path(&target, root) {
        return Err("The skills folder itself cannot be replaced.".into());
    }

    let staging = root.join(format!(".{folder}.importing"));
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| {
            format!(
                "Could not clear {}: {error}",
                display_path(&staging).display()
            )
        })?;
    }
    if let Err(error) = write_staging(&staging, files, source) {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }
    let replaced = target.exists();
    if replaced {
        let shown = display_path(&target);
        if let Err(error) = trash::delete(&shown) {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!(
                "Could not move {} to the Recycle Bin: {error}",
                shown.display()
            ));
        }
    }
    if let Err(error) = fs::rename(&staging, &target) {
        return Err(format!(
            "Could not write {}: {error}",
            display_path(&target).display()
        ));
    }
    Ok(InstallOne::Installed {
        folder,
        path: display_path(&target).display().to_string(),
        name,
        replaced,
    })
}

/// Add the source to the installed copy. Preserve comments and formatting for ordinary
/// block mappings, and merge existing source keys or flow mappings through the YAML parser.
fn with_import_source(bytes: &[u8], source: &str) -> Option<Vec<u8>> {
    let (text, encoding) = crate::fs_edit::decode(bytes)?;
    let (front, body) = split_front_matter(&text);
    let newline = if crate::fs_edit::detect_eol(&text) == "crlf" { "\r\n" } else { "\n" };
    let front = front.unwrap_or_default();
    let quoted = serde_json::to_string(source).ok()?;
    let mut header = format!("{IMPORT_SOURCE_KEY}: {quoted}{newline}{front}");
    if serde_yaml::from_str::<serde_yaml::Mapping>(&header).is_err() {
        let mut fields = serde_yaml::from_str::<serde_yaml::Mapping>(front).ok()?;
        fields.insert(IMPORT_SOURCE_KEY.into(), source.into());
        header = serde_yaml::to_string(&fields).ok()?.replace('\n', newline);
    }
    let updated = format!("---{newline}{header}---{newline}{body}");
    let encoded = crate::fs_edit::encode_verbatim(&updated, encoding);
    (encoded.len() as u64 <= MAX_SKILL_FILE_BYTES).then_some(encoded)
}

fn write_staging(staging: &Path, files: &[NewSkillFile], source: &str) -> Result<(), String> {
    fs::create_dir_all(staging).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(staging).display()
        )
    })?;
    for file in files {
        let relative = skill_relative(&file.path)?;
        if file
            .path
            .split(['/', '\\'])
            .next()
            .is_some_and(|part| part.eq_ignore_ascii_case(IMPORT_SOURCE_FILE))
        {
            continue;
        }
        let target = staging.join(&relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "Could not create {}: {error}",
                    display_path(parent).display()
                )
            })?;
        }
        let mut content = file.bytes.as_slice();
        let updated;
        if file.path == SKILL_FILE {
            updated = with_import_source(content, source);
            if let Some(bytes) = &updated {
                content = bytes;
            } else {
                // Keep malformed or size-limited skills importable in their original form.
                fs::write(staging.join(IMPORT_SOURCE_FILE), source)
                    .map_err(|error| format!("Could not record the skill's import source: {error}"))?;
            }
        }
        fs::write(&target, content).map_err(|error| {
            format!(
                "Could not write {}: {error}",
                display_path(&target).display()
            )
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{SkillScope, body, list, move_skill, split_front_matter};
    use std::fs;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-skills-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_new_shared_skills_get_a_repository() {
        let dir = temp("shared-git");
        let settings = dir.join("settings");
        super::ensure_shared_skills(&settings).unwrap();
        let git = settings.join("skills-and-plugins/skills/.git");
        assert!(git.join("HEAD").is_file());
        super::ensure_shared_skills(&settings).unwrap();
        assert!(list(&settings, Some(&dir)).unwrap().skills.is_empty());
        assert!(!dir.join(".ce-ade").exists());

        let existing = dir.join("existing");
        fs::create_dir_all(existing.join("skills-and-plugins/skills")).unwrap();
        super::ensure_shared_skills(&existing).unwrap();
        assert!(!existing.join("skills-and-plugins/skills/.git").exists());
        // Not moved yet, so an older folder is used as it is.
        let older = dir.join("older");
        fs::create_dir_all(older.join("skills")).unwrap();
        super::ensure_shared_skills(&older).unwrap();
        assert!(!older.join("skills/.git").exists() && !older.join("skills-and-plugins").exists());
        fs::write(dir.join("skills-and-plugins"), "file").unwrap();
        assert!(super::ensure_shared_skills(&dir).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn import_source_round_trips_without_changing_the_body() {
        let source = r"C:\Work\Skills #1\example";
        for original in [
            "Instructions",
            "---\r\nauthor: Ada # keep\r\n---\r\nInstructions",
            "---\n{author: Ada, ce-ade-source: old}\n---\nInstructions",
        ] {
            let bytes = super::with_import_source(original.as_bytes(), source).unwrap();
            let text = String::from_utf8(bytes).unwrap();
            let parsed = super::parse_skill_file(&text).unwrap();
            assert_eq!(parsed.import_source.as_deref(), Some(source));
            assert_eq!(parsed.body, "Instructions");
            if original.contains("Ada") {
                assert_eq!(parsed.creator.as_deref(), Some("Ada"));
            }
            if original.contains("# keep") {
                assert!(text.contains("author: Ada # keep\r\n"));
            }
        }
    }

    #[test]
    fn front_matter_is_split_from_the_body() {
        let (front, body) = split_front_matter("---\nname: a\n---\nHello\n");
        assert_eq!(front, Some("name: a\n"));
        assert_eq!(body, "Hello\n");
        let (front, body) = split_front_matter("No front matter");
        assert!(front.is_none());
        assert_eq!(body, "No front matter");
        let (front, _) = split_front_matter("---\r\nname: a\r\n---\r\nx");
        assert_eq!(front, Some("name: a\r\n"));
    }

    #[test]
    fn skills_are_listed_from_both_roots() {
        let settings = temp("settings");
        let project = temp("project");
        let migrations = project.join(".ce-ade/skills/postgres-migrations");
        fs::create_dir_all(migrations.join("scripts")).unwrap();
        fs::write(
            migrations.join("SKILL.md"),
            "---\nenabled: true\nname: Postgres migrations\ndescription: Writing migrations\nmetadata:\n  author: Example author\n  ce-ade-origin: user\n---\n\nUse the template.\n",
        )
        .unwrap();
        fs::create_dir_all(settings.join("skills-and-plugins/skills/empty")).unwrap();
        fs::create_dir_all(settings.join("skills-and-plugins/skills/broken")).unwrap();
        fs::write(
            settings.join("skills-and-plugins/skills/broken/SKILL.md"),
            "---\nname: [\n---\n",
        )
        .unwrap();

        let listing = list(&settings, Some(&project)).unwrap();
        assert_eq!(listing.skills.len(), 3);
        let first = &listing.skills[0];
        assert_eq!(first.scope, SkillScope::Project);
        assert_eq!(first.name, "Postgres migrations");
        assert_eq!(first.description, "Writing migrations");
        assert_eq!(first.creator.as_deref(), Some("Example author"));
        assert!(first.user_created && first.enabled);
        assert!(first.error.is_none());
        let broken = listing
            .skills
            .iter()
            .find(|skill| skill.folder == "broken")
            .unwrap();
        assert!(broken.has_skill_file && broken.error.is_some());
        let empty = listing
            .skills
            .iter()
            .find(|skill| skill.folder == "empty")
            .unwrap();
        assert!(!empty.has_skill_file);

        let read = body(
            &settings,
            Some(&project),
            SkillScope::Project,
            "postgres-migrations",
        )
        .unwrap();
        assert_eq!(read.body, "Use the template.");
        assert!(body(&settings, Some(&project), SkillScope::Project, "../x").is_err());
        let _ = fs::remove_dir_all(&settings);
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_section_root_skill_has_a_panel_summary_separate_from_installed_skills() {
        let settings = temp("root-skill");
        let root = settings.join("skills-and-plugins/skills");
        fs::create_dir_all(root.join("office/xml")).unwrap();
        fs::write(root.join("SKILL.md"), "---\nname: pptx\ndescription: Slides\n---\n").unwrap();
        fs::write(root.join("office/xml/SKILL.md"), "resource").unwrap();
        let listing = list(&settings, None).unwrap();
        assert_eq!(listing.root_skills.len(), 1);
        assert_eq!(listing.root_skills[0].name, "pptx");
        assert_eq!(listing.root_skills[0].description, "Slides");
        assert_eq!(listing.skills[0].folder, "office/xml");
        fs::remove_dir_all(settings).unwrap();
    }

    #[test]
    fn nested_skills_keep_their_paths_and_own_their_resources() {
        let settings = temp("nested");
        let project = settings.join("project");
        let root = settings.join("skills-and-plugins/skills");
        for folder in ["Hardware tools/boards/esp32", "other/esp32", ".git/hidden"] {
            let skill = root.join(folder);
            fs::create_dir_all(skill.join("references")).unwrap();
            fs::write(skill.join("SKILL.md"), folder).unwrap();
            fs::write(skill.join("references/SKILL.md"), "resource").unwrap();
        }
        let folder = "Hardware tools/boards/esp32";
        let listing = list(&settings, Some(&project)).unwrap();
        assert_eq!(listing.skills.len(), 2);
        assert_eq!(listing.skills[0].folder, folder);
        assert_eq!(listing.skills[0].name, "esp32");
        assert!(!listing.skills[0].enabled);
        assert_eq!(listing.skills[1].folder, "other/esp32");
        assert_eq!(body(&settings, None, SkillScope::Library, folder).unwrap().body, folder);
        for bad in ["other/../other/esp32", "other//esp32", ".git/hidden", r"other\esp32", "/other/esp32"] {
            assert!(body(&settings, None, SkillScope::Library, bad).is_err());
        }
        move_skill(&settings, Some(&project), SkillScope::Library, folder, SkillScope::Project, None).unwrap();
        let listing = list(&settings, Some(&project)).unwrap();
        assert_eq!(listing.skills[0].scope, SkillScope::Project);
        assert_eq!(listing.skills[0].folder, folder);
        assert_eq!(body(&settings, Some(&project), SkillScope::Project, folder).unwrap().body, folder);
        fs::remove_dir_all(settings).unwrap();
    }

    #[test]
    fn library_skills_are_separate_and_copy_with_resources() {
        let settings = temp("library");
        let project = settings.join("project");
        let folder = "tools/boards/demo";
        let legacy = settings.join("skills-and-plugins/skills/.old");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("SKILL.md"), "untouched").unwrap();
        let source = settings.join("skills-and-plugins/skills").join(folder);
        fs::create_dir_all(source.join("assets")).unwrap();
        fs::write(source.join("SKILL.md"), "demo").unwrap();
        fs::write(source.join("assets/data"), "original").unwrap();
        let listing = list(&settings, None).unwrap();
        assert_eq!(listing.skills.len(), 1);
        assert_eq!(listing.skills[0].scope, SkillScope::Library);
        assert_eq!(listing.skills[0].folder, folder);
        {
            let copy = || move_skill(&settings, Some(&project), SkillScope::Library, folder, SkillScope::Project, None);
            let path = PathBuf::from(copy().unwrap()).join("assets/data");
            let expected = project.join(".ce-ade/skills");
            assert_eq!(fs::read_to_string(expected.join(folder).join("assets/data")).unwrap(), "original");
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            fs::write(&path, "edited").unwrap();
            assert!(copy().is_err());
            assert_eq!(fs::read_to_string(path).unwrap(), "edited");
            assert_eq!(fs::read_to_string(source.join("assets/data")).unwrap(), "original");
        }
        let copy_into = |path| {
            move_skill(&settings, Some(&project), SkillScope::Library, folder, SkillScope::Project, Some(path))
        };
        let installed = PathBuf::from(copy_into("documents/slides/demo").unwrap());
        assert_eq!(fs::read_to_string(installed.join("assets/data")).unwrap(), "original");
        assert!(copy_into("documents/slides/demo").is_err());
        assert!(copy_into("documents/slides/demo/inside").is_err());
        assert!(copy_into("../escape").is_err());
        assert_eq!(fs::read_to_string(legacy.join("SKILL.md")).unwrap(), "untouched");
        fs::remove_dir_all(settings).unwrap();
    }

    #[test]
    fn a_project_skill_moves_to_shared_with_its_files() {
        let settings = temp("move-settings");
        let project = temp("move-project");
        let skill = project.join(".ce-ade/skills/style");
        fs::create_dir_all(skill.join("references")).unwrap();
        fs::write(skill.join("SKILL.md"), "Body").unwrap();
        fs::write(skill.join("references/notes.md"), "Notes").unwrap();

        move_skill(
            &settings,
            Some(&project),
            SkillScope::Project,
            "style",
            SkillScope::Library,
            None,
        )
        .unwrap();
        assert!(!skill.exists());
        assert!(
            settings
                .join("skills-and-plugins/skills/style/references/notes.md")
                .is_file()
        );

        fs::create_dir_all(&skill).unwrap();
        assert!(
            move_skill(
                &settings,
                Some(&project),
                SkillScope::Project,
                "style",
                SkillScope::Library,
                None,
            )
            .is_err()
        );
        assert!(
            move_skill(
                &settings,
                None,
                SkillScope::Library,
                "style",
                SkillScope::Project,
                None,
            )
            .is_err()
        );
        let _ = fs::remove_dir_all(&settings);
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn installing_a_skill_writes_its_files_and_keeps_an_existing_folder() {
        let settings = temp("install");
        let files = vec![
            super::NewSkillFile {
                path: "SKILL.md".into(),
                bytes: b"---\nname: Style\ndescription: Formatting\nmetadata:\n  ce-ade-origin: user\n---\n\nUse tabs.\n".to_vec(),
            },
            super::NewSkillFile {
                path: "scripts/check.py".into(),
                bytes: b"print(1)\n".to_vec(),
            },
        ];
        let source = "https://github.com/example/skills/tree/main/style";
        let root = settings.join("skills-and-plugins/skills");
        let installed = super::install_skill(
            &root,
            "style",
            &files,
            source,
            false,
        )
        .unwrap();
        let super::InstallOne::Installed {
            name,
            replaced,
            path,
            ..
        } = installed
        else {
            panic!("expected the skill to be written");
        };
        assert_eq!(name, "Style");
        assert!(!replaced);
        assert!(PathBuf::from(&path).join("scripts/check.py").is_file());
        assert!(!PathBuf::from(&path).join(super::IMPORT_SOURCE_FILE).exists());
        let listing = list(&settings, None).unwrap();
        assert_eq!(listing.skills[0].import_source.as_deref(), Some(source));
        assert!(!listing.skills[0].user_created);
        assert!(matches!(
            super::install_skill(
                &root,
                "style",
                &files,
                source,
                false
            )
            .unwrap(),
            super::InstallOne::Conflict { .. }
        ));
        assert!(
            super::install_skill(
                &root,
                "style",
                &[super::NewSkillFile {
                    path: "../SKILL.md".into(),
                    bytes: b"x".to_vec()
                }],
                source,
                true,
            )
            .is_err()
        );
        assert!(super::skill_relative("scripts/check.py").is_ok());
        assert!(super::skill_relative(r"..\SKILL.md").is_err());
        let _ = fs::remove_dir_all(&settings);
    }
}
