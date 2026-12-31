#[path = "../src/local_config.rs"]
mod local_config;

mod app_settings {
    pub fn profile() -> &'static str { "ce-ade-config-test" }
}

fn test_home() -> std::path::PathBuf {
    static DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        std::env::temp_dir().join(format!("ce-ade-config-test-{}", uuid::Uuid::new_v4()))
    })
    .clone()
}
mod app_storage {
    pub fn local() -> std::path::PathBuf {
        super::test_home().join("local")
    }
}
mod fs_edit {
    pub fn atomic_write(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
        assert!(
            path.starts_with(super::test_home())
                || (path.parent().and_then(|p| p.parent()) == Some(std::env::temp_dir().as_path())
                    && path
                        .parent()
                        .unwrap()
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("storage-"))
        );
        std::fs::write(path, bytes).map_err(|e| e.to_string())
    }
}
