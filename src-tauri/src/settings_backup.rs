use std::{fs, io, path::Path, thread, time::Duration};
use time::{OffsetDateTime, PrimitiveDateTime, macros::format_description};

pub fn start(app: tauri::AppHandle) {
    // The dev window shares the installed app's folder. Only the installed
    // app should create and rotate snapshots.
    if cfg!(debug_assertions) {
        return;
    }
    thread::spawn(move || loop {
        // Re-resolve the active folder after switches and retry unavailable drives.
        let result = crate::app_settings::settings_folder(&app).and_then(|folder| {
            snapshot(Path::new(&folder), OffsetDateTime::now_utc()).map_err(|e| e.to_string())
        });
        if let Err(error) = result {
            eprintln!("Could not back up App Config: {error}");
        }
        thread::sleep(Duration::from_secs(60));
    });
}

#[tauri::command]
pub async fn backup_settings_now(app: tauri::AppHandle, settings_folder: String) -> Result<String, String> {
    if cfg!(debug_assertions) {
        return Err("Settings backups are disabled in development builds.".into());
    }
    crate::blocking(move || {
        let active = crate::app_settings::settings_folder(&app)?;
        if active != settings_folder {
            return Err("The settings folder changed. Reopen settings and try again.".into());
        }
        manual_snapshot(Path::new(&active), OffsetDateTime::now_utc()).map_err(|e| e.to_string())
    }).await
}

fn timestamp(now: OffsetDateTime) -> io::Result<String> {
    now.format(format_description!("[year][month][day]_[hour][minute][second]"))
        .map_err(io::Error::other)
}

const HOURLY_MARKER: &str = ".ce-ade-hourly";

fn manual_snapshot(root: &Path, now: OffsetDateTime) -> io::Result<String> {
    if !root.join("ce-ade.json").is_file() {
        return Err(io::Error::other("The settings folder or ce-ade.json is unavailable."));
    }
    // Keep second precision even if another backup just used this name.
    for offset in 0..60 {
        let stamp = timestamp(now + time::Duration::seconds(offset))?;
        match publish(root, &stamp, false) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => return result.map(|_| stamp),
        }
    }
    Err(io::Error::other("Backup names are occupied. Try again in a minute."))
}

fn publish(root: &Path, name: &str, hourly: bool) -> io::Result<()> {
    let backups = root.join(".backups");
    fs::create_dir_all(&backups)?;
    if !backups.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Expected a real .backups directory"));
    }
    let target = backups.join(name);
    if target.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    // Publish only completed trees, even when two app instances share a folder.
    let stage = backups.join(format!(".partial-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage)?;
    let result = copy_contents(root, &stage).and_then(|_| {
        if hourly {
            fs::write(stage.join(HOURLY_MARKER), name)?;
        }
        fs::rename(&stage, &target)
    });
    if let Err(error) = result {
        let _ = fs::remove_dir_all(&stage);
        if target.is_dir() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        return Err(error);
    }
    Ok(())
}

fn snapshot(root: &Path, now: OffsetDateTime) -> io::Result<()> {
    if !root.join("ce-ade.json").is_file() {
        return Ok(());
    }
    let backups = root.join(".backups");
    let legacy = format_description!("ce-ade-[year]-[month]-[day]T[hour]-00Z");
    if backups.join(now.format(legacy).map_err(io::Error::other)?).is_dir() {
        return Ok(());
    }
    // Use the UTC hour boundary so multiple app instances choose the same name.
    let hour = now.replace_time(time::Time::from_hms(now.hour(), 0, 0).unwrap());
    let name = timestamp(hour)?;
    let target = backups.join(&name);
    if target.is_dir() {
        // A manual backup at the hour boundary already covers this hour.
        return Ok(());
    }
    if let Err(error) = publish(root, &name, true) {
        if error.kind() == io::ErrorKind::AlreadyExists {
            return Ok(());
        }
        return Err(error);
    }
    let mut snapshots = Vec::new();
    for entry in fs::read_dir(&backups)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let current = format_description!("[year][month][day]_[hour][minute][second]");
        let date = PrimitiveDateTime::parse(&name, legacy).ok().or_else(|| {
            let date = PrimitiveDateTime::parse(&name, current).ok()?;
            let marker = fs::read_to_string(entry.path().join(HOURLY_MARKER)).ok()?;
            (marker == name).then_some(date)
        });
        if let Some(date) = date && entry.path().join("ce-ade.json").is_file() {
            snapshots.push((date, entry.path()));
        }
    }
    snapshots.sort_unstable();
    for (_, old) in snapshots.iter().rev().skip(24) {
        fs::remove_dir_all(old)?;
    }
    Ok(())
}

fn copy_contents(src: &Path, dst: &Path) -> io::Result<()> {
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case(".backups") {
            continue;
        }
        let kind = entry.file_type()?;
        let output = dst.join(name);
        if kind.is_dir() {
            fs::create_dir(&output)?;
            copy_contents(&entry.path(), &output)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), output)?;
        }
    }
    Ok(())
}

#[test]
fn hourly_snapshots_preserve_history_and_only_rotate_our_folders() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let backups = dir.join(".backups");
    fs::create_dir_all(backups.join("manual")).unwrap();
    fs::create_dir_all(dir.join("skills/.git")).unwrap();
    fs::create_dir_all(dir.join("plugins/.backups")).unwrap();
    fs::write(dir.join("skills/test"), "skill").unwrap();
    let start = OffsetDateTime::UNIX_EPOCH;
    assert!(manual_snapshot(&dir, start).is_err());
    fs::write(dir.join("ce-ade.json"), "first").unwrap();
    snapshot(&dir, start).unwrap();
    assert!(backups.join("19700101_000000").is_dir());
    let legacy = backups.join("ce-ade-1969-12-31T23-00Z");
    fs::create_dir(&legacy).unwrap();
    fs::write(legacy.join("ce-ade.json"), "{}").unwrap();
    let manual = manual_snapshot(&dir, start).unwrap();
    assert_eq!(manual, "19700101_000001");
    fs::write(dir.join("ce-ade.json"), "second").unwrap();
    let second = manual_snapshot(&dir, start + time::Duration::seconds(1)).unwrap();
    for hour in 0..25 {
        fs::write(dir.join("ce-ade.json"), hour.to_string()).unwrap();
        snapshot(&dir, start + time::Duration::hours(hour)).unwrap();
    }
    assert_eq!(second, "19700101_000002");
    assert!(!legacy.exists());
    let first = backups.join("19700101_010000");
    assert_eq!(fs::read_to_string(first.join("ce-ade.json")).unwrap(), "1");
    assert_eq!(fs::read_to_string(first.join("skills/test")).unwrap(), "skill");
    assert!(!first.join("skills/.git").exists());
    assert!(!first.join("plugins/.backups").exists());
    assert!(!first.join(".backups").exists());
    assert!(!backups.join("19700101_000000").exists());
    assert!(backups.join("manual").is_dir());
    assert_eq!(fs::read_to_string(backups.join(manual).join("ce-ade.json")).unwrap(), "first");
    assert_eq!(fs::read_to_string(backups.join(second).join("ce-ade.json")).unwrap(), "second");
    assert_eq!(fs::read_dir(backups).unwrap().count(), 27);
    fs::remove_dir_all(dir).unwrap();
}
