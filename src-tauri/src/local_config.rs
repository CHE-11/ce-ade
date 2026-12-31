use crate::{app_storage::local, fs_edit::atomic_write};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn directory(path: &Path) -> PathBuf {
    local().join("profiles").join(format!(
        "{:x}",
        Sha256::digest(path.to_string_lossy().as_bytes())
    ))
}

/// Profiles are filed under a hash of the shared file's path. This keeps them when that file moves.
pub fn follow(from: &Path, to: &Path) -> Result<(), String> {
    let (from, to) = (directory(from), directory(to));
    let Ok(profiles) = fs::read_dir(&from) else {
        return Ok(());
    };
    fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    for profile in profiles {
        let profile = profile.map_err(|e| e.to_string())?;
        let target = to.join(profile.file_name());
        if !target.exists() {
            fs::rename(profile.path(), target).map_err(|e| e.to_string())?;
        }
    }
    let _ = fs::remove_dir(from);
    Ok(())
}

const FIELDS: &[(&str, &[&str])] = &[
    ("", &["removedRepos", "lastOpenedRepo", "codeRunner"]),
    (
        "agents",
        &[
            "customAgents",
            "mcpServers",
            "permissionMode",
            "permissionAllow",
            "policyJson",
            "alwaysAsk",
            "computerUse",
        ],
    ),
    (
        "editor",
        &[
            "languageServers",
            "languageServersEnabled",
            "completionProjects",
        ],
    ),
    ("aiChat", &["litellmBaseUrl", "cloudflareAccountId"]),
];

fn section<'a>(value: &'a mut Value, key: &str) -> &'a mut Value {
    if key.is_empty() {
        value
    } else {
        &mut value[key]
    }
}

pub fn split(value: &mut Value) -> Value {
    let mut private = json!({});
    for &(key, fields) in FIELDS {
        for &field in fields {
            if let Some(v) = section(value, key)
                .as_object_mut()
                .and_then(|map| map.remove(field))
            {
                section(&mut private, key)[field] = v;
            }
        }
    }
    if let Some(projects) = value["projects"].as_array_mut() {
        for p in projects {
            let Some(id) = p["id"].as_str().map(str::to_owned) else {
                continue;
            };
            for field in ["paths", "path", "localPath", "lastOpenedAt"] {
                if let Some(v) = p.as_object_mut().and_then(|obj| obj.remove(field)) {
                    private["projects"][&id][field] = v;
                }
            }
        }
    }
    value["storageVersion"] = json!(1);
    private
}

fn entry(id: &str, i: usize) -> Result<keyring::Entry, String> {
    // Preserve the existing MCP credential service for ordinary development.
    let service = match crate::app_settings::profile() {
        "ce-ade-dev" => "ce-ade",
        profile => profile,
    };
    keyring::Entry::new(service, &format!("mcp-{id}-{i}"))
        .map_err(|_| "Cannot access MCP credential store".into())
}

fn protect(data: &mut Value, old: &Value) -> Result<(), String> {
    if data["agents"]["mcpServers"]
        .as_array()
        .is_none_or(Vec::is_empty)
    {
        return Ok(());
    }
    let raw = serde_json::to_vec(&data["agents"]["mcpServers"]).map_err(|e| e.to_string())?;
    let id = format!("{:x}", Sha256::digest(&raw));
    if old["credentialId"] != id || restore(&mut old.clone()).is_err() {
        for (i, chunk) in raw.chunks(1024).enumerate() {
            entry(&id, i)?
                .set_secret(chunk)
                .map_err(|_| "Cannot save MCP credentials. Configuration was not replaced.")?;
        }
    }
    data["agents"]["mcpServers"] = json!([]);
    data["credentialId"] = json!(id);
    data["chunks"] = json!(raw.len().div_ceil(1024));
    restore(&mut data.clone())?;
    Ok(())
}

fn restore(data: &mut Value) -> Result<(), String> {
    if let Some(id) = data["credentialId"].as_str() {
        let mut bytes = Vec::new();
        for i in 0..data["chunks"].as_u64().unwrap_or(0).min(16384) {
            bytes.extend(
                entry(id, i as usize)?
                    .get_secret()
                    .map_err(|_| "MCP credentials unavailable")?,
            );
        }
        if format!("{:x}", Sha256::digest(&bytes)) != id {
            return Err("Incomplete MCP credentials".into());
        }
        data["agents"]["mcpServers"] = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn read(path: &Path) -> Result<Value, String> {
    match fs::read(path) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e.to_string()),
    }
}

pub fn active(path: &Path) -> bool {
    directory(path).join("machine.json").is_file()
}

// A pending journal pinpoints which machine profile belongs to the file on disk.
// The profile contains only OS credential references, never the MCP payload.
fn recover(path: &Path, dir: &Path) -> Result<(), String> {
    let journal = dir.join("pending.json");
    if !journal.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let pending = read(&journal)?;
    let target = dir.join("machine.json");
    let installed = match fs::read(path) {
        Ok(bytes) => pending["digest"] == format!("{:x}", Sha256::digest(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(e.to_string()),
    };
    let profile = &pending[if installed { "new" } else { "old" }];
    if !profile.is_object() {
        return Err("Incomplete local settings recovery record".into());
    }
    atomic_write(
        &target,
        &serde_json::to_vec_pretty(profile).map_err(|e| e.to_string())?,
    )?;
    fs::remove_file(journal).map_err(|e| e.to_string())
}

pub fn commit(path: &Path, value: &mut Value) -> Result<(), String> {
    let dir = directory(path);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    recover(path, &dir)?;
    let file = dir.join("machine.json");
    let previous = read(&file)?;
    let mut private = split(value);
    protect(&mut private, &previous)?;
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    let journal = dir.join("pending.json");
    let pending =
        json!({"digest":format!("{:x}",Sha256::digest(&bytes)),"old":previous,"new":private});
    atomic_write(
        &journal,
        &serde_json::to_vec(&pending).map_err(|e| e.to_string())?,
    )?;
    if fs::read(path).ok().as_deref() != Some(bytes.as_slice())
        && let Err(error) = atomic_write(path, &bytes)
    {
        fs::remove_file(&journal).map_err(|e| e.to_string())?;
        return Err(error);
    }
    recover(path, &dir)
}

pub fn hydrate(path: &Path, value: &mut Value) -> Result<(), String> {
    recover(path, &directory(path))?;
    if value["storageVersion"] != 1 && !active(path) {
        return Ok(());
    }
    if !value.is_object() {
        return Err("Invalid portable settings".into());
    }
    for key in ["agents", "aiChat", "editor"] {
        if !value[key].is_object() {
            value[key] = json!({});
        }
    }
    split(value);
    let mut data = read(&directory(path).join("machine.json"))?;
    restore(&mut data)?;
    for &(key, fields) in FIELDS {
        for &field in fields {
            if let Some(v) = section(&mut data, key).get(field) {
                section(value, key)[field] = v.clone();
            }
        }
    }
    if let Some(projects) = value["projects"].as_array_mut() {
        for p in projects {
            if let Some(fields) = p["id"]
                .as_str()
                .and_then(|id| data["projects"][id].as_object())
            {
                p.as_object_mut().unwrap().extend(fields.clone());
            }
        }
    }
    Ok(())
}

#[test]
fn portable_excludes_machine_data() {
    let mut config = json!({"projects":[{"id":"a","paths":["private"],"name":"demo"}],"agents":{"mcpServers":["private"],"permissionAllow":["private"]},"editor":{"languageServers":["private"]},"theme":"blue"});
    let machine = split(&mut config);
    assert!(!config.to_string().contains("private"));
    assert_eq!(config["projects"][0]["name"], "demo");
    assert_eq!(machine["projects"]["a"]["paths"][0], "private");
    assert_eq!(config["theme"], "blue");
}

pub fn versioned(path: &Path) -> Result<bool, String> {
    Ok(read(path)?["storageVersion"] == 1)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn interrupted_profile_switch_picks_matching_version() {
        let dir = std::env::temp_dir().join(format!("storage-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ce-ade.json");
        for bytes in ["old", "new"] {
            fs::write(&path, bytes).unwrap();
            fs::write(dir.join("pending.json"),json!({"digest":format!("{:x}",Sha256::digest(b"new")),"old":{"id":"old"},"new":{"id":"new"}}).to_string()).unwrap();
            recover(&path, &dir).unwrap();
            recover(&path, &dir).unwrap();
            assert_eq!(read(&dir.join("machine.json")).unwrap()["id"], bytes);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "uses unique disposable OS credentials"]
    fn credential_recovery() {
        let mut data = json!({"agents":{"mcpServers":[{"id":uuid::Uuid::new_v4(),"env":[{"value":"x".repeat(2800)}]}]}});
        let original = data.clone();
        protect(&mut data, &Value::Null).unwrap();
        let id = data["credentialId"].as_str().unwrap();
        let count = data["chunks"].as_u64().unwrap() as usize;
        assert!(data["agents"]["mcpServers"].as_array().unwrap().is_empty());
        entry(id, 1).unwrap().delete_credential().unwrap();
        assert!(restore(&mut data.clone()).is_err());
        let mut repaired = original.clone();
        protect(&mut repaired, &data).unwrap();
        restore(&mut repaired).unwrap();
        for i in 0..count {
            entry(id, i).unwrap().delete_credential().unwrap();
        }
        assert_eq!(repaired["agents"], original["agents"]);
    }
}
