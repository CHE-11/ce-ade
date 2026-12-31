use crate::{agent_ignore, agents::protection::sensitive, files::display_path};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub const MAX_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_FILES: usize = 2000;
pub const CHUNK: usize = 192 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub path: String,
    pub size: u64,
    pub hash: String,
}

#[derive(Clone)]
pub struct Source {
    pub file: Entry,
    pub path: PathBuf,
    pub root: PathBuf,
    pub chunks: Vec<[u8; 32]>,
}

pub fn safe_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 480 || sensitive(Path::new(name)) {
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

pub fn validate(files: &[Entry], limit: u64, count: usize) -> Result<u64, String> {
    if files.is_empty() || files.len() > count.min(MAX_FILES) {
        return Err("Check the number of selected files.".into());
    }
    let mut paths = HashSet::new();
    let mut size = 0u64;
    for f in files {
        if !safe_name(&f.path)
            || !paths.insert(f.path.to_lowercase())
            || f.hash.len() != 64
            || !f.hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Unsafe, duplicate or invalid file.".into());
        }
        size = size.saturating_add(f.size);
        if size > limit.min(MAX_BYTES) {
            return Err("Transfer exceeds the size limit.".into());
        }
    }
    for name in &paths {
        if name
            .match_indices('/')
            .any(|(i, _)| paths.contains(&name[..i]))
        {
            return Err("File and folder names conflict.".into());
        }
    }
    Ok(size)
}

pub(super) fn plain(path: &Path) -> Result<fs::Metadata, String> {
    let m = path.symlink_metadata().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Err("Cannot transfer a junction.".into());
    }
    if !m.is_dir() && !m.is_file() {
        return Err("Select regular files or folders without links.".into());
    }
    Ok(m)
}

pub fn folder(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || !plain(path)?.is_dir() {
        return Err("Choose an existing local folder.".into());
    }
    let real = path.canonicalize().map_err(|e| e.to_string())?;
    if sensitive(&real) {
        return Err("Choose a non-sensitive folder.".into());
    }
    Ok(display_path(&real))
}

pub fn child(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path = root.join(name);
    if let Err(e) = fs::create_dir(&path) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.to_string());
        }
    }
    if !plain(&path)?.is_dir() || folder(&path)? != path {
        return Err("Destination changed.".into());
    }
    Ok(path)
}

pub fn create(root: &Path, name: &str) -> Result<File, String> {
    if !safe_name(name) || folder(root)? != root {
        return Err("Unsafe destination.".into());
    }
    let mut dir = root.to_owned();
    let mut parts = name.split('/').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            return File::create_new(dir.join(part)).map_err(|e| e.to_string());
        }
        dir = child(&dir, part)?;
    }
    Err("Missing filename.".into())
}

fn hash(mut file: File, size: u64) -> Result<String, String> {
    let mut sha = Sha256::new();
    if std::io::copy(&mut (&mut file).take(size + 1), &mut sha).map_err(|e| e.to_string())? != size
    {
        return Err("File changed. Review it again.".into());
    }
    Ok(format!("{:x}", sha.finalize()))
}

impl Source {
    pub fn open(&self) -> Result<File, String> {
        let real = self.path.canonicalize().map_err(|e| e.to_string())?;
        let path = display_path(&real);
        let relative = path
            .strip_prefix(&self.root)
            .map_err(|_| "Selection moved outside its folder.")?;
        if path != self.path
            || sensitive(&path)
            || agent_ignore::is_blocked(&self.root, &relative.to_string_lossy(), false)
            || !plain(&path)?.is_file()
        {
            return Err("File is protected or changed.".into());
        }
        let file = File::open(&path).map_err(|e| e.to_string())?;
        if file.metadata().map_err(|e| e.to_string())?.len() != self.file.size {
            return Err("File changed. Review it again.".into());
        }
        Ok(file)
    }
    pub fn check_chunk(&self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        let actual: [u8; 32] = Sha256::digest(bytes).into();
        if offset % CHUNK as u64 != 0 || self.chunks.get(offset as usize / CHUNK) != Some(&actual) {
            return Err("File changed since review. Select it again.".into());
        }
        Ok(())
    }
    pub fn copy(&self, root: &Path) -> Result<(), String> {
        let mut input = self.open()?.take(self.file.size);
        let mut output = create(root, &self.file.path)?;
        std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
        output.flush().map_err(|e| e.to_string())?;
        verify(root, &self.file)
    }
}

pub fn verify(root: &Path, file: &Entry) -> Result<(), String> {
    let src = Source {
        path: root.join(&file.path),
        root: root.to_owned(),
        chunks: Vec::new(),
        file: file.clone(),
    };
    if hash(src.open()?, file.size)? != file.hash {
        return Err("File verification failed. Retry the transfer.".into());
    }
    Ok(())
}

// A local selection is the only way to create a readable source. Nothing on the wire names one.
pub fn collect(project: Option<&Path>, selections: &[PathBuf]) -> Result<Vec<Source>, String> {
    let project = project.map(folder).transpose()?;
    let mut sources = Vec::new();
    let mut paths = HashSet::new();
    let mut bytes = 0u64;
    for selected in selections {
        plain(selected)?;
        let original = selected;
        let selected = display_path(&selected.canonicalize().map_err(|e| e.to_string())?);
        if project
            .as_ref()
            .is_some_and(|p| original.starts_with(p) && !selected.starts_with(p))
        {
            return Err("A linked path leaves the selected project.".into());
        }
        if sensitive(&selected)
            || selected.iter().any(|p| {
                matches!(
                    p.to_str().unwrap_or("").to_ascii_lowercase().as_str(),
                    ".git"
                        | ".ce-ade"
                        | ".ce-ade-vault"
                        | ".codex"
                        | ".claude"
                        | ".agents"
                        | ".partial"
                )
            })
        {
            return Err("Choose a file outside private settings and agent folders.".into());
        }
        let root = match &project {
            Some(p) if selected.starts_with(p) => p.clone(),
            _ => folder(selected.parent().ok_or("Select a file or a subfolder.")?)?,
        };
        let ignore = agent_ignore::matcher(&root);
        let base = root.clone();
        let allowed = move |path: &Path, dir: bool| {
            let root = &base;
            if path == root {
                return true;
            }
            let Ok(rel) = path.strip_prefix(&root) else {
                return false;
            };
            let name = rel.to_string_lossy().replace('\\', "/");
            safe_name(&name) && !ignore(&name, dir)
        };
        let mut walker = ignore::WalkBuilder::new(&selected);
        walker
            .hidden(false)
            .require_git(false)
            .follow_links(false)
            .max_depth(Some(64));
        if !allowed(&selected, selected.is_dir()) {
            return Err("This selection is protected or excluded.".into());
        }
        walker.filter_entry(move |entry| {
            allowed(entry.path(), entry.file_type().is_some_and(|t| t.is_dir()))
        });
        for row in walker.build() {
            let path = row.map_err(|e| e.to_string())?.into_path();
            let meta = plain(&path)?;

            if meta.is_dir() || !paths.insert(path.clone()) {
                continue;
            }
            bytes = bytes.saturating_add(meta.len());
            if sources.len() >= MAX_FILES || bytes > MAX_BYTES {
                return Err("Select fewer files (2,000 files or 512 MiB maximum).".into());
            }
            let name = path
                .strip_prefix(&root)
                .map_err(|_| "Invalid selection.")?
                .to_str()
                .ok_or("Use UTF-8 filenames.")?
                .replace('\\', "/");
            let mut src = Source {
                file: Entry {
                    path: name,
                    size: meta.len(),
                    hash: String::new(),
                },
                path,
                root: root.clone(),
                chunks: Vec::new(),
            };
            let mut input = src.open()?;
            let mut remaining = src.file.size;
            let mut bytes = vec![0; CHUNK.min(remaining as usize)];
            let mut sha = Sha256::new();
            while remaining > 0 {
                let n = CHUNK.min(remaining as usize);
                input
                    .read_exact(&mut bytes[..n])
                    .map_err(|e| e.to_string())?;
                sha.update(&bytes[..n]);
                src.chunks.push(Sha256::digest(&bytes[..n]).into());
                remaining -= n as u64;
            }
            src.file.hash = format!("{:x}", sha.finalize());
            sources.push(src);
        }
    }
    sources.sort_by(|a, b| a.file.path.cmp(&b.file.path));
    if !sources.is_empty() {
        validate(&manifest(&sources), MAX_BYTES, MAX_FILES)?;
    }
    Ok(sources)
}

pub fn manifest(sources: &[Source]) -> Vec<Entry> {
    sources.iter().map(|s| s.file.clone()).collect()
}

pub fn space(path: &Path, size: u64) -> Result<(), String> {
    #[cfg(windows)]
    let available = {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0;
        // SAFETY: wide is NUL terminated and free is writable for the duration of the call.
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err("Cannot check inbox storage.".into());
        }
        free
    };
    #[cfg(unix)]
    let available = {
        use std::os::unix::ffi::OsStrExt;
        let path =
            std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        let mut info = std::mem::MaybeUninit::uninit();
        // SAFETY: statvfs initializes info on success.
        if unsafe { libc::statvfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
            return Err("Cannot check inbox storage.".into());
        }
        let info = unsafe { info.assume_init() };
        (info.f_bavail as u64).saturating_mul(info.f_frsize as u64)
    };
    if available < size {
        return Err("Free up space in the inbox and retry.".into());
    }
    Ok(())
}
