//! Portable local plugins. A preview and an install each read one bounded snapshot.
//! The absolute picker path is transient and must never reach the synced registry.
use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;

const PACKAGE_LIMIT: usize = 64 * 1024 * 1024;

fn metadata(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Cannot inspect {}: {e}", path.display()))?;
    #[cfg(windows)]
    let linked = std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0;
    #[cfg(not(windows))]
    let linked = meta.is_symlink();
    if linked || (!meta.is_dir() && !meta.is_file()) {
        return Err(format!(
            "Use ordinary files and folders, without links: {}",
            path.display()
        ));
    }
    Ok(meta)
}

fn bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    if !metadata(path)?.is_file() {
        return Err(format!("Expected a file at {}", path.display()));
    }
    let mut data = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(limit as u64 + 1).read_to_end(&mut data))
        .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    if data.len() > limit {
        return Err(format!(
            "{} exceeds the import limit of {limit} bytes.",
            path.display()
        ));
    }
    Ok(data)
}

fn children(dir: &Path) -> Result<Vec<String>, String> {
    if !metadata(dir)?.is_dir() {
        return Err(format!("Expected a directory at {}", dir.display()));
    }
    let mut names = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let name = entry
            .map_err(|e| e.to_string())?
            .file_name()
            .into_string()
            .map_err(|_| "Use UTF-8 filenames for local plugins.")?;
        if name.starts_with('.') || skip_dir(&name) {
            continue;
        }
        if name.contains('\\') || names.len() >= MAX_INSTALL_FILES.max(LOCAL_CAP) {
            return Err(format!(
                "Invalid name or too many entries in {}",
                dir.display()
            ));
        }
        skills::skill_relative(&name)?;
        names.push(name);
    }
    names.sort();
    Ok(names)
}

fn record(hash: &mut Sha256, name: &str, data: &[u8]) {
    hash.update(Sha256::digest(name.as_bytes()));
    hash.update(Sha256::digest(data));
}

#[derive(Default)]
struct Snapshot {
    hash: Sha256,
    size: usize,
    directories: usize,
}

impl Snapshot {
    fn collect(&mut self, folder: &Path, skill: &mut Prepared, prefix: &str) -> Result<(), String> {
        self.directories += 1;
        if self.directories > 4096 || prefix.matches('/').count() > 32 {
            return Err("Too many nested plugin folders.".into());
        }
        let dir = folder.join(prefix);
        for name in children(&dir)? {
            let path = dir.join(&name);
            let rel = format!("{prefix}{name}");
            if metadata(&path)?.is_dir() {
                self.collect(folder, skill, &format!("{rel}/"))?;
                continue;
            }
            if skill.files.len() >= MAX_INSTALL_FILES {
                return Err(format!(
                    "{} exceeds the {MAX_INSTALL_FILES}-file limit.",
                    skill.folder
                ));
            }
            let limit = if rel == SKILL_FILE {
                MAX_SKILL_FILE_BYTES
            } else {
                MAX_INSTALL_FILE_BYTES
            };
            let data = bytes(&path, limit as usize)?;
            if rel == SKILL_FILE {
                let text = std::str::from_utf8(&data).map_err(|_| "Use UTF-8 for SKILL.md.")?;
                if skills::parse_skill_file(text)?.body.is_empty() {
                    return Err(format!("{} has no instructions.", skill.folder));
                }
            }
            self.size += data.len();
            if self.size > PACKAGE_LIMIT {
                return Err("Local plugin exceeds 64 MiB.".into());
            }
            record(
                &mut self.hash,
                &format!("skills/{}/{rel}", skill.folder),
                &data,
            );
            skill.files.push(NewSkillFile {
                path: rel,
                bytes: data,
            });
        }
        Ok(())
    }
}

pub(super) fn snapshot(
    path: &Path,
    selected: &[String],
) -> Result<(Preview, Vec<Prepared>), String> {
    if !path.is_absolute() || !metadata(path)?.is_dir() {
        return Err("Choose a local plugin folder.".into());
    }
    let slug = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let valid = |name: &str| {
        !name.is_empty()
            && name.len() <= 100
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    if !valid(&slug) {
        return Err(
            "Use a plugin folder name with letters, digits, dots, hyphens or underscores.".into(),
        );
    }
    let mut state = Snapshot::default();
    let id = format!("local/{slug}");
    record(&mut state.hash, "id", id.as_bytes());
    let mut preview = Preview {
        id,
        source: "local:".into(),
        revision: String::new(),
        skills: vec![],
        detected: vec![],
        manifests: vec![],
        readme: String::new(),
    };
    for name in ["ce-ade-plugin.json", "README.md"] {
        let file = path.join(name);
        if !file.try_exists().map_err(|e| e.to_string())? {
            continue;
        }
        let readme = name == "README.md";
        let data = bytes(
            &file,
            if readme {
                MAX_INSTALL_FILE_BYTES as usize
            } else {
                128 * 1024
            },
        )?;
        record(&mut state.hash, name, &data);
        if readme {
            preview.readme = String::from_utf8_lossy(&data).chars().take(48000).collect();
        } else if let Some(entry) = manifest::parse(name, &data) {
            if let Some(error) = &entry.error {
                return Err(error.clone());
            }
            preview.detected.push(name.into());
            preview.manifests.push(entry);
        }
    }

    let root = path.join("skills");
    if !root.try_exists().map_err(|e| e.to_string())? {
        return Err("Choose a plugin folder containing skills/<name>/SKILL.md.".into());
    }
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for name in children(&root)? {
        let dir = root.join(&name);
        if !metadata(&dir)?.is_dir() {
            continue;
        }
        if !valid(&name) || !seen.insert(name.to_ascii_lowercase()) {
            return Err(format!("Invalid or duplicate skill folder: {name}"));
        }
        let key = format!("skills/{name}");
        let mut skill = Prepared {
            folder: name,
            files: vec![],
            origin: Some(dir.clone()),
            source: format!("{}:{key}", preview.id),
        };
        let start = state.size;
        state.collect(&dir, &mut skill, "")?;
        if state.size - start > MAX_INSTALL_TOTAL_BYTES as usize {
            return Err(format!("{key} exceeds 12 MiB."));
        }
        if !skill.files.iter().any(|f| f.path == SKILL_FILE) {
            return Err(format!(
                "Missing {key}/SKILL.md. Choose a plugin with direct skill folders."
            ));
        }
        if selected.contains(&key) {
            items.push(skill);
        }
        preview.skills.push(key);
    }
    if preview.skills.is_empty() {
        return Err("This folder has no portable skills.".into());
    }
    if items.len() != selected.len() || selected.len() > MAX_BATCH {
        return Err(format!(
            "Choose up to {MAX_BATCH} distinct skills from the preview."
        ));
    }
    preview.revision = format!("{:x}", state.hash.finalize());
    Ok((preview, items))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("My-Kit");
        fs::create_dir_all(path.join("skills/first/references")).unwrap();
        fs::create_dir_all(path.join("skills/second")).unwrap();
        fs::write(
            path.join("skills/first/SKILL.md"),
            "---\nname: First\ndescription: Test\n---\nHello",
        )
        .unwrap();
        fs::write(path.join("skills/second/SKILL.md"), "Second").unwrap();
        fs::write(path.join("skills/first/references/note.md"), "before").unwrap();
        fs::write(
            path.join("ce-ade-plugin.json"),
            r#"{"name":"Kit","capabilities":["skills"]}"#,
        )
        .unwrap();
        fs::write(path.join("README.md"), "Local sample").unwrap();
        tmp
    }

    #[test]
    fn preview_selection_and_install_are_portable() {
        let tmp = fixture();
        let path = tmp.path().join("My-Kit");
        let (info, empty) = snapshot(&path, &[]).unwrap();
        assert!(empty.is_empty());
        assert_eq!(info.id, "local/my-kit");
        assert_eq!(info.skills, ["skills/first", "skills/second"]);
        assert_eq!(info.readme, "Local sample");
        assert_eq!(info.manifests[0].name, "Kit");
        let (again, items) = snapshot(&path, &["skills/first".into()]).unwrap();
        assert_eq!(again.revision, info.revision);
        assert_eq!(again.source, "local:");
        let stage = tmp.path().join("stage");
        let installed = commit_plugin(&stage, items).unwrap();
        assert_eq!(installed.installed.len(), 1);
        let skills = skills::package_root(&stage);
        assert!(!skills.join("second").exists());
        assert_eq!(
            fs::read_to_string(skills.join("first/references/note.md")).unwrap(),
            "before"
        );
        assert!(
            !fs::read_to_string(skills.join("first/SKILL.md"))
                .unwrap()
                .contains("My-Kit")
        );
        fs::write(path.join("skills/first/references/note.md"), "after").unwrap();
        assert_ne!(snapshot(&path, &[]).unwrap().0.revision, info.revision);
    }

    /// Exercise a directory of source packages without touching the user's registry.
    #[test]
    #[ignore = "set CE_ADE_TEST_PLUGINS to a folder of local plugin sources"]
    fn local_package_collection() -> Result<(), String> {
        let base = PathBuf::from(std::env::var_os("CE_ADE_TEST_PLUGINS").unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let mut total = 0;
        for entry in fs::read_dir(base).unwrap() {
            let dir = entry.unwrap().path();
            if !dir.join("ce-ade-plugin.json").is_file() {
                continue;
            }
            let (preview, _) = snapshot(&dir, &[])?;
            let (saved, items) = snapshot(&dir, &preview.skills)?;
            assert_eq!(preview.revision, saved.revision);
            assert_eq!(saved.source, "local:");
            let stage = tmp.path().join("staging").join(&saved.id);
            let dest = tmp.path().join("packages").join(&saved.id);
            let report = commit_plugin(&stage, items)?;
            assert_eq!(
                report.installed.len(),
                saved.skills.len(),
                "{:?}",
                report.errors
            );
            fs::create_dir_all(&dest).unwrap();
            crate::app_storage::copy_tree(&stage, &dest)?;
            let root = skills::package_root(&dest);
            for key in &saved.skills {
                let name = key.strip_prefix("skills/").unwrap();
                let installed = skills::body_at(root.clone(), name)?;
                let text = fs::read_to_string(dir.join(key).join(SKILL_FILE)).unwrap();
                assert_eq!(installed.body, skills::parse_skill_file(&text)?.body);
            }
            println!("{} loaded {} skills", saved.id, saved.skills.len());
            total += saved.skills.len();
        }
        assert!(total > 0, "No local plugin manifests found");
        Ok(())
    }

    #[test]
    fn rejects_invalid_selection_and_package() {
        let tmp = fixture();
        let path = tmp.path().join("My-Kit");
        assert!(snapshot(&path, &["../first".into()]).is_err());
        assert!(snapshot(&path, &["skills/first".into(), "skills/first".into()]).is_err());
        fs::write(
            path.join("skills/second/SKILL.md"),
            "---\nname: [\n---\nBroken",
        )
        .unwrap();
        assert!(snapshot(&path, &[]).is_err());
        fs::write(path.join("skills/second/SKILL.md"), vec![0; 262145]).unwrap();
        assert!(snapshot(&path, &[]).is_err());
    }
}
