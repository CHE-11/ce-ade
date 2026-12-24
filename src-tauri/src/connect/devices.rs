use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Device {
    pub id: String,
    pub name: String,
    pub last_seen: u64,
    pub verifier: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Records {
    pub version: u8,
    pub origin: String,
    pub port: u16,
    pub devices: Vec<Device>,
}

pub(super) fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

impl Records {
    pub fn load(path: &Path) -> Result<Self, String> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    version: 1,
                    origin: String::new(),
                    port: 7451,
                    devices: vec![],
                });
            }
            Err(_) => return Err("Cannot read local Connect settings.".into()),
        };
        serde_json::from_slice::<Self>(&bytes)
            .ok()
            .filter(|r| r.version == 1 && r.devices.iter().all(|d| d.verifier.len() == 64))
            .ok_or_else(|| {
                "Invalid Connect records. Restore connect-v1.json from a trusted backup.".into()
            })
    }
    pub fn save(&self, path: &Path) -> Result<(), String> {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        crate::fs_edit::atomic_write(path, &serde_json::to_vec(self).map_err(|e| e.to_string())?)
    }
    pub fn identify(&self, token: &str) -> Option<&Device> {
        let hash = digest(token);
        self.devices.iter().find(|d| d.verifier == hash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persists_verifiers_and_revocations() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let mut data = Records::load(&path).unwrap();
        data.devices.push(Device {
            id: "one".into(),
            name: "Phone".into(),
            last_seen: 1,
            verifier: digest("fixture"),
        });
        data.save(&path).unwrap();
        let mut restored = Records::load(&path).unwrap();
        assert!(restored.identify("fixture").is_some());
        assert!(restored.identify("other").is_none());
        restored.devices.clear();
        restored.save(&path).unwrap();
        assert!(Records::load(&path).unwrap().identify("fixture").is_none());
        fs::write(&path, b"{}").unwrap();
        assert!(Records::load(&path).is_err());
    }
}
