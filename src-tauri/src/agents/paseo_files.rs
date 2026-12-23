//! Windows host for individual, host-selected text files. Never accept a
//! provider-supplied absolute path. Unsupported volumes fail closed.
#![cfg(windows)]
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
};

type Handle = *mut c_void;
const REPARSE: u32 = 0x400;
const OPEN_REPARSE: u32 = 0x00200000;
const DIRECTORY: u32 = 0x02000000;
const LIMIT: u64 = 65536;

#[link(name = "KtmW32")]
unsafe extern "system" {
    fn CreateTransaction(
        sa: Handle,
        guid: Handle,
        options: u32,
        isolation: u32,
        flags: u32,
        timeout: u32,
        description: *const u16,
    ) -> Handle;
    fn CommitTransaction(transaction: Handle) -> i32;
}
#[link(name = "Kernel32")]
unsafe extern "system" {
    fn CreateFileTransactedW(
        path: *const u16,
        access: u32,
        share: u32,
        sa: Handle,
        disposition: u32,
        flags: u32,
        template: Handle,
        transaction: Handle,
        version: Handle,
        extended: Handle,
    ) -> Handle;
    fn GetFileInformationByHandle(file: Handle, info: *mut [u32; 13]) -> i32;
}

fn check(ok: bool) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}

#[derive(Debug, Eq, PartialEq)]
struct Identity(u32, u32, u32);

fn identity(file: &File, directory: bool) -> io::Result<Identity> {
    let meta = file.metadata()?;
    check(
        meta.file_attributes() & REPARSE == 0
            && if directory {
                meta.is_dir()
            } else {
                meta.is_file() && meta.len() <= LIMIT
            },
    )?;
    file_identity(file, directory)
}

fn file_identity(file: &File, directory: bool) -> io::Result<Identity> {
    // BY_HANDLE_FILE_INFORMATION consists of 13 DWORDs (including three FILETIMEs).
    let mut info = [0u32; 13];
    // SAFETY: file lives through the call and info has the required size and alignment.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    check((directory || info[10] == 1) && (info[11] != 0 || info[12] != 0))?;
    Ok(Identity(info[7], info[11], info[12]))
}

// Settings can be larger than a tool snapshot. Inspect metadata only.
// FILE_READ_ATTRIBUTES alone cannot exclude a concurrent Windows writer.
#[derive(PartialEq, Eq)]
pub(super) struct PolicyVersion(Identity, u64, u64);

pub(super) fn policy_version(path: &Path, pin: bool) -> io::Result<Option<(PolicyVersion, File)>> {
    let mut options = OpenOptions::new();
    if pin {
        options.read(true).share_mode(1); // FILE_SHARE_READ
    } else {
        options.access_mode(0x80); // FILE_READ_ATTRIBUTES
    }
    let file = match options.custom_flags(OPEN_REPARSE).open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    let meta = file.metadata()?;
    check(meta.is_file() && meta.file_attributes() & REPARSE == 0)?;
    let version = PolicyVersion(
        file_identity(&file, false)?,
        meta.last_write_time(),
        meta.len(),
    );
    Ok(Some((version, file)))
}

pub(super) struct Target {
    path: PathBuf,
    // Disallow rename, deletion and changes to directory reparse data.
    _parents: Vec<File>,
}

impl Target {
    pub(super) fn resolve(root: &Path, relative: &str) -> io::Result<Self> {
        check(
            root.is_absolute()
                && matches!(root.components().next(),
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))),
        )?;
        for name in relative.split('/') {
            let stem = name
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase();
            check(
                !name.is_empty()
                    && !name.starts_with('.')
                    && !name.ends_with([' ', '.'])
                    && name
                        .chars()
                        .all(|c| c.is_alphanumeric() || "_. -".contains(c))
                    && !matches!(stem.as_str(), "NUL" | "AUX" | "PRN" | "CON")
                    && !((stem.starts_with("COM") || stem.starts_with("LPT"))
                        && stem.chars().count() == 4),
            )?;
        }
        let path = root.join(relative);
        let mut parents = Vec::new();
        let mut cursor = PathBuf::new();
        for part in path.parent().unwrap().components() {
            cursor.push(part);
            if matches!(part, Component::Prefix(_) | Component::RootDir) {
                continue;
            }
            check(matches!(part, Component::Normal(_)))?;
            let handle = OpenOptions::new()
                .read(true)
                .share_mode(1)
                .custom_flags(DIRECTORY | OPEN_REPARSE)
                .open(&cursor)?;
            identity(&handle, true)?;
            parents.push(handle);
        }
        check(!parents.is_empty())?;
        Ok(Self {
            path,
            _parents: parents,
        })
    }

    pub(super) fn snapshot(&self) -> io::Result<Snapshot> {
        let file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(OPEN_REPARSE)
            .open(&self.path)?;
        read(&file)
    }

    // None authorizes exclusive creation only. The transaction owns both the
    // comparison and the write. No ordinary rename fallback on unsupported hosts.
    pub(super) fn commit(
        self,
        expected: Option<&Snapshot>,
        text: &str,
        current: impl Fn() -> bool,
    ) -> io::Result<()> {
        check(text.len() <= LIMIT as usize && !text.contains('\0') && current())?;
        let path: Vec<_> = self.path.as_os_str().encode_wide().chain([0]).collect();
        check(!path[..path.len() - 1].contains(&0))?;
        // SAFETY: optional arguments are null. Closing an uncommitted transaction rolls it back.
        let raw =
            unsafe { CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 5000, std::ptr::null()) };
        if raw as isize == -1 || raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let transaction = unsafe { OwnedHandle::from_raw_handle(raw) };
        // SAFETY: path is terminated and transaction remains live until after file close.
        let raw = unsafe {
            CreateFileTransactedW(
                path.as_ptr(),
                0xc0000000,
                0,
                null_mut(),
                if expected.is_some() { 3 } else { 1 },
                OPEN_REPARSE,
                null_mut(),
                transaction.as_raw_handle(),
                null_mut(),
                null_mut(),
            )
        };
        if raw as isize == -1 || raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut file = unsafe { File::from_raw_handle(raw) };
        if let Some(before) = expected {
            check(&read(&file)? == before)?;
        } else {
            identity(&file, false)?;
        }
        file.rewind()?;
        file.write_all(text.as_bytes())?;
        file.set_len(text.len() as u64)?;
        drop(file);
        check(current())?;
        // SAFETY: the transaction is still owned and all transactional files are closed.
        if unsafe { CommitTransaction(transaction.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Snapshot {
    id: Identity,
    pub(super) text: String,
}

fn read(file: &File) -> io::Result<Snapshot> {
    let id = identity(file, false)?;
    let mut text = String::new();
    file.take(LIMIT + 1).read_to_string(&mut text)?;
    check(text.len() <= LIMIT as usize && !text.contains('\0'))?;
    Ok(Snapshot { id, text })
}
