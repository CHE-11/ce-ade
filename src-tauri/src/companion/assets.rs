use super::*;
use std::{fs, path::Path};
include!(concat!(env!("OUT_DIR"), "/companion.rs"));

pub(super) fn version() -> String {
    format!("{:x}", Sha256::digest(INVENTORY))
}

pub(super) fn install(root: &Path) -> Result<PathBuf, String> {
    let io = |e: std::io::Error| format!("Companion installation failed: {e}");
    fs::create_dir_all(root).map_err(io)?;
    let folder = root.join(format!("companion-ui-{}", version()));
    if verify_assets(&folder, INVENTORY).is_err() {
        let temp = root.join(format!(".install-{}", uid()));
        fs::create_dir(&temp).map_err(io)?;
        for &(name, bytes) in FILES {
            let path = temp.join(name);
            fs::create_dir_all(path.parent().unwrap()).map_err(io)?;
            fs::write(path, bytes).map_err(io)?;
        }
        verify_assets(&temp, INVENTORY)?;
        if folder.try_exists().map_err(io)? {
            fs::rename(&folder, root.join(format!(".damaged-{}", uid()))).map_err(io)?;
        }
        fs::rename(temp, &folder).map_err(io)?;
    }
    let manifest = root.join("companion-assets.json");
    if fs::read(&manifest).ok().as_deref() != Some(INVENTORY) {
        let temp = root.join(format!(".manifest-{}", uid()));
        fs::write(&temp, INVENTORY).map_err(io)?;
        fs::rename(temp, manifest).map_err(io)?;
    }
    staged_assets(root)
}

#[test]
fn restores_damaged_export() {
    let root = std::env::temp_dir().join(uid());
    let dir = install(&root).unwrap();
    fs::write(dir.join("index.html"), "damaged").unwrap();
    assert!(staged_assets(&root).is_err());
    assert_eq!(install(&root).unwrap(), dir);
    fs::remove_dir_all(root).unwrap();
}
