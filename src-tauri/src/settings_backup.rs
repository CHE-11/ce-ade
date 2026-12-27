use std::{fs, io, path::Path, thread, time::Duration};
use jiff::{SignedDuration, Timestamp, ToSpan, Zoned, civil::DateTime, tz::TimeZone};
use serde::Deserialize;

pub fn start(app: tauri::AppHandle) {
    // The dev window shares the installed app's folder. Only the installed
    // app should create and rotate snapshots.
    if cfg!(debug_assertions) {
        return;
    }
    thread::spawn(move || loop {
        // Re-resolve the active folder after switches and retry unavailable drives.
        let result = crate::app_settings::settings_folder(&app).and_then(|folder| {
            let root = Path::new(&folder);
            if !root.join("ce-ade.json").is_file() {
                return Ok(());
            }
            snapshot(root, backup_time(root)?).map_err(|e| e.to_string())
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
        let root = Path::new(&active);
        manual_snapshot(root, backup_time(root)?).map_err(|e| e.to_string())
    }).await
}

pub(crate) fn read_zone<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(value.as_str().filter(|zone| TimeZone::get(zone).is_ok()).unwrap_or("UTC").to_owned())
}

fn backup_time(root: &Path) -> Result<Zoned, String> {
    #[derive(Deserialize)]
    struct Schedule {
        #[serde(default, rename = "backupTimeZone")]
        zone: serde_json::Value,
    }
    let bytes = fs::read(root.join("ce-ade.json")).map_err(|e| e.to_string())?;
    let schedule: Schedule = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let zone = TimeZone::get(schedule.zone.as_str().unwrap_or("UTC")).unwrap_or(TimeZone::UTC);
    Ok(Timestamp::now().to_zoned(zone))
}

const STAMP: &str = "%Y%m%d_%H%M%S";
const LEGACY: &str = "ce-ade-%Y-%m-%dT%H-%MZ";
const HOURLY_MARKER: &str = ".ce-ade-hourly";

fn manual_snapshot(root: &Path, now: Zoned) -> io::Result<String> {
    if !root.join("ce-ade.json").is_file() {
        return Err(io::Error::other("The settings folder or ce-ade.json is unavailable."));
    }
    // Keep second precision even if another backup just used this name.
    for offset in 0..60 {
        let stamp = (&now + SignedDuration::from_secs(offset)).strftime(STAMP).to_string();
        match publish(root, &stamp, None) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => return result.map(|_| stamp),
        }
    }
    Err(io::Error::other("Backup names are occupied. Try again in a minute."))
}

fn publish(root: &Path, name: &str, hour: Option<i64>) -> io::Result<()> {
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
        if let Some(hour) = hour {
            fs::write(stage.join(HOURLY_MARKER), format!("{name}\n{hour}"))?;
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

fn snapshot(root: &Path, now: Zoned) -> io::Result<()> {
    if !root.join("ce-ade.json").is_file() {
        return Ok(());
    }
    let backups = root.join(".backups");
    // Keep the actual instant for sorting and distinguish repeated local hours.
    let hour = &now - SignedDuration::from_secs(i64::from(now.minute()) * 60 + i64::from(now.second()));
    let instant = hour.timestamp().as_second();
    if backups.join(hour.timestamp().strftime(LEGACY).to_string()).is_dir() {
        return Ok(());
    }
    let mut offset = 0;
    loop {
        let name = (&hour + SignedDuration::from_secs(offset)).strftime(STAMP).to_string();
        match publish(root, &name, Some(instant)) {
            Ok(()) => break,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if hourly_instant(&backups.join(&name), &name) == Some(instant) {
                    return Ok(());
                }
                if offset >= 59 {
                    return Err(e);
                }
                offset += 1;
            }
            Err(e) => return Err(e),
        }
    }
    let mut snapshots = Vec::new();
    for entry in fs::read_dir(&backups)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let date = hourly_instant(&entry.path(), &name);
        if let Some(date) = date && entry.path().join("ce-ade.json").is_file() {
            snapshots.push((date, entry.path()));
        }
    }
    snapshots.sort_unstable();
    let mut keep = retention(&hour)?;
    for (seconds, old) in snapshots.iter().rev() {
        if let Ok(stamp) = Timestamp::from_second(*seconds) && !keep(stamp) {
            fs::remove_dir_all(old)?;
        }
    }
    Ok(())
}

// Visit automatic snapshots newest first so the latest available copy wins
// each local day or ISO week, even when the app was closed at midnight.
fn retention(hour: &Zoned) -> io::Result<impl FnMut(Timestamp) -> bool + '_> {
    let hourly = hour.timestamp().as_second() - 24 * 3600;
    let daily = hour.date().checked_sub(7.days()).map_err(io::Error::other)?;
    let oldest = hour.date().checked_sub(3.months()).map_err(io::Error::other)?;
    let mut last_day = None;
    let mut last_week = None;
    Ok(move |stamp: Timestamp| {
        if stamp.as_second() > hourly {
            return true;
        }
        let day = stamp.to_zoned(hour.time_zone().clone()).date();
        if day >= daily {
            return last_day.replace(day) != Some(day);
        }
        if day < oldest {
            return false;
        }
        let iso = day.iso_week_date();
        let week = (iso.year(), iso.week());
        last_week.replace(week) != Some(week)
    })
}

fn hourly_instant(path: &Path, name: &str) -> Option<i64> {
    if name.ends_with("-00Z") && let Ok(date) = DateTime::strptime(LEGACY, name) {
        return Some(date.to_zoned(TimeZone::UTC).ok()?.timestamp().as_second());
    }
    let date = DateTime::strptime(STAMP, name).ok()?;
    let marker = fs::read_to_string(path.join(HOURLY_MARKER)).ok()?;
    if marker == name {
        return Some(date.to_zoned(TimeZone::UTC).ok()?.timestamp().as_second());
    }
    let (saved_name, instant) = marker.split_once('\n')?;
    (saved_name == name).then(|| instant.parse().ok()).flatten()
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
fn backups_follow_the_saved_zone_and_keep_both_repeated_hours() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let config = dir.join("ce-ade.json");
    for old in ["{}", r#"{"backupTimeZone":"invalid"}"#] {
        fs::write(&config, old).unwrap();
        assert_eq!(backup_time(&dir).unwrap().offset().seconds(), 0);
    }
    fs::write(&config, r#"{"backupTimeZone":"America/Denver"}"#).unwrap();
    let zone = backup_time(&dir).unwrap().time_zone().clone();
    let first = "2026-11-01T07:23:45Z".parse::<Timestamp>().unwrap().to_zoned(zone);
    assert_eq!(manual_snapshot(&dir, first.clone()).unwrap(), "20261101_012345");
    for hours in [0, 1, 1] {
        snapshot(&dir, &first + SignedDuration::from_hours(hours)).unwrap();
    }
    let backups = dir.join(".backups");
    assert!(backups.join("20261101_010000").is_dir());
    assert!(backups.join("20261101_010001").is_dir());
    assert_eq!(fs::read_dir(backups).unwrap().count(), 3);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn hourly_snapshots_preserve_history_and_only_rotate_our_folders() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let backups = dir.join(".backups");
    fs::create_dir_all(backups.join("manual")).unwrap();
    fs::create_dir_all(dir.join("skills-and-plugins/skills/.git")).unwrap();
    fs::create_dir_all(dir.join("skills-and-plugins/plugins/.backups")).unwrap();
    fs::write(dir.join("skills-and-plugins/skills/test"), "skill").unwrap();
    let start = Timestamp::UNIX_EPOCH.to_zoned(TimeZone::UTC);
    assert!(manual_snapshot(&dir, start.clone()).is_err());
    fs::write(dir.join("ce-ade.json"), "first").unwrap();
    snapshot(&dir, start.clone()).unwrap();
    assert!(backups.join("19700101_000000").is_dir());
    let legacy = backups.join("ce-ade-1969-12-31T23-00Z");
    fs::create_dir(&legacy).unwrap();
    fs::write(legacy.join("ce-ade.json"), "{}").unwrap();
    let manual = manual_snapshot(&dir, start.clone()).unwrap();
    assert_eq!(manual, "19700101_000001");
    fs::write(dir.join("ce-ade.json"), "second").unwrap();
    let second = manual_snapshot(&dir, &start + SignedDuration::from_secs(1)).unwrap();
    for hour in 0..25 {
        fs::write(dir.join("ce-ade.json"), hour.to_string()).unwrap();
        snapshot(&dir, &start + SignedDuration::from_hours(hour)).unwrap();
    }
    assert_eq!(second, "19700101_000002");
    assert!(legacy.exists());
    let first = backups.join("19700101_010000");
    assert_eq!(fs::read_to_string(first.join("ce-ade.json")).unwrap(), "1");
    assert_eq!(fs::read_to_string(first.join("skills-and-plugins/skills/test")).unwrap(), "skill");
    assert!(!first.join("skills-and-plugins/skills/.git").exists());
    assert!(!first.join("skills-and-plugins/plugins/.backups").exists());
    assert!(!first.join(".backups").exists());
    assert!(backups.join("19700101_000000").is_dir());
    assert!(backups.join("manual").is_dir());
    assert_eq!(fs::read_to_string(backups.join(manual).join("ce-ade.json")).unwrap(), "first");
    assert_eq!(fs::read_to_string(backups.join(second).join("ce-ade.json")).unwrap(), "second");
    assert_eq!(fs::read_dir(&backups).unwrap().count(), 29);
    snapshot(&dir, &start + SignedDuration::from_hours(48)).unwrap();
    assert!(!backups.join("19700101_000000").exists());
    assert!(backups.join("19700101_230000").is_dir());
    snapshot(&dir, &start + SignedDuration::from_hours(24 * 100)).unwrap();
    assert!(!legacy.exists());
    assert!(backups.join("19700101_000001").is_dir());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn retention_uses_local_days_monday_weeks_and_calendar_months() {
    let now: Zoned = "2026-05-31T12:00-06:00[America/Denver]".parse().unwrap();
    let mut keep = retention(&now).unwrap();
    for (instant, expected) in [
        ("2026-05-30T20:00Z", true),
        ("2026-05-30T19:00Z", true),
        ("2026-05-30T18:00Z", true),
        ("2026-05-30T17:00Z", false),
        ("2026-05-25T06:00Z", true),
        ("2026-05-25T05:00Z", true), // Sunday, seven local days ago
        ("2026-05-24T15:00Z", false),
        ("2026-05-23T15:00Z", true),
        ("2026-05-18T06:00Z", false), // Monday
        ("2026-05-18T05:00Z", true), // previous week
        ("2026-02-28T07:00Z", true), // three months, clamped to February
        ("2026-02-22T15:00Z", false),
    ] {
        assert_eq!(keep(instant.parse().unwrap()), expected, "{instant}");
    }
}
