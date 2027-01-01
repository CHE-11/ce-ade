//! The Controller's side of a transfer with a paired computer. The window moves the pieces. This
//! reads local files for an upload and stores a download, which appears only once it is complete.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const PIECE: u64 = 256 * 1024;
const FILES: usize = 2000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFile {
    source: String,
    /// Starts with the name of the chosen file or folder.
    path: String,
    folder: bool,
    size: u64,
}

#[derive(Serialize)]
pub struct LocalFiles {
    files: Vec<LocalFile>,
    /// Links and names that the other computer refuses, such as .env and node_modules.
    skipped: usize,
}

fn collect(source: &Path, path: String, found: &mut LocalFiles) -> Result<(), String> {
    let travels = crate::agents::sharing::travels(&path);
    let meta = source.symlink_metadata().map_err(|error| format!("{}: {error}", source.display()))?;
    if !travels || !(meta.is_file() || meta.is_dir()) {
        found.skipped += 1;
        return Ok(());
    }
    if found.files.len() >= FILES {
        return Err(format!("Choose up to {FILES} files at a time."));
    }
    found.files.push(LocalFile { source: source.to_string_lossy().into_owned(), path: path.clone(), folder: meta.is_dir(), size: if meta.is_dir() { 0 } else { meta.len() } });
    if meta.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(source).map_err(|error| format!("{}: {error}", source.display()))?.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            match entry.file_name().to_str() {
                Some(name) => collect(&entry.path(), format!("{path}/{name}"), found)?,
                None => found.skipped += 1,
            }
        }
    }
    Ok(())
}

fn scan(paths: &[String]) -> Result<LocalFiles, String> {
    let mut found = LocalFiles { files: Vec::new(), skipped: 0 };
    for path in paths.iter().map(Path::new) {
        let name = path.file_name().and_then(|name| name.to_str()).filter(|_| path.is_absolute()).ok_or("Choose a file or folder.")?;
        collect(path, name.to_owned(), &mut found)?;
    }
    Ok(found)
}

fn digest(path: &Path) -> Result<String, String> {
    let failed = |error: std::io::Error| format!("Could not read {}: {error}", path.display());
    let (mut file, mut hash, mut buffer) = (fs::File::open(path).map_err(failed)?, Sha256::new(), vec![0; 128 * 1024]);
    loop {
        match file.read(&mut buffer).map_err(failed)? {
            0 => return Ok(format!("{:x}", hash.finalize())),
            count => hash.update(&buffer[..count]),
        }
    }
}

fn read(path: &Path, offset: u64) -> Result<String, String> {
    let failed = |error: std::io::Error| format!("Could not read {}: {error}", path.display());
    let mut file = fs::File::open(path).map_err(failed)?;
    file.seek(SeekFrom::Start(offset)).map_err(failed)?;
    let mut bytes = Vec::new();
    file.take(PIECE).read_to_end(&mut bytes).map_err(failed)?;
    Ok(STANDARD.encode(bytes))
}

fn part(folder: &Path, id: Uuid) -> Result<PathBuf, String> {
    if !folder.is_absolute() || !folder.is_dir() { return Err("The download folder is unavailable.".into()); }
    Ok(folder.join(format!(".ce-ade-{id}.part")))
}

fn write(folder: &Path, id: Uuid, offset: u64, data: &str) -> Result<(), String> {
    let bytes = STANDARD.decode(data).map_err(|_| "The download was damaged. Try again.")?;
    let failed = |error: std::io::Error| format!("Could not save the download: {error}");
    let mut file = fs::OpenOptions::new().create(true).truncate(false).write(true).open(part(folder, id)?).map_err(failed)?;
    file.seek(SeekFrom::Start(offset)).and_then(|_| file.write_all(&bytes)).map_err(failed)
}

/// A name that is still free, as browsers choose it: notes.txt, then notes (1).txt.
fn free(folder: &Path, name: &str) -> Result<String, String> {
    if name.contains('/') || !crate::agents::sharing::travels(name) { return Err("This name cannot be saved here.".into()); }
    let (stem, extension) = match name.rfind('.').filter(|at| *at > 0) { Some(at) => name.split_at(at), None => (name, "") };
    (0..1000).map(|n| if n == 0 { name.to_owned() } else { format!("{stem} ({n}){extension}") })
        .find(|name| folder.join(name).symlink_metadata().is_err()).ok_or_else(|| "Choose another folder.".into())
}

/// The path comes from the other computer, so it may not leave the chosen folder.
fn finish(folder: &Path, id: Uuid, path: &str, size: u64) -> Result<(), String> {
    if !crate::agents::sharing::travels(path) { return Err("This name cannot be saved here.".into()); }
    let failed = |error: std::io::Error| format!("Could not save {path}: {error}");
    let (temp, target) = (part(folder, id)?, folder.join(path));
    if size == 0 { fs::File::create(&temp).map_err(failed)?; }
    if fs::metadata(&temp).map_err(failed)?.len() != size { return Err("The download is incomplete. Try again.".into()); }
    fs::create_dir_all(target.parent().unwrap_or(folder)).map_err(failed)?;
    if target.symlink_metadata().is_ok() { return Err(format!("{path} already exists.")); }
    fs::rename(temp, target).map_err(failed)
}

#[tauri::command]
pub async fn transfer_scan(paths: Vec<String>) -> Result<LocalFiles, String> {
    crate::blocking(move || scan(&paths)).await
}

#[tauri::command]
pub async fn transfer_digest(path: PathBuf) -> Result<String, String> {
    crate::blocking(move || digest(&path)).await
}

#[tauri::command]
pub async fn transfer_read(path: PathBuf, offset: u64) -> Result<String, String> {
    crate::blocking(move || read(&path, offset)).await
}

#[tauri::command]
pub async fn transfer_free_name(folder: PathBuf, name: String) -> Result<String, String> {
    crate::blocking(move || free(&folder, &name)).await
}

#[tauri::command]
pub async fn transfer_folder(folder: PathBuf, path: String) -> Result<(), String> {
    crate::blocking(move || {
        if !folder.is_absolute() || !crate::agents::sharing::travels(&path) { return Err("This name cannot be saved here.".into()); }
        fs::create_dir_all(folder.join(&path)).map_err(|error| format!("Could not create {path}: {error}"))
    }).await
}

#[tauri::command]
pub async fn transfer_write(folder: PathBuf, id: Uuid, offset: u64, data: String) -> Result<(), String> {
    crate::blocking(move || write(&folder, id, offset, &data)).await
}

#[tauri::command]
pub async fn transfer_finish(folder: PathBuf, id: Uuid, path: String, size: u64) -> Result<(), String> {
    crate::blocking(move || finish(&folder, id, &path, size)).await
}

#[tauri::command]
pub async fn transfer_discard(folder: PathBuf, id: Uuid) -> Result<(), String> {
    crate::blocking(move || {
        let _ = fs::remove_file(part(&folder, id)?);
        Ok(())
    }).await
}

#[test]
fn a_download_appears_once_it_is_complete() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = Uuid::new_v4();
    write(root, id, 3, &STANDARD.encode("def")).unwrap();
    write(root, id, 0, &STANDARD.encode("abc")).unwrap();
    assert!(finish(root, id, "src/a.txt", 7).is_err());
    for path in ["../a.txt", "/a.txt", "C:/a.txt", "src/../../a.txt", ".env"] {
        assert!(finish(root, id, path, 6).is_err(), "{path}");
    }
    finish(root, id, "src/a.txt", 6).unwrap();
    assert_eq!(fs::read_to_string(root.join("src/a.txt")).unwrap(), "abcdef");
    write(root, id, 0, &STANDARD.encode("new")).unwrap();
    assert!(finish(root, id, "src/a.txt", 3).is_err(), "an existing file stays");
    assert_eq!(free(&root.join("src"), "a.txt").unwrap(), "a (1).txt");

    fs::create_dir(root.join("src/node_modules")).unwrap();
    fs::write(root.join("src/node_modules/x.js"), "x").unwrap();
    fs::write(root.join("src/.env"), "SECRET=1").unwrap();
    let found = scan(&[root.join("src").to_string_lossy().into_owned()]).unwrap();
    assert_eq!(found.files.iter().map(|file| (file.path.as_str(), file.folder, file.size)).collect::<Vec<_>>(), [("src", true, 0), ("src/a.txt", false, 6)]);
    assert_eq!(found.skipped, 2);
    assert_eq!(read(&root.join("src/a.txt"), 4).unwrap(), STANDARD.encode("ef"));
    assert_eq!(digest(&root.join("src/a.txt")).unwrap(), format!("{:x}", Sha256::digest("abcdef")));
}
