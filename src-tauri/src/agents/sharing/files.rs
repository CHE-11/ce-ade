//! Plain data only. A relative name is resolved afresh for each operation.
use super::*;
use sha2::{Digest, Sha256};

const LIMIT: u64 = 160 * 1024;
const BLOCKED: &str = "File unavailable or protected.";
const CONFLICT: &str = "File changed or was replaced. Compare the host copy before saving.";

/// Names that never travel: credentials, tool settings, generated folders and
/// anything Windows would resolve to something else.
pub(super) fn safe_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 480 || crate::agents::protection::sensitive(Path::new(name)) {
        return false;
    }
    name.split('/').all(|part| {
        let lower = part.to_lowercase();
        let base = lower.split('.').next().unwrap_or("").trim_end();
        !part.is_empty()
            && part.len() <= 200
            && !part.ends_with([' ', '.'])
            && !part.chars().any(|c| {
                c.is_control()
                    || r#"<>:"\|?*"#.contains(c)
                    || matches!(c,'\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            && !matches!(base, "aux" | "nul" | "prn" | "con" | "conin$" | "conout$")
            && !["com", "lpt"].iter().any(|p| {
                base.strip_prefix(p)
                    .is_some_and(|s| s.chars().count() == 1 && s.chars().all(char::is_numeric))
            })
            && !matches!(
                lower.as_str(),
                ".git"
                    | ".hg"
                    | ".svn"
                    | ".ce-ade"
                    | ".ce-ade-vault"
                    | ".agent_ignore"
                    | ".gitconfig"
                    | ".git-credentials"
                    | ".npm"
                    | ".pnpm-store"
                    | ".socket"
                    | ".partial"
                    | ".claude"
                    | ".codex"
                    | ".agents"
                    | ".cursor"
                    | ".idea"
                    | ".vscode"
                    | ".mcp.json"
                    | "mcp.json"
                    | ".agentignore"
                    | ".gitignore"
                    | "agents.md"
                    | "claude.md"
                    | "ce-ade.json"
                    | "openai.json"
                    | "settings.json"
                    | "node_modules"
                    | ".venv"
                    | "venv"
                    | ".next"
                    | "target"
                    | "build"
                    | "dist"
                    | "coverage"
                    | ".cache"
                    | "__pycache__"
                    | ".ds_store"
                    | ".envrc"
                    | ".pypirc"
                    | ".yarnrc.yml"
                    | ".config"
                    | ".local"
                    | ".github"
                    | ".gitmodules"
            )
    })
}

/// Regular files and folders only. A link could point outside the workspace.
pub(super) fn plain(path: &Path) -> Result<std::fs::Metadata, String> {
    let meta = path.symlink_metadata().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
        return Err("Links are not available remotely.".into());
    }
    if !meta.is_dir() && !meta.is_file() {
        return Err("Links are not available remotely.".into());
    }
    Ok(meta)
}

// Watch only recently browsed directories. Send an invalidation with no
// filenames. A client still has to make an authorized read to see content.
#[derive(Default)]
pub(super) struct Watches(Mutex<std::collections::VecDeque<(Uuid, PathBuf, notify::RecommendedWatcher)>>);

impl Watches {
    pub fn observe(&self, audience: Identity, root: &Path, path: &str, changed: Changed) {
        use notify::{EventKind, RecursiveMode, Watcher};
        let folder = if path.is_empty() { root.to_owned() } else {
            let Ok(path) = resolve(root, path, false) else { return };
            if path.is_dir() { path } else { path.parent().unwrap_or(root).to_owned() }
        };
        let id = audience.id;
        let Ok(mut watches) = self.0.lock() else { return };
        if let Some(index) = watches.iter().position(|(w, dir, _)| *w == id && dir == &folder) {
            let watch = watches.remove(index).unwrap();
            watches.push_back(watch);
            return;
        }
        let Ok(mut watcher) = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if let Ok(event) = event
                && matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_))
                && event.paths.iter().any(|p| p.file_name().and_then(|s| s.to_str()).is_some_and(safe_name)) {
                changed(json!({"changed":id, "audience":audience, "files":true}));
            }
        }) else { return };
        if watcher.watch(&folder, RecursiveMode::NonRecursive).is_ok() {
            if watches.len() >= 24 { watches.pop_front(); }
            watches.push_back((id, folder, watcher));
        }
    }

    pub fn forget(&self, workspace: Uuid) {
        if let Ok(mut watches) = self.0.lock() { watches.retain(|(id, _, _)| *id != workspace); }
    }
}

fn resolve(root: &Path, path: &str, new: bool) -> Result<PathBuf, String> {
    if !safe_name(path) { return Err(BLOCKED.into()); }
    let mut full = root.to_owned();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        full.push(part);
        if new && parts.peek().is_none() {
            if !matches!(full.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
                return Err("Destination exists or is unavailable.".into());
            }
        } else {
            plain(&full).map_err(|_| BLOCKED)?;
            if crate::files::display_path(&full.canonicalize().map_err(|_| BLOCKED)?) != full {
                return Err(BLOCKED.into());
            }
        }
    }
    Ok(full)
}

fn read(path: &Path) -> Result<(String, String), String> {
    let meta = plain(path).map_err(|_| BLOCKED)?;
    if !meta.is_file() || meta.len() > LIMIT { return Err("Choose a text file up to 160 KiB.".into()); }
    let mut file = fs::File::open(path).map_err(|_| BLOCKED)?;
    let mut text = String::new();
    (&mut file).take(LIMIT + 1).read_to_string(&mut text).map_err(|_| "Expected UTF-8 text.")?;
    if text.len() as u64 > LIMIT || text.contains('\0') { return Err(BLOCKED.into()); }
    let stat = file.metadata().map_err(|_| BLOCKED)?;
    let mut hash = Sha256::new();
    hash.update(format!("{:?}:{:?}:", stat.created(), stat.modified()));
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file owns a live handle and the output struct is writable.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(BLOCKED.into());
        }
        hash.update(info.dwVolumeSerialNumber.to_le_bytes());
        hash.update(info.nFileIndexHigh.to_le_bytes());
        hash.update(info.nFileIndexLow.to_le_bytes());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(format!("{}:{}:{}:{}", stat.dev(), stat.ino(), stat.ctime(), stat.ctime_nsec()));
    }
    hash.update(text.as_bytes());
    Ok((text, format!("{:x}", hash.finalize())))
}

fn verified(root: &Path, path: &str, revision: &str) -> Result<PathBuf, String> {
    let full = resolve(root, path, false).map_err(|_| CONFLICT)?;
    if read(&full).map_err(|_| CONFLICT)?.1 != revision { return Err(CONFLICT.into()); }
    Ok(full)
}

pub(super) fn open(root: &Path, path: &str) -> Result<Value, String> {
    let (text, revision) = read(&resolve(root, path, false)?)?;
    Ok(json!({"text":text, "revision":revision}))
}

pub(super) fn save(root: &Path, path: &str, revision: &str, text: &str) -> Result<Value, String> {
    if text.len() as u64 > LIMIT || text.contains('\0') { return Err("Expected UTF-8 text up to 160 KiB.".into()); }
    // Requests that write run one at a time. Recheck after writing the temporary file to
    // catch an agent or editor changing the original during a slow write.
    let full = verified(root, path, revision)?;
    let temp = full.with_file_name(format!(".ce-ade-{}.tmp", Uuid::new_v4()));
    let mut output = fs::File::create_new(&temp).map_err(|_| BLOCKED)?;
    let result = (|| {
        output.write_all(text.as_bytes()).and_then(|_| output.sync_all()).map_err(|_| BLOCKED)?;
        drop(output);
        let permissions = fs::metadata(&full).map_err(|_| CONFLICT)?.permissions();
        if permissions.readonly() { return Err(BLOCKED.to_string()); }
        fs::set_permissions(&temp, permissions).map_err(|_| BLOCKED)?;
        verified(root, path, revision)?;
        fs::rename(&temp, &full).map_err(|_| BLOCKED)?;
        let (saved, next) = read(&full)?;
        if saved != text { return Err(CONFLICT.to_string()); }
        Ok(json!({"revision":next}))
    })();
    if result.is_err() { let _ = fs::remove_file(&temp); }
    result
}

pub(super) fn create(root: &Path, path: &str) -> Result<Value, String> {
    fs::File::create_new(resolve(root, path, true)?).map_err(|_| BLOCKED)?;
    Ok(json!({}))
}

pub(super) fn rename(root: &Path, path: &str, revision: &str, destination: &str) -> Result<Value, String> {
    let target = resolve(root, destination, true)?;
    let full = verified(root, path, revision)?;
    // A regular rename could replace a concurrently created destination on Unix.
    fs::hard_link(&full, &target).map_err(|_| BLOCKED)?;
    fs::remove_file(full).map_err(|_| "Created the destination but could not remove the original.")?;
    Ok(json!({}))
}

pub(super) fn remove(root: &Path, path: &str, revision: &str) -> Result<Value, String> {
    fs::remove_file(verified(root, path, revision)?).map_err(|_| BLOCKED)?;
    Ok(json!({}))
}

pub(super) fn entries(root: &Path, path: &str) -> Result<Value, String> {
    let folder = if path.is_empty() { root.to_owned() } else { resolve(root, path, false)? };
    let mut rows = Vec::new();
    for entry in fs::read_dir(folder).map_err(|_| BLOCKED)?.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        let child = if path.is_empty() { name } else { format!("{path}/{name}") };
        if !safe_name(&child) { continue; }
        let Ok(m) = plain(&entry.path()) else { continue };
        rows.push((!m.is_dir(), child));
        if rows.len() > 1000 { return Err("Folder too large. Use search to narrow the list.".into()); }
    }
    rows.sort();
    Ok(json!(rows.into_iter().map(|(file,path)| json!({"path": path, "directory": !file})).collect::<Vec<_>>()))
}

pub(super) fn search(root: &Path, query: &str, content: bool) -> Result<Value, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() || needle.len() > 256 { return Err("Enter a shorter search term.".into()); }
    let mut matches = Vec::new();
    let start = Instant::now();
    let mut truncated = false;
    let walker = ignore::WalkBuilder::new(root).hidden(false).follow_links(false).parents(false)
        .filter_entry(|e| e.depth() == 0 || (plain(e.path()).is_ok() &&
            e.file_name().to_str().is_some_and(safe_name))).build();
    for entry in walker.flatten() {
        if matches.len() == 100 || start.elapsed() > Duration::from_secs(2) { truncated = true; break; }
        if !entry.file_type().is_some_and(|t| t.is_file()) { continue; }
        let Ok(relative) = entry.path().strip_prefix(root) else { continue };
        let Some(path) = relative.to_str() else { continue };
        let path = path.replace(std::path::MAIN_SEPARATOR, "/");
        if !safe_name(&path) { continue; }
        if !content {
            if path.to_lowercase().contains(&needle) { matches.push(json!({"path":path})); }
        } else if let Ok((text, _)) = resolve(root, &path, false).and_then(|full| read(&full))
            && let Some((index,line)) = text.lines().enumerate().find(|(_,s)| s.to_lowercase().contains(&needle)) {
            matches.push(json!({"path":path,"line":index+1,"preview":clipped(line.trim(),200)}));
        }
    }
    Ok(json!({"matches":matches,"truncated":truncated}))
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    if !root.join(".git").exists() { return Err("This workspace has no Git repository.".into()); }
    crate::git::command::git(root, args).map_err(|_| "Unable to read host Git changes.".into())
}

pub(super) fn changes(root: &Path) -> Result<Value, String> {
    let raw = git(root, &["status","--porcelain=v1","-z","--no-renames","-uall"])?;
    let rows: Vec<_> = raw.split('\0').filter_map(|line| {
        let path = line.get(3..)?;
        safe_name(path).then(|| json!({"path":path,"status":line[..2].trim()}))
    }).take(1000).collect();
    Ok(json!(rows))
}

pub(super) fn diff(root: &Path, path: &str) -> Result<Value, String> {
    if !safe_name(path) { return Err(BLOCKED.into()); }
    let text = git(root, &["--literal-pathspecs","diff","--no-ext-diff","--no-textconv","HEAD","--",path])?;
    Ok(json!(clipped(&text, LIMIT as usize)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_editor_rejects_stale_writes_and_redirects() {
        let temp = tempfile::tempdir().unwrap();
        let root = crate::files::display_path(&temp.path().canonicalize().unwrap());
        let file = root.join("notes.txt");
        fs::write(&file, "one").unwrap();
        let first = open(&root, "notes.txt").unwrap();
        let rev = first["revision"].as_str().unwrap();
        save(&root, "notes.txt", rev, "two").unwrap();
        assert!(save(&root, "notes.txt", rev, "stale").is_err());
        assert!(remove(&root, "notes.txt", rev).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "two");
        let copy = open(&root, "notes.txt").unwrap();
        fs::rename(&file, root.join("old.txt")).unwrap();
        fs::write(&file, "two").unwrap();
        assert!(save(&root, "notes.txt", copy["revision"].as_str().unwrap(), "wrong file").is_err());
        for name in ["../private", "C:/other", ".git/config", ".ce-ade/tasks.yml", ".env", "notes.txt:ads"] {
            assert!(resolve(&root, name, true).is_err(), "{name}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&root, root.join("link")).unwrap();
            assert!(open(&root, "link/notes.txt").is_err());
        }
    }
}
