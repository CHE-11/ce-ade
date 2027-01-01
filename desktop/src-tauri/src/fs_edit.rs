use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::files::{display_path, is_same_path, is_strict_child, normalize_relative};

const MAX_TEXT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_BINARY_BYTES: u64 = 25 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    pub path: String,
    pub text: String,
    /// `utf-8`, `utf-8-bom`, `utf-16le`, `utf-16be`, or `windows-1252`.
    pub encoding: String,
    /// `lf` or `crlf`.
    pub eol: String,
    pub mtime_ms: u64,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub mtime_ms: u64,
    pub size: u64,
    /// The file changed on disk after `expected_mtime_ms`. Nothing was written.
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryFile {
    pub path: String,
    pub base64: String,
    pub mime: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub exists: bool,
    pub folder: bool,
    pub mtime_ms: u64,
    pub size: u64,
}

fn project_root(project: &Path) -> Result<PathBuf, String> {
    if !project.is_dir() {
        return Err(format!(
            "Project folder does not exist: {}",
            project.display()
        ));
    }
    project
        .canonicalize()
        .map_err(|error| format!("Could not open {}: {error}", project.display()))
}

fn inside(root: &Path, path: &Path) -> bool {
    is_same_path(root, path) || is_strict_child(root, path)
}

/// Resolves a project-relative path. An existing target is canonicalized; a missing one is
/// checked through its nearest existing ancestor so symlinks cannot point outside the project.
pub(crate) fn resolve(project: &Path, relative: &str) -> Result<PathBuf, String> {
    let root = project_root(project)?;
    resolve_in_root(&root, relative)
}

fn resolve_in_root(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = normalize_relative(relative)?;
    if relative.is_empty() {
        return Ok(root.to_path_buf());
    }
    let full = root.join(&relative);
    if full.exists() {
        let canonical = full.canonicalize().map_err(|error| {
            format!("Could not open {}: {error}", display_path(&full).display())
        })?;
        if !inside(root, &canonical) {
            return Err("That path is outside the project.".into());
        }
        return Ok(canonical);
    }
    let mut ancestor = full.parent();
    while let Some(dir) = ancestor {
        if dir.exists() {
            let canonical = dir.canonicalize().map_err(|error| {
                format!("Could not open {}: {error}", display_path(dir).display())
            })?;
            if !inside(root, &canonical) {
                return Err("That path is outside the project.".into());
            }
            let rest = full
                .strip_prefix(dir)
                .map_err(|_| "That path is outside the project.")?;
            return Ok(canonical.join(rest));
        }
        ancestor = dir.parent();
    }
    Err("That path is outside the project.".into())
}

/// A project file, ready to hand to the shell. The folder does not have to be a git repository.
pub(crate) fn project_file(project: &Path, relative: &str) -> Result<PathBuf, String> {
    Ok(display_path(&resolve(project, relative)?))
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn stat(project: &Path, relative: &str) -> Result<FileStat, String> {
    let path = resolve(project, relative)?;
    match fs::metadata(&path) {
        Ok(meta) => Ok(FileStat {
            exists: true,
            folder: meta.is_dir(),
            mtime_ms: mtime_ms(&meta),
            size: meta.len(),
        }),
        Err(_) => Ok(FileStat {
            exists: false,
            folder: false,
            mtime_ms: 0,
            size: 0,
        }),
    }
}

pub fn read_text_file(project: &Path, relative: &str) -> Result<TextFile, String> {
    let path = resolve(project, relative)?;
    read_text(&path)
}

fn is_approval_script(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .as_deref(),
        Some(
            "ps1" | "psm1" | "psd1" | "bat" | "cmd" | "sh" | "bash" | "zsh" | "fish" | "py"
                | "pyw" | "js" | "mjs" | "cjs" | "ts" | "tsx" | "rb" | "pl" | "php"
        )
    )
}

/// Reads a script named by an agent approval so Ask AI can review it.
/// The path must be absolute. Project membership is not required.
pub fn read_approval_script(path: &str) -> Result<TextFile, String> {
    let trimmed = path.trim();
    let raw = Path::new(trimmed);
    if trimmed.is_empty() || !raw.is_absolute() {
        return Err("Script path must be absolute.".into());
    }
    if !is_approval_script(raw) {
        return Err("Only script files can be reviewed.".into());
    }
    let canonical = raw.canonicalize().map_err(|error| {
        format!(
            "Could not open {}: {error}",
            display_path(raw).display()
        )
    })?;
    if !canonical.is_file() {
        return Err(format!("{} is not a file.", display_path(&canonical).display()));
    }
    if !is_approval_script(&canonical) {
        return Err("Only script files can be reviewed.".into());
    }
    read_text(&canonical)
}

fn read_text(path: &Path) -> Result<TextFile, String> {
    let shown = display_path(&path).display().to_string();
    let meta = fs::metadata(&path).map_err(|error| format!("Could not open {shown}: {error}"))?;
    if meta.is_dir() {
        return Err(format!("{shown} is a folder."));
    }
    let mut file = TextFile {
        path: shown.clone(),
        text: String::new(),
        encoding: "utf-8".into(),
        eol: "lf".into(),
        mtime_ms: mtime_ms(&meta),
        size: meta.len(),
        binary: false,
        too_large: false,
    };
    if meta.len() > MAX_TEXT_BYTES {
        file.too_large = true;
        return Ok(file);
    }
    let bytes = fs::read(&path).map_err(|error| format!("Could not read {shown}: {error}"))?;
    match decode(&bytes) {
        Some((text, encoding)) => {
            file.eol = detect_eol(&text).into();
            file.text = text;
            file.encoding = encoding.into();
        }
        None => file.binary = true,
    }
    Ok(file)
}

/// Returns `None` for binary content.
pub(crate) fn decode(bytes: &[u8]) -> Option<(String, &'static str)> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return Some((String::from_utf8_lossy(rest).into_owned(), "utf-8-bom"));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let (text, _, _) = encoding_rs::UTF_16LE.decode(rest);
        return Some((text.into_owned(), "utf-16le"));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(rest);
        return Some((text.into_owned(), "utf-16be"));
    }
    if bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some((text.to_string(), "utf-8")),
        Err(_) => {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            Some((text.into_owned(), "windows-1252"))
        }
    }
}

pub(crate) fn detect_eol(text: &str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    let lf = text.matches('\n').count();
    if crlf > 0 && crlf * 2 >= lf {
        "crlf"
    } else {
        "lf"
    }
}

pub(crate) fn encode(text: &str, encoding: &str, eol: &str) -> Vec<u8> {
    let unix = text.replace("\r\n", "\n");
    let normalized = if eol == "crlf" {
        unix.replace('\n', "\r\n")
    } else {
        unix
    };
    encode_verbatim(&normalized, encoding)
}

pub(crate) fn encode_verbatim(normalized: &str, encoding: &str) -> Vec<u8> {
    match encoding {
        "utf-8-bom" => {
            let mut bytes = vec![0xEF, 0xBB, 0xBF];
            bytes.extend_from_slice(normalized.as_bytes());
            bytes
        }
        "utf-16le" => {
            let mut bytes = vec![0xFF, 0xFE];
            for unit in normalized.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            bytes
        }
        "utf-16be" => {
            let mut bytes = vec![0xFE, 0xFF];
            for unit in normalized.encode_utf16() {
                bytes.extend_from_slice(&unit.to_be_bytes());
            }
            bytes
        }
        "windows-1252" => {
            let (bytes, _, unmappable) = encoding_rs::WINDOWS_1252.encode(normalized);
            if unmappable {
                normalized.as_bytes().to_vec()
            } else {
                bytes.into_owned()
            }
        }
        _ => normalized.as_bytes().to_vec(),
    }
}

/// Writes through a temporary file in the same folder, then renames it over the target.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_from(path, |file| file.write_all(bytes))
}

fn atomic_write_from(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> Result<(), String> {
    let shown = display_path(path).display().to_string();
    let parent = path
        .parent()
        .ok_or_else(|| format!("Could not write {shown}."))?;
    // Keep the sibling name short even for activity files containing two hashes.
    let nonce = uuid::Uuid::new_v4().as_u128();
    let temp = parent.join(format!(".write.ce-ade-{}-{nonce}.tmp", std::process::id()));
    let permissions = fs::metadata(path).ok().map(|meta| meta.permissions());
    if permissions
        .as_ref()
        .is_some_and(|permissions| permissions.readonly())
    {
        return Err(format!("{shown} is read-only."));
    }
    let result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        write(&mut file)?;
        file.sync_all()?;
        drop(file);
        if let Some(permissions) = permissions {
            fs::set_permissions(&temp, permissions)?;
        }
        fs::rename(&temp, path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(format!("Could not save {shown}: {error}"));
    }
    Ok(())
}

// Serialize the version check and replacement across editor windows and API Chat.
static SAVE: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn apply_reviewed_text(path: &Path, original: &str, text: &str) -> Result<(), String> {
    let _guard = SAVE.lock().unwrap_or_else(|error| error.into_inner());
    let mut current = Vec::new();
    fs::File::open(path).and_then(|file| file.take(original.len() as u64 + 1).read_to_end(&mut current))
        .map_err(|error| error.to_string())?;
    if current != original.as_bytes() {
        return Err("The file changed on disk. Reattach it and request a fresh edit.".into());
    }
    atomic_write(path, text.as_bytes())
}

pub fn write_text_file(
    project: &Path,
    relative: &str,
    text: &str,
    encoding: &str,
    eol: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<WriteResult, String> {
    let _guard = SAVE.lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve(project, relative)?;
    if path.is_dir() {
        return Err(format!("{} is a folder.", display_path(&path).display()));
    }
    if let (Some(expected), Ok(meta)) = (expected_mtime_ms, fs::metadata(&path)) {
        let current = mtime_ms(&meta);
        if current != expected {
            return Ok(WriteResult {
                mtime_ms: current,
                size: meta.len(),
                conflict: true,
            });
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(parent).display()
            )
        })?;
    }
    atomic_write(&path, &encode(text, encoding, eol))?;
    let meta = fs::metadata(&path)
        .map_err(|error| format!("Could not read {}: {error}", display_path(&path).display()))?;
    Ok(WriteResult {
        mtime_ms: mtime_ms(&meta),
        size: meta.len(),
        conflict: false,
    })
}

pub fn read_binary_file(project: &Path, relative: &str) -> Result<BinaryFile, String> {
    let path = resolve(project, relative)?;
    let shown = display_path(&path).display().to_string();
    let meta = fs::metadata(&path).map_err(|error| format!("Could not open {shown}: {error}"))?;
    if meta.len() > MAX_BINARY_BYTES {
        return Err(format!("{shown} is too large to preview."));
    }
    let bytes = fs::read(&path).map_err(|error| format!("Could not read {shown}: {error}"))?;
    Ok(BinaryFile {
        path: shown,
        base64: crate::files::base64_encode(&bytes),
        mime: mime_for(&path).into(),
        size: meta.len(),
    })
}

pub(crate) fn mime_for(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn check_name(relative: &str) -> Result<String, String> {
    let relative = normalize_relative(relative)?;
    if relative.is_empty() {
        return Err("Enter a name.".into());
    }
    let invalid = ['<', '>', '"', '|', '?', '*'];
    if relative
        .chars()
        .any(|ch| invalid.contains(&ch) || ch.is_control())
    {
        return Err("Names cannot contain < > \" | ? * or control characters.".into());
    }
    if relative
        .split('/')
        .any(|part| part.ends_with(' ') || part.ends_with('.'))
    {
        return Err("Names cannot end with a space or a period.".into());
    }
    Ok(relative)
}

pub fn create_file(project: &Path, relative: &str) -> Result<FileStat, String> {
    let relative = check_name(relative)?;
    let path = resolve(project, &relative)?;
    if path.exists() {
        return Err(format!("{} already exists.", display_path(&path).display()));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(parent).display()
            )
        })?;
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(&path).display()
            )
        })?;
    stat(project, &relative)
}

pub fn create_folder(project: &Path, relative: &str) -> Result<FileStat, String> {
    let relative = check_name(relative)?;
    let path = resolve(project, &relative)?;
    if path.exists() {
        return Err(format!("{} already exists.", display_path(&path).display()));
    }
    fs::create_dir_all(&path).map_err(|error| {
        format!(
            "Could not create {}: {error}",
            display_path(&path).display()
        )
    })?;
    stat(project, &relative)
}

#[derive(Serialize)]
pub struct MoveSources {
    files: Vec<String>,
    sources: Vec<(String, String)>,
}

/// The parser needs file names for resolution, but only potential importers need text.
pub fn move_sources(project: &Path, from: &str, files: Vec<String>) -> Result<MoveSources, String> {
    let root = project_root(project)?;
    let source = resolve_in_root(&root, from)?;
    let name = source.file_name().and_then(|part| part.to_str()).unwrap_or("");
    let stem = name.split('.').next().unwrap_or(name);
    let prefix = format!("{from}/");
    let mut sources = Vec::new();
    for path in &files {
        let file = Path::new(path);
        let config = matches!(
            file.file_name().and_then(|v| v.to_str()),
            Some("tsconfig.json" | "jsconfig.json")
        );
        let script = matches!(
            file.extension().and_then(|ext| ext.to_str()),
            Some("ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs")
        );
        if !config && !script {
            continue;
        }
        let content = read_text(&resolve_in_root(&root, path)?)?;
        if content.binary || content.too_large {
            continue;
        }
        if config
            || path == from
            || path.starts_with(&prefix)
            || stem == "index"
            || content.text.contains(stem)
        {
            sources.push((path.clone(), content.text));
        }
    }
    Ok(MoveSources { files, sources })
}

#[derive(Deserialize)]
pub struct ImportUpdate {
    path: String,
    before: String,
    after: String,
}

/// Validate the original text again at commit time. If a write or the rename fails,
/// restore only files that still contain our own edits.
pub fn rename_with_imports(
    project: &Path,
    from: &str,
    to: &str,
    updates: Vec<ImportUpdate>,
) -> Result<FileStat, String> {
    rename_explorer_path(project, from, to, updates, false)
}

pub fn rename_explorer_path(
    project: &Path,
    from: &str,
    to: &str,
    updates: Vec<ImportUpdate>,
    replace: bool,
) -> Result<FileStat, String> {
    let (source, target) = rename_paths(project, from, to, replace)?;
    let mut written = Vec::new();
    let result: Result<FileStat, String> = (|| {
        for update in updates {
            let path = resolve(project, &update.path)?;
            let bytes = fs::read(&path).map_err(|error| format!("{}: {error}", update.path))?;
            let Some((text, encoding)) = decode(&bytes) else {
                return Err(format!("{} is no longer text.", update.path));
            };
            if text != update.before {
                return Err(format!("{} changed while preparing the move. Try again.", update.path));
            }
            let replacement = encode_verbatim(&update.after, encoding);
            atomic_write(&path, &replacement)?;
            written.push((path, bytes, replacement));
        }
        // Take the stat before committing so a failed post-rename read cannot
        // trigger rollback against the old paths.
        let info = stat(project, from)?;
        if !info.exists || (!replace && target.exists() && !is_same_path(&source, &target)) {
            return Err("The source or destination changed during the move.".into());
        }
        fs::rename(&source, &target).map_err(|error| {
            format!(
                "Could not rename {} to {}: {error}",
                display_path(&source).display(),
                display_path(&target).display()
            )
        })?;
        Ok(info)
    })();
    result.map_err(|mut error| {
        for (path, bytes, replacement) in written.into_iter().rev() {
            if fs::read(&path).ok().as_ref() != Some(&replacement)
                || atomic_write(&path, &bytes).is_err()
            {
                error.push_str(&format!(" Could not restore {}.", display_path(&path).display()));
            }
        }
        error
    })
}

pub fn rename_path(project: &Path, from: &str, to: &str) -> Result<FileStat, String> {
    rename_with_imports(project, from, to, Vec::new())
}

fn check_replacement(source: &Path, target: &Path, requested: &Path) -> Result<(), String> {
    if !source.is_file() || !target.is_file() || requested.is_symlink() {
        return Err("Only regular files can be replaced.".into());
    }
    Ok(())
}

fn rename_paths(project: &Path, from: &str, to: &str, replace: bool) -> Result<(PathBuf, PathBuf), String> {
    let root = project_root(project)?;
    let to_relative = check_name(to)?;
    let source = resolve(project, from)?;
    if is_same_path(&root, &source) {
        return Err("The project folder cannot be renamed here.".into());
    }
    if !source.exists() {
        return Err(format!(
            "{} does not exist.",
            display_path(&source).display()
        ));
    }
    let mut target = resolve(project, &to_relative)?;
    // Windows canonicalizes an existing target back to the source's spelling.
    if cfg!(windows) && from != to && from.eq_ignore_ascii_case(&to_relative) {
        target = root.join(&to_relative);
    }
    let case_only = is_same_path(&source, &target) && source != target;
    if replace {
        check_replacement(&source, &target, &root.join(&to_relative))?;
    } else if target.exists() && !case_only {
        return Err(format!(
            "{} already exists.",
            display_path(&target).display()
        ));
    }
    if source.is_dir() && is_strict_child(&source, &target) {
        return Err("A folder cannot be moved into itself.".into());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(parent).display()
            )
        })?;
    }
    Ok((source, target))
}

/// Return the project path to link. Only external files need a new copy; never
/// recurse into a dropped directory or overwrite a concurrent drop.
pub fn markdown_drop_path(project: &Path, document: &str, source: &Path) -> Result<String, String> {
    let root = project_root(project)?;
    let document = normalize_relative(document)?;
    if document.is_empty() || !source.is_absolute() || !source.is_file() {
        return Err("Drop a local file, not a folder or missing path.".into());
    }
    let canonical = source.canonicalize().map_err(|e| e.to_string())?;
    if let Ok(relative) = canonical.strip_prefix(&root) {
        return normalize_relative(&relative.to_string_lossy());
    }
    // Don't import the contents of a project symlink pointing outside the project.
    if is_strict_child(project, source) {
        return Err("That file points outside the project.".into());
    }
    let name = source.file_name().and_then(|s| s.to_str()).ok_or("Invalid file name.")?;
    let stem = source.file_stem().and_then(|s| s.to_str()).ok_or("Invalid file name.")?;
    let suffix = &name[stem.len()..];
    let folder = match document.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/assets"),
        None => "assets".to_owned(),
    };
    let relative = format!("{folder}/{name}");
    if check_name(&relative)? != relative {
        return Err("Invalid file name.".into());
    }
    let mut input = fs::File::open(&canonical).map_err(|e| e.to_string())?;
    let assets = resolve_in_root(&root, &folder)?;
    fs::create_dir_all(&assets).map_err(|e| format!("Could not create {folder}: {e}"))?;
    let assets = resolve_in_root(&root, &folder)?;
    for i in 0..10000 {
        let candidate = if i == 0 { name.to_owned() } else { format!("{stem} ({i}){suffix}") };
        let target = assets.join(&candidate);
        let mut output = match fs::File::create_new(&target) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Could not create {folder}/{candidate}: {e}")),
        };
        if let Err(e) = std::io::copy(&mut input, &mut output) {
            drop(output);
            let _ = fs::remove_file(&target);
            return Err(format!("Could not copy {name}: {e}"));
        }
        return Ok(format!("{folder}/{candidate}"));
    }
    Err(format!("No free name for {name} in {folder}."))
}

/// Copies files and folders dropped from outside the explorer into a project folder.
/// `folder` is project-relative; an empty string is the project root.
pub fn import_paths(
    project: &Path,
    folder: &str,
    sources: &[String],
) -> Result<Vec<String>, String> {
    import_explorer_paths(project, folder, sources, None, false)
}

pub fn import_explorer_paths(
    project: &Path,
    folder: &str,
    sources: &[String],
    new_name: Option<&str>,
    replace: bool,
) -> Result<Vec<String>, String> {
    if (new_name.is_some() || replace) && sources.len() != 1 {
        return Err("Choose a destination for one file at a time.".into());
    }
    let folder = normalize_relative(folder)?;
    let dest = resolve(project, &folder)?;
    if !dest.is_dir() {
        return Err(format!(
            "{} is not a folder.",
            display_path(&dest).display()
        ));
    }
    let mut created = Vec::new();
    let mut errors = Vec::new();
    for source in sources {
        match import_one(project, &folder, &dest, source, new_name, replace) {
            Ok(relative) => created.push(relative),
            Err(error) => errors.push(error),
        }
    }
    if errors.is_empty() {
        return Ok(created);
    }
    if created.is_empty() {
        return Err(errors.join("\n"));
    }
    Err(format!(
        "{}\n{}",
        errors.join("\n"),
        copied_count(created.len())
    ))
}

fn copied_count(count: usize) -> String {
    if count == 1 {
        "Copied 1 item.".into()
    } else {
        format!("Copied {count} items.")
    }
}

fn import_one(
    project: &Path,
    folder: &str,
    dest: &Path,
    source: &str,
    new_name: Option<&str>,
    replace: bool,
) -> Result<String, String> {
    let source_path = PathBuf::from(source.trim());
    if source_path.as_os_str().is_empty() || !source_path.exists() {
        return Err(format!("Could not find {}.", source_path.display()));
    }
    let source_canon = source_path.canonicalize().map_err(|error| {
        format!(
            "Could not open {}: {error}",
            display_path(&source_path).display()
        )
    })?;
    if is_same_path(&source_canon, dest) || is_strict_child(&source_canon, dest) {
        return Err(format!(
            "Cannot copy {} into itself.",
            display_path(&source_canon).display()
        ));
    }
    let name = source_path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Cannot copy {}.", source_path.display()))?;
    let name = new_name.unwrap_or(&name);
    if name.contains(['/', '\\']) || name == "." || name == ".." {
        return Err("Invalid destination name.".into());
    }
    let relative = if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    };
    let relative = check_name(&relative)?;
    let target = resolve(project, &relative)?;
    let requested = dest.join(name);
    if replace {
        check_replacement(&source_canon, &target, &requested)?;
        if !is_same_path(&source_canon, &target) {
            atomic_write_from(&target, |file| {
                std::io::copy(&mut fs::File::open(&source_canon)?, file)?;
                Ok(())
            })?;
        }
        return Ok(relative);
    }
    if target.exists() || requested.is_symlink() {
        return Err(format!(
            "{} already exists.",
            display_path(&target).display()
        ));
    }
    let mut seen = HashSet::new();
    copy_tree(&source_canon, &target, &mut seen)?;
    Ok(relative)
}

/// Copies a folder and everything in it. Symlinked folders that loop are copied once.
pub(crate) fn copy_folder(source: &Path, target: &Path) -> Result<(), String> {
    let mut seen = HashSet::new();
    copy_tree(source, target, &mut seen)
}

fn copy_tree(source: &Path, target: &Path, seen: &mut HashSet<PathBuf>) -> Result<(), String> {
    let meta = fs::metadata(source)
        .map_err(|error| format!("Could not open {}: {error}", display_path(source).display()))?;
    if meta.is_dir() {
        let canonical = source.canonicalize().map_err(|error| {
            format!("Could not open {}: {error}", display_path(source).display())
        })?;
        if !seen.insert(canonical) {
            return Ok(());
        }
        fs::create_dir_all(target).map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(target).display()
            )
        })?;
        let read = fs::read_dir(source).map_err(|error| {
            format!("Could not read {}: {error}", display_path(source).display())
        })?;
        for item in read {
            let item = item.map_err(|error| {
                format!("Could not read {}: {error}", display_path(source).display())
            })?;
            copy_tree(&item.path(), &target.join(item.file_name()), seen)?;
        }
        return Ok(());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Could not create {}: {error}",
                display_path(parent).display()
            )
        })?;
    }
    fs::copy(source, target).map(|_| ()).map_err(|error| {
        format!(
            "Could not copy {} to {}: {error}",
            display_path(source).display(),
            display_path(target).display()
        )
    })
}

pub fn delete_path(project: &Path, relative: &str) -> Result<(), String> {
    let root = project_root(project)?;
    let path = resolve(project, relative)?;
    if is_same_path(&root, &path) {
        return Err("The project folder cannot be deleted here.".into());
    }
    if !path.exists() {
        return Ok(());
    }
    let shown = display_path(&path);
    trash::delete(&shown).map_err(|error| {
        format!(
            "Could not move {} to the Recycle Bin: {error}",
            shown.display()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::{
        create_file, create_folder, decode, delete_path, detect_eol, encode, import_paths,
        project_file, read_approval_script, read_text_file, rename_path, rename_with_imports, resolve,
        write_text_file, ImportUpdate,
    };
    use std::fs;
    use std::path::PathBuf;

    fn temp_project(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ce-ade-fs-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn explorer_move_updates_imports_and_rolls_back_on_conflict() {
        let project = temp_project("move-imports");
        let before = "import './item';\r\n";
        let after = "import './sub/item';\r\n";
        let original = encode(before, "utf-8-bom", "crlf");
        fs::write(project.join("main.ts"), &original).unwrap();
        fs::write(project.join("item.ts"), "export {};").unwrap();
        let update = || ImportUpdate {
            path: "main.ts".into(),
            before: before.into(),
            after: after.into(),
        };
        let stale = ImportUpdate {
            path: "item.ts".into(),
            before: "stale".into(),
            after: "edited".into(),
        };
        assert!(rename_with_imports(&project, "item.ts", "main.ts", vec![update()]).is_err());
        assert_eq!(fs::read(project.join("main.ts")).unwrap(), original);
        assert!(rename_with_imports(&project, "item.ts", "sub/item.ts", vec![update(), stale]).is_err());
        assert_eq!(fs::read(project.join("main.ts")).unwrap(), original);
        assert!(project.join("item.ts").exists());
        rename_with_imports(&project, "item.ts", "sub/item.ts", vec![update()]).unwrap();
        assert_eq!(fs::read(project.join("main.ts")).unwrap(), encode(after, "utf-8-bom", "crlf"));
        assert!(project.join("sub/item.ts").exists());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_plain_folder_can_open_a_file() {
        let project = temp_project("plain");
        fs::write(project.join("notes.pdf"), b"%PDF-1.4").unwrap();
        let path = project_file(&project, "notes.pdf").unwrap();
        assert!(path.ends_with("notes.pdf"));
        assert!(!path.to_string_lossy().starts_with(r"\\?\"));
        assert!(project_file(&project, "../notes.pdf").is_err());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn paths_outside_the_project_are_refused() {
        let project = temp_project("guard");
        assert!(resolve(&project, "../escape.txt").is_err());
        assert!(resolve(&project, "C:/Windows/win.ini").is_err());
        assert!(resolve(&project, "/etc/passwd").is_err());
        assert!(resolve(&project, "a/../../b").is_err());
        assert!(resolve(&project, "src/new/file.ts").is_ok());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn writes_keep_the_bom_and_line_endings() {
        let project = temp_project("bom");
        fs::write(project.join("a.txt"), b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
        let file = read_text_file(&project, "a.txt").unwrap();
        assert_eq!(file.encoding, "utf-8-bom");
        assert_eq!(file.eol, "crlf");
        assert_eq!(file.text, "one\r\ntwo\r\n");
        let saved = write_text_file(
            &project,
            "a.txt",
            "one\nthree\n",
            &file.encoding,
            &file.eol,
            Some(file.mtime_ms),
        )
        .unwrap();
        assert!(!saved.conflict);
        assert_eq!(
            fs::read(project.join("a.txt")).unwrap(),
            b"\xEF\xBB\xBFone\r\nthree\r\n"
        );
        let leftovers: Vec<_> = fs::read_dir(&project)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_stale_mtime_is_a_conflict() {
        let project = temp_project("conflict");
        fs::write(project.join("b.txt"), b"first").unwrap();
        let file = read_text_file(&project, "b.txt").unwrap();
        let result = write_text_file(
            &project,
            "b.txt",
            "second",
            "utf-8",
            "lf",
            Some(file.mtime_ms + 5000),
        )
        .unwrap();
        assert!(result.conflict);
        assert_eq!(fs::read_to_string(project.join("b.txt")).unwrap(), "first");
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn binary_and_large_files_are_flagged() {
        assert!(decode(b"abc\0def").is_none());
        assert_eq!(decode(b"plain").unwrap().1, "utf-8");
        assert_eq!(decode(&[0x63, 0x61, 0x66, 0xE9]).unwrap().1, "windows-1252");
        assert_eq!(decode(&[0xFF, 0xFE, b'h', 0, b'i', 0]).unwrap().0, "hi");
        assert_eq!(detect_eol("a\nb\n"), "lf");
        assert_eq!(detect_eol("a\r\nb\r\n"), "crlf");
        assert_eq!(
            encode("a\nb", "utf-16le", "lf"),
            vec![0xFF, 0xFE, b'a', 0, b'\n', 0, b'b', 0]
        );
    }

    #[test]
    fn create_rename_and_delete_stay_inside() {
        let project = temp_project("crud");
        create_folder(&project, "src").unwrap();
        create_file(&project, "src/main.rs").unwrap();
        assert!(create_file(&project, "src/main.rs").is_err());
        assert!(create_file(&project, "bad?.txt").is_err());
        rename_path(&project, "src/main.rs", "src/lib.rs").unwrap();
        assert!(project.join("src/lib.rs").is_file());
        assert!(rename_path(&project, "src", "src/inner").is_err());
        assert!(delete_path(&project, "").is_err());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn explorer_conflicts_require_explicit_replacement() {
        let project = temp_project("explorer-conflicts");
        create_folder(&project, "dest").unwrap();
        fs::write(project.join("note.txt"), b"new").unwrap();
        fs::write(project.join("dest/note.txt"), b"old").unwrap();
        let sources = [project.join("note.txt").to_string_lossy().into_owned()];
        let copy = |name, replace| {
            super::import_explorer_paths(&project, "dest", &sources, name, replace)
        };
        assert!(copy(None, false).is_err());
        assert!(copy(Some("../escape"), false).is_err());
        assert_eq!(copy(Some("note - Copy.txt"), false).unwrap(), ["dest/note - Copy.txt"]);
        assert_eq!(fs::read(project.join("dest/note.txt")).unwrap(), b"old");
        copy(None, true).unwrap();
        assert_eq!(fs::read(project.join("dest/note.txt")).unwrap(), b"new");
        assert!(super::rename_explorer_path(&project, "note.txt", "dest", vec![], true).is_err());
        fs::write(project.join("note.txt"), b"moved").unwrap();
        super::rename_explorer_path(&project, "note.txt", "dest/note.txt", vec![], true).unwrap();
        assert!(!project.join("note.txt").exists());
        assert_eq!(fs::read(project.join("dest/note.txt")).unwrap(), b"moved");
        let _ = fs::remove_dir_all(project);
    }

    #[test]
    fn markdown_drops_reference_project_files_and_reserve_external_copies() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("work");
        let local = project.join("logo.png");
        let external = temp.path().join("logo.png");
        fs::create_dir_all(project.join("docs")).unwrap();
        fs::write(&local, b"project").unwrap();
        fs::write(&external, b"external").unwrap();
        let dropped = |source: &std::path::Path| super::markdown_drop_path(&project, "docs/readme.md", source);
        assert_eq!(dropped(&local).unwrap(), "logo.png");
        assert!(dropped(temp.path()).is_err());
        assert!(dropped(&temp.path().join("missing")).is_err());
        assert!(super::markdown_drop_path(&project, "../escape.md", &external).is_err());
        assert!(!project.join("docs/assets").exists());
        let first = dropped(&external).unwrap();
        assert_eq!(first, "docs/assets/logo.png");
        fs::write(&external, b"changed").unwrap();
        let next = dropped(&external).unwrap();
        assert_eq!(next, "docs/assets/logo (1).png");
        assert_eq!(fs::read(project.join(first)).unwrap(), b"external");
        assert_eq!(fs::read(project.join(next)).unwrap(), b"changed");
        assert_eq!(fs::read(local).unwrap(), b"project");
        assert_eq!(fs::read(external).unwrap(), b"changed");
    }

    #[test]
    fn import_copies_into_a_folder_and_refuses_collisions() {
        let project = temp_project("import");
        let outside = temp_project("import-src");
        fs::write(outside.join("note.txt"), b"hello").unwrap();
        fs::create_dir(outside.join("pack")).unwrap();
        fs::write(outside.join("pack").join("a.txt"), b"a").unwrap();
        create_folder(&project, "src").unwrap();
        let created = import_paths(
            &project,
            "src",
            &[
                outside.join("note.txt").to_string_lossy().into_owned(),
                outside.join("pack").to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
        assert_eq!(created, vec!["src/note.txt", "src/pack"]);
        assert_eq!(
            fs::read_to_string(project.join("src").join("note.txt")).unwrap(),
            "hello"
        );
        assert_eq!(
            fs::read_to_string(project.join("src").join("pack").join("a.txt")).unwrap(),
            "a"
        );
        assert!(
            import_paths(
                &project,
                "",
                &[outside.join("note.txt").to_string_lossy().into_owned()]
            )
            .is_ok()
        );
        assert!(
            import_paths(
                &project,
                "src",
                &[outside.join("note.txt").to_string_lossy().into_owned()]
            )
            .is_err()
        );
        assert!(
            import_paths(
                &project,
                "src",
                &[project.join("src").to_string_lossy().into_owned()]
            )
            .is_err()
        );
        assert!(outside.join("note.txt").is_file());
        let _ = fs::remove_dir_all(&project);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn approval_script_reads_an_absolute_script_and_refuses_other_paths() {
        let folder = temp_project("approval-script");
        let script = folder.join("setup.ps1");
        fs::write(&script, "Write-Output 'ok'\n").unwrap();
        fs::write(folder.join("notes.txt"), "secret").unwrap();
        let file = read_approval_script(&script.to_string_lossy()).unwrap();
        assert_eq!(file.text, "Write-Output 'ok'\n");
        assert!(read_approval_script("setup.ps1").is_err());
        assert!(read_approval_script(&folder.join("notes.txt").to_string_lossy()).is_err());
        assert!(read_approval_script(&folder.join("missing.ps1").to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(&folder);
    }
}
