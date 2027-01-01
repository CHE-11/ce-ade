//! Standalone so cleaning never needs to build the app or its dependencies.
use std::fs::{self, File, Metadata, TryLockError};
use std::io::{self, ErrorKind};
use std::path::Path;
use std::time::{Duration, SystemTime};

#[cfg(test)]
mod tests;

const DAY: Duration = Duration::from_secs(86400);
const STAMP: &str = ".ce-ade-cache-maintenance";
const PROFILES: &[&[&str]] = &[
    &["debug"],
    &["release"],
    &["provider-gate", "debug"],
    &["agent-cli-test", "debug"],
];

#[derive(Debug, PartialEq)]
enum Outcome {
    Busy,
    NotDue,
    Cleaned(usize, usize),
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Include junctions and other reparse points.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn metadata(path: &Path) -> io::Result<Option<Metadata>> {
    match path.symlink_metadata() {
        Ok(meta) if linked(&meta) => Err(io::Error::other(format!(
            "Refusing linked cache path {}",
            path.display()
        ))),
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

// Check every component before descending, including the target directory itself.
fn directory(path: &Path) -> io::Result<bool> {
    Ok(metadata(path)?.is_some_and(|m| m.is_dir()))
}

fn eligible(path: &Path, cutoff: Option<SystemTime>) -> io::Result<bool> {
    let meta = path.symlink_metadata()?;
    if linked(&meta) || cutoff.is_some_and(|t| !matches!(meta.modified(), Ok(m) if m <= t)) {
        return Ok(false);
    }
    if meta.is_dir() {
        for child in fs::read_dir(path)? {
            if !eligible(&child?.path(), cutoff)? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn clean_children(
    parent: &Path,
    incremental: bool,
    cutoff: Option<SystemTime>,
) -> io::Result<usize> {
    if !directory(parent)? {
        return Ok(0);
    }
    let mut count = 0;
    for child in fs::read_dir(parent)? {
        let child = child?;
        let name = child.file_name();
        let Some(name) = name.to_str() else { continue };
        let matches = if incremental {
            name.rsplit_once('-').is_some_and(|(krate, hash)| {
                !krate.is_empty()
                    && hash.len() == 13
                    && hash.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        } else {
            name.starts_with(".tmp") && name.ends_with(".temp-archive")
        };
        if matches && child.file_type()?.is_dir() && eligible(&child.path(), cutoff)? {
            fs::remove_dir_all(child.path())?;
            count += 1;
        }
    }
    Ok(count)
}

fn maintain(root: &Path, automatic: bool, now: SystemTime) -> io::Result<Outcome> {
    let target = root.join("target");
    if !directory(root)? || !directory(&target)? {
        return Ok(Outcome::Cleaned(0, 0));
    }
    let mut profiles = Vec::new();
    let mut locks = Vec::new();
    // Cargo uses separate build/artifact locks on newer toolchains. Hold every
    // available lock through deletion. Never wait behind a build or another sweep.
    'profile: for parts in PROFILES {
        let mut dir = target.clone();
        for part in *parts {
            dir.push(part);
            if !directory(&dir)? {
                continue 'profile;
            }
        }
        let before = locks.len();
        for name in [".cargo-build-lock", ".cargo-artifact-lock", ".cargo-lock"] {
            let path = dir.join(name);
            if metadata(&path)?.is_none() {
                continue;
            }
            let file = File::options().read(true).write(true).open(path)?;
            match file.try_lock() {
                Ok(()) => locks.push(file),
                Err(TryLockError::WouldBlock) => return Ok(Outcome::Busy),
                Err(TryLockError::Error(e)) => return Err(e),
            }
        }
        if locks.len() > before {
            profiles.push(dir);
        }
    }

    let stamp = target.join(STAMP);
    if automatic && let Some(meta) = metadata(&stamp)? {
        let elapsed = now.duration_since(meta.modified()?);
        if elapsed.is_ok_and(|age| age < DAY) {
            return Ok(Outcome::NotDue);
        }
    }
    let cutoff = automatic.then(|| now - DAY * 7);
    let (mut caches, mut archives) = (0, 0);
    for profile in &profiles {
        caches += clean_children(&profile.join("incremental"), true, cutoff)?;
        archives += clean_children(&profile.join("deps"), false, cutoff)?;
    }
    if automatic && !profiles.is_empty() {
        File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(stamp)?
            .set_modified(now)?;
    }
    Ok(Outcome::Cleaned(caches, archives))
}

fn main() -> io::Result<()> {
    let automatic = match std::env::args().nth(1).as_deref() {
        Some("auto") => true,
        Some("quick") => false,
        _ => return Err(io::Error::other("Expected quick or auto")),
    };
    // A copied checkout can contain a helper built in a different project.
    // Only operate relative to the task's current working directory.
    let workspace = std::env::current_dir()?;
    if !workspace
        .join("scripts/cache-maintenance/Cargo.toml")
        .is_file()
    {
        return Err(io::Error::other(
            "Run cache maintenance from the project root",
        ));
    }
    let root = workspace.join("desktop/src-tauri");
    match maintain(&root, automatic, SystemTime::now())? {
        Outcome::NotDue => {}
        Outcome::Busy if automatic => println!("Cargo is busy. Will retry later."),
        Outcome::Busy => {
            return Err(io::Error::other(
                "Cargo is busy. Retry Quick Clean when idle.",
            ));
        }
        Outcome::Cleaned(caches, archives) => println!(
            "Removed {caches} incremental caches and {archives} temporary archives. Kept compiled dependencies."
        ),
    }
    Ok(())
}
