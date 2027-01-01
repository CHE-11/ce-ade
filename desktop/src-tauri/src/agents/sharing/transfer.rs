//! Files on their way between two computers. Pieces of an upload wait outside every workspace, and
//! only a complete file with the right checksum is placed in one.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::io::{Seek, SeekFrom};

/// Encoded and encrypted, a piece of this size still fits well into one frame.
const PIECE: u64 = 256 * 1024;
const LIMIT: u64 = 256 * 1024 * 1024;
const WAITING: u64 = 512 * 1024 * 1024;
const FILES: usize = 64;
/// A queued message can use its pictures this long after they arrived.
const STALE: Duration = Duration::from_secs(24 * 60 * 60);
const IMAGE: u64 = 20 * 1024 * 1024;
const LOST: &str = "The upload is incomplete. Send the file again.";

/// One folder per device, so no device can name another one's upload.
fn folder(directory: &Path, device: &str) -> PathBuf {
    directory.join("uploads").join(format!("{:x}", Sha256::digest(device))[..24].to_owned())
}

/// Each piece names its own position, so a repeated piece changes nothing.
pub(super) fn stage(directory: &Path, device: &str, upload: Uuid, offset: u64, data: &str) -> Result<Value, String> {
    let bytes = STANDARD.decode(data).map_err(|_| LOST)?;
    let end = offset.checked_add(bytes.len() as u64).ok_or(LOST)?;
    if bytes.len() as u64 > PIECE || end > LIMIT { return Err("Choose files up to 256 MB.".into()); }
    let failed = |error: std::io::Error| format!("The other computer could not store the upload: {error}");
    let folder = folder(directory, device);
    fs::create_dir_all(&folder).map_err(failed)?;
    let path = folder.join(format!("{upload}.part"));
    let (mut waiting, mut files) = (end, 1);
    for entry in fs::read_dir(&folder).map_err(failed)?.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if entry.path() == path { continue; }
        if meta.modified().ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > STALE) {
            let _ = fs::remove_file(entry.path());
            continue;
        }
        waiting += meta.len();
        files += 1;
    }
    if waiting > WAITING || files > FILES { return Err("Too many unfinished uploads. Try again later.".into()); }
    let mut file = fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(failed)?;
    file.seek(SeekFrom::Start(offset)).and_then(|_| file.write_all(&bytes)).map_err(failed)?;
    Ok(json!({}))
}

fn staged(directory: &Path, device: &str, upload: Uuid) -> PathBuf {
    folder(directory, device).join(format!("{upload}.part"))
}

/// Also clears up after an upload that was cancelled.
pub(super) fn discard(directory: &Path, device: &str, upload: Uuid) {
    let _ = fs::remove_file(staged(directory, device, upload));
}

fn copy_checked(from: &Path, to: &mut fs::File, size: u64, sha256: &str) -> Result<(), String> {
    let mut source = fs::File::open(from).map_err(|_| LOST)?;
    let (mut hash, mut copied, mut buffer) = (Sha256::new(), 0, vec![0; 128 * 1024]);
    loop {
        let count = source.read(&mut buffer).map_err(|_| LOST)?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
        to.write_all(&buffer[..count]).map_err(|error| format!("Could not save the file: {error}"))?;
        copied += count as u64;
    }
    if copied != size || format!("{:x}", hash.finalize()) != sha256 { return Err(LOST.into()); }
    to.sync_all().map_err(|error| format!("Could not save the file: {error}"))
}

/// Puts a complete upload into the workspace. Nobody ever sees half of the file there.
#[allow(clippy::too_many_arguments)]
pub(super) fn place(directory: &Path, device: &str, upload: Uuid, root: &Path, path: &str, size: u64, sha256: &str, replace: bool) -> Result<Value, String> {
    let source = staged(directory, device, upload);
    let target = files::destination(root, path, replace)?;
    let temp = target.with_file_name(format!(".ce-ade-{}.tmp", Uuid::new_v4()));
    // An empty file has no pieces.
    if size == 0 && !source.exists() {
        fs::create_dir_all(folder(directory, device)).and_then(|_| fs::File::create(&source)).map_err(|_| LOST)?;
    }
    let mut output = fs::File::create_new(&temp).map_err(|error| format!("Could not save the file: {error}"))?;
    let result = copy_checked(&source, &mut output, size, sha256).and_then(|_| {
        drop(output);
        files::settle(root, path, &temp, replace)
    });
    let _ = fs::remove_file(&temp);
    result?;
    discard(directory, device, upload);
    Ok(json!({}))
}

/// One piece of a file. `revision` tells the other computer when the file changed in between.
pub(super) fn download(root: &Path, path: &str, offset: u64) -> Result<Value, String> {
    const UNREADABLE: &str = "File unavailable or protected.";
    let full = files::resolve(root, path, false)?;
    let mut file = fs::File::open(&full).map_err(|_| UNREADABLE)?;
    let meta = file.metadata().map_err(|_| UNREADABLE)?;
    if !meta.is_file() { return Err("Choose a file.".into()); }
    if meta.len() > LIMIT { return Err("Files over 256 MB cannot be downloaded.".into()); }
    file.seek(SeekFrom::Start(offset)).map_err(|_| UNREADABLE)?;
    let mut bytes = Vec::new();
    file.take(PIECE).read_to_end(&mut bytes).map_err(|_| UNREADABLE)?;
    let revision = Sha256::digest(format!("{:?}:{:?}:{}", meta.created().ok(), meta.modified().ok(), meta.len()));
    Ok(json!({"data":STANDARD.encode(bytes), "size":meta.len(), "revision":format!("{revision:x}")}))
}

fn image_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// The pictures of a message, as providers take them. The content decides the type, not the device.
pub(super) fn images(directory: &Path, device: &str, uploads: &[Uuid]) -> Result<Vec<Value>, String> {
    if uploads.len() > 10 { return Err("Attach up to 10 images.".into()); }
    uploads.iter().map(|upload| {
        let path = staged(directory, device, *upload);
        let size = fs::metadata(&path).map_err(|_| "An attached image is missing. Attach it again.")?.len();
        if size > IMAGE { return Err("Choose images up to 20 MB.".to_owned()); }
        let bytes = fs::read(path).map_err(|_| "An attached image is missing. Attach it again.")?;
        let mime = image_type(&bytes).ok_or("Attach PNG, JPEG, GIF or WebP images.")?;
        Ok(json!({"data":STANDARD.encode(bytes), "mimeType":mime}))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_upload_is_placed_only_when_it_is_complete() {
        let (home, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let root = crate::files::display_path(&work.path().canonicalize().unwrap());
        let home = home.path();
        let bytes: Vec<u8> = (0..300_000u32).map(|n| n as u8).collect();
        let sha = format!("{:x}", Sha256::digest(&bytes));
        let upload = Uuid::new_v4();
        let piece = |offset: usize, end: usize| stage(home, "phone", upload, offset as u64, &STANDARD.encode(&bytes[offset..end]));
        let put = |device: &str, path: &str, replace| place(home, device, upload, &root, path, bytes.len() as u64, &sha, replace);
        // Pieces can arrive in any order and more than once.
        piece(200_000, 300_000).unwrap();
        assert!(put("phone", "data.bin", false).is_err(), "the first piece is missing");
        piece(0, 200_000).unwrap();
        piece(0, 200_000).unwrap();
        assert!(put("other", "data.bin", false).is_err(), "another device cannot use it");
        for path in ["../data.bin", ".env", ".git/hooks/post-commit", "node_modules/data.bin"] {
            assert!(put("phone", path, false).is_err(), "{path}");
        }
        put("phone", "new/folder/data.bin", false).unwrap();
        assert_eq!(fs::read(root.join("new/folder/data.bin")).unwrap(), bytes);
        assert!(put("phone", "again.bin", false).is_err(), "an upload is used once");

        piece(0, 200_000).unwrap();
        piece(200_000, 300_000).unwrap();
        fs::write(root.join("old.bin"), "old").unwrap();
        assert!(put("phone", "old.bin", false).is_err());
        assert_eq!(fs::read(root.join("old.bin")).unwrap(), b"old");
        put("phone", "old.bin", true).unwrap();
        assert_eq!(fs::read(root.join("old.bin")).unwrap(), bytes);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2, "no temporary file stays behind");

        let empty = format!("{:x}", Sha256::digest([]));
        place(home, "phone", Uuid::new_v4(), &root, "empty", 0, &empty, false).unwrap();
        assert!(stage(home, "phone", upload, LIMIT, &STANDARD.encode("x")).is_err());
        assert!(stage(home, "phone", upload, u64::MAX, &STANDARD.encode("x")).is_err());

        let first = download(&root, "old.bin", 0).unwrap();
        let second = download(&root, "old.bin", PIECE).unwrap();
        assert_eq!((first["size"].as_u64(), &first["revision"]), (Some(300_000), &second["revision"]));
        let read = |piece: &Value| STANDARD.decode(piece["data"].as_str().unwrap()).unwrap();
        assert_eq!([read(&first), read(&second)].concat(), bytes);
        fs::write(root.join(".env"), "SECRET=1").unwrap();
        assert!(download(&root, ".env", 0).is_err());

        assert!(images(home, "phone", &[upload]).is_err());
        stage(home, "phone", upload, 0, &STANDARD.encode(b"\x89PNG\r\n\x1a\n")).unwrap();
        assert_eq!(images(home, "phone", &[upload]).unwrap()[0]["mimeType"], "image/png");
        assert!(images(home, "other", &[upload]).is_err());
    }
}
