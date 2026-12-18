use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;
use tauri::{AppHandle, Emitter, EventTarget, Manager, webview::DownloadEvent};
use url::Url;

struct Pending {
    source: usize,
    id: usize,
    url: u64,
    path: PathBuf,
}

// Share reservations between tabs, including before the engine creates the file.
static PENDING: Mutex<Vec<Pending>> = Mutex::new(Vec::new());
static NEXT: AtomicUsize = AtomicUsize::new(1);

fn url_key(url: &Url) -> u64 {
    let mut hash = DefaultHasher::new();
    url.hash(&mut hash);
    hash.finish()
}

fn available(dir: &Path, name: &str, pending: &[Pending]) -> Option<PathBuf> {
    let file = Path::new(name);
    if file.file_name()?.to_str()? != name || name.contains([':', '\\', '/'])
        || name.ends_with([' ', '.']) || name.starts_with('.') {
        return None;
    }
    let stem = file.file_stem()?.to_str()?;
    let suffix = &name[stem.len()..];
    for n in 0..10000 {
        let path = if n == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({n}){suffix}"))
        };
        if pending.iter().any(|p| p.path.as_os_str().eq_ignore_ascii_case(path.as_os_str())) {
            continue;
        }
        match path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(path),
            Err(_) => return None,
            Ok(_) => {}
        }
    }
    None
}

pub(super) fn handler(app: &AppHandle, label: &str) -> impl Fn(DownloadEvent<'_>) -> bool + use<> {
    let app = app.clone();
    let label = label.to_owned();
    let source = NEXT.fetch_add(1, Ordering::Relaxed);
    move |event| {
        let send = |id: usize, name: &str, status: &str, path: Option<&Path>| {
            let _ = app.emit_to(EventTarget::webview(app.get_webview(&label).map(|v| v.window().label().to_owned()).unwrap_or_else(|| "main".into())), "browser-download",
                json!({ "label": label, "id": id, "name": name, "status": status, "path": path }));
        };
        match event {
            DownloadEvent::Requested { url, destination, .. } => {
                let id = NEXT.fetch_add(1, Ordering::Relaxed);
                let name = destination.file_name().and_then(|s| s.to_str()).unwrap_or("download");
                let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
                let path = app.path().download_dir().ok().filter(|dir| dir.is_absolute())
                    .filter(|dir| std::fs::create_dir_all(dir).is_ok())
                    .and_then(|dir| available(&dir, name, &pending));
                let Some(path) = path else {
                    drop(pending);
                    send(id, name, "failed", None);
                    return false;
                };
                pending.push(Pending { source, id, url: url_key(&url), path: path.clone() });
                drop(pending);
                *destination = path;
                send(id, &destination.file_name().unwrap().to_string_lossy(), "downloading", None);
                true
            }
            DownloadEvent::Finished { url, path, success, .. } => {
                let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
                let key = url_key(&url);
                // Some engines omit the destination on failure.
                let index = pending.iter().position(|p| p.source == source && Some(&p.path) == path.as_ref())
                    .or_else(|| pending.iter().position(|p| p.source == source && p.url == key));
                if let Some(index) = index {
                    let item = pending.remove(index);
                    drop(pending);
                    let file = path.unwrap_or(item.path);
                    let name = file.file_name().unwrap_or_default().to_string_lossy();
                    send(item.id, &name, if success { "complete" } else { "failed" }, success.then_some(&file));
                }
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confines_names_and_reserves_duplicates() {
        let dir = Path::new("downloads-test");
        for bad in ["../outside", "a\\b", "file:stream", "..", "name."] {
            assert!(available(dir, bad, &[]).is_none());
        }
        let first = available(dir, "report.pdf", &[]).unwrap();
        assert_eq!(first, dir.join("report.pdf"));
        let busy = Pending { source: 1, id: 1, url: 0, path: first };
        assert_eq!(available(dir, "report.pdf", &[busy]), Some(dir.join("report (1).pdf")));
    }
}
