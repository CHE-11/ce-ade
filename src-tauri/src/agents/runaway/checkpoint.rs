use super::*;
fn path() -> std::path::PathBuf {
    crate::app_storage::local().join(if cfg!(debug_assertions) {
        "runaway-dev.json"
    } else {
        "runaway.json"
    })
}
pub(super) fn save(run: &Run) -> Result<(), String> {
    let file = path();
    std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(run).map_err(|e| e.to_string())?;
    crate::fs_edit::atomic_write(&file, &bytes)
}
pub(super) fn restore(mut run: Run) -> Result<Run, String> {
    if run.version != 1
        || run.index > run.config.providers.len()
        || run
            .config
            .providers
            .iter()
            .any(|p| p.star >= p.combos.len())
    {
        return Err("Unsupported Runaway checkpoint.".into());
    }
    run.requests.clear();
    if run.since != 0 {
        run.since = 0;
        run.finish("Interrupted", "Check interrupted work and resume manually.");
    }
    for t in &mut run.tasks {
        t.reconcile()
    }
    Ok(run)
}
pub(super) fn load() -> Result<Option<Run>, String> {
    match std::fs::read(path()) {
        Ok(bytes) => {
            restore(serde_json::from_slice(&bytes).map_err(|e| format!("Runaway checkpoint: {e}"))?)
                .map(Some)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
