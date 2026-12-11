use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::files::display_path;

/// The folder under the settings folder and under `.ce-ade` that holds one folder per skill.
pub const SKILLS_FOLDER: &str = "skills";
pub const SKILL_FILE: &str = "SKILL.md";
const MAX_SKILL_FILE_BYTES: u64 = 256 * 1024;
const MAX_FIELD_CHARS: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    /// `<project>/.ce-ade/skills`, shared with the repo.
    Project,
    /// `<settings folder>/skills`, used in every project on this computer.
    Always,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRoots {
    pub always: String,
    /// Missing when no project is open. The folder may not exist yet.
    pub project: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub scope: SkillScope,
    /// The skill's folder name under its root.
    pub folder: String,
    /// Absolute path of the skill folder.
    pub path: String,
    /// `name` from the front matter, or the folder name.
    pub name: String,
    pub description: String,
    pub has_skill_file: bool,
    /// Why SKILL.md could not be read or parsed. The skill is still listed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillListing {
    pub roots: SkillRoots,
    pub skills: Vec<SkillEntry>,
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
    #[serde(default)]
    name: Option<serde_yaml::Value>,
    #[serde(default)]
    description: Option<serde_yaml::Value>,
}

pub fn always_root(settings_folder: &Path) -> PathBuf {
    settings_folder.join(SKILLS_FOLDER)
}

pub fn project_root(project: &Path) -> PathBuf {
    project.join(".ce-ade").join(SKILLS_FOLDER)
}

/// The settings root is created so it can be browsed right away. The project root is left
/// alone until a skill is added, so a repo does not gain an empty `.ce-ade` folder.
pub fn roots(settings_folder: &Path, project: Option<&Path>) -> Result<SkillRoots, String> {
    let always = always_root(settings_folder);
    fs::create_dir_all(&always).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(&always).display()
        )
    })?;
    Ok(SkillRoots {
        always: display_path(&always).display().to_string(),
        project: project.map(|project| display_path(&project_root(project)).display().to_string()),
    })
}

fn root_for(roots: &SkillRoots, scope: SkillScope) -> Result<PathBuf, String> {
    match scope {
        SkillScope::Always => Ok(PathBuf::from(&roots.always)),
        SkillScope::Project => roots
            .project
            .as_ref()
            .map(PathBuf::from)
            .ok_or_else(|| "Open a project to use its skills.".to_string()),
    }
}

/// One path segment: no separators, no `..`, nothing Windows refuses in a folder name.
fn check_folder(folder: &str) -> Result<&str, String> {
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

struct Parsed {
    name: String,
    description: String,
    body: String,
}

fn parse_skill_file(text: &str) -> Result<Parsed, String> {
    let (front, body) = split_front_matter(text);
    let matter = match front {
        Some(front) if !front.trim().is_empty() => serde_yaml::from_str::<FrontMatter>(front)
            .map_err(|error| format!("The front matter in {SKILL_FILE} is not valid YAML: {error}"))?,
        _ => FrontMatter::default(),
    };
    Ok(Parsed {
        name: field(matter.name),
        description: field(matter.description),
        body: body.trim().to_string(),
    })
}

fn read_skill_file(folder: &Path) -> Result<Option<String>, String> {
    let path = folder.join(SKILL_FILE);
    let Ok(meta) = fs::metadata(&path) else {
        return Ok(None);
    };
    if !meta.is_file() {
        return Ok(None);
    }
    if meta.len() > MAX_SKILL_FILE_BYTES {
        return Err(format!("{SKILL_FILE} is larger than 256 KB."));
    }
    let bytes = fs::read(&path)
        .map_err(|error| format!("Could not read {}: {error}", display_path(&path).display()))?;
    let (text, _) = crate::fs_edit::decode(&bytes).ok_or_else(|| format!("{SKILL_FILE} is not text."))?;
    Ok(Some(text))
}

fn list_root(root: &Path, scope: SkillScope, skills: &mut Vec<SkillEntry>) {
    let Ok(read) = fs::read_dir(root) else {
        return;
    };
    let mut folders: Vec<(String, PathBuf)> = read
        .filter_map(Result::ok)
        .filter(|item| item.path().is_dir())
        .map(|item| (item.file_name().to_string_lossy().into_owned(), item.path()))
        .filter(|(name, _)| !name.starts_with('.'))
        .collect();
    folders.sort_by_key(|(name, _)| name.to_lowercase());
    for (folder, path) in folders {
        let mut entry = SkillEntry {
            scope,
            folder: folder.clone(),
            path: display_path(&path).display().to_string(),
            name: folder.clone(),
            description: String::new(),
            has_skill_file: false,
            error: None,
        };
        match read_skill_file(&path) {
            Ok(Some(text)) => {
                entry.has_skill_file = true;
                match parse_skill_file(&text) {
                    Ok(parsed) => {
                        if !parsed.name.is_empty() {
                            entry.name = parsed.name;
                        }
                        entry.description = parsed.description;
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
        skills.push(entry);
    }
}

/// Project skills first, then the ones for every project. Each list is in folder-name order.
pub fn list(settings_folder: &Path, project: Option<&Path>) -> Result<SkillListing, String> {
    let roots = roots(settings_folder, project)?;
    let mut skills = Vec::new();
    if let Some(project) = &roots.project {
        list_root(Path::new(project), SkillScope::Project, &mut skills);
    }
    list_root(Path::new(&roots.always), SkillScope::Always, &mut skills);
    Ok(SkillListing { roots, skills })
}

pub fn body(
    settings_folder: &Path,
    project: Option<&Path>,
    scope: SkillScope,
    folder: &str,
) -> Result<SkillBody, String> {
    let roots = roots(settings_folder, project)?;
    let folder = check_folder(folder)?;
    let path = root_for(&roots, scope)?.join(folder);
    let text = read_skill_file(&path)?
        .ok_or_else(|| format!("{} has no {SKILL_FILE}.", display_path(&path).display()))?;
    let parsed = parse_skill_file(&text)?;
    Ok(SkillBody {
        name: if parsed.name.is_empty() {
            folder.to_string()
        } else {
            parsed.name
        },
        description: parsed.description,
        body: parsed.body,
        path: display_path(&path).display().to_string(),
    })
}

/// Moves a skill folder to the other root, keeping its name. Returns the new folder path.
pub fn move_skill(
    settings_folder: &Path,
    project: Option<&Path>,
    from: SkillScope,
    folder: &str,
    to: SkillScope,
) -> Result<String, String> {
    let roots = roots(settings_folder, project)?;
    let folder = check_folder(folder)?;
    let source = root_for(&roots, from)?.join(folder);
    let target_root = root_for(&roots, to)?;
    let target = target_root.join(folder);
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
            "A skill named \"{folder}\" is already in {}.",
            display_path(&target_root).display()
        ));
    }
    fs::create_dir_all(&target_root).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(&target_root).display()
        )
    })?;
    if fs::rename(&source, &target).is_err() {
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
            "---\nname: Postgres migrations\ndescription: Writing migrations\n---\n\nUse the template.\n",
        )
        .unwrap();
        fs::create_dir_all(settings.join("skills/empty")).unwrap();
        fs::create_dir_all(settings.join("skills/broken")).unwrap();
        fs::write(settings.join("skills/broken/SKILL.md"), "---\nname: [\n---\n").unwrap();

        let listing = list(&settings, Some(&project)).unwrap();
        assert_eq!(listing.skills.len(), 3);
        let first = &listing.skills[0];
        assert_eq!(first.scope, SkillScope::Project);
        assert_eq!(first.name, "Postgres migrations");
        assert_eq!(first.description, "Writing migrations");
        assert!(first.error.is_none());
        let broken = listing.skills.iter().find(|skill| skill.folder == "broken").unwrap();
        assert!(broken.has_skill_file && broken.error.is_some());
        let empty = listing.skills.iter().find(|skill| skill.folder == "empty").unwrap();
        assert!(!empty.has_skill_file);

        let read = body(&settings, Some(&project), SkillScope::Project, "postgres-migrations").unwrap();
        assert_eq!(read.body, "Use the template.");
        assert!(body(&settings, Some(&project), SkillScope::Project, "../x").is_err());
        let _ = fs::remove_dir_all(&settings);
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_skill_moves_between_roots_with_its_files() {
        let settings = temp("move-settings");
        let project = temp("move-project");
        let skill = settings.join("skills/style");
        fs::create_dir_all(skill.join("references")).unwrap();
        fs::write(skill.join("SKILL.md"), "Body").unwrap();
        fs::write(skill.join("references/notes.md"), "Notes").unwrap();

        move_skill(&settings, Some(&project), SkillScope::Always, "style", SkillScope::Project).unwrap();
        assert!(!skill.exists());
        assert!(project.join(".ce-ade/skills/style/references/notes.md").is_file());

        fs::create_dir_all(settings.join("skills/style")).unwrap();
        assert!(move_skill(&settings, Some(&project), SkillScope::Project, "style", SkillScope::Always).is_err());
        assert!(move_skill(&settings, None, SkillScope::Always, "style", SkillScope::Project).is_err());
        let _ = fs::remove_dir_all(&settings);
        let _ = fs::remove_dir_all(&project);
    }
}
