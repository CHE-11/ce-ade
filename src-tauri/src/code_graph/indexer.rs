use super::{
    model::{Edge, File, Symbol},
    parser,
    storage::{Result, Store},
};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

const MAX_BYTES: u64 = 1024 * 1024;

fn supported(path: &str) -> bool {
    matches!(
        path.rsplit('.').next(),
        Some("rs" | "ts" | "tsx" | "js" | "jsx" | "cts" | "mts" | "cjs" | "mjs")
    ) && !path.ends_with(".min.js")
        && !path.split('/').any(|s| {
            matches!(
                s,
                ".git" | "node_modules" | "dist" | "target" | "build" | "vendor"
            )
        })
}

fn read(root: &Path, path: &str) -> Result<Option<(String, i64)>> {
    let direct = root.join(path);
    if !direct.is_file()
        || direct.canonicalize()? != direct
        || !direct.starts_with(root)
        || Path::new(path)
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Ok(None);
    }
    let input = std::fs::File::open(&direct)?;
    let meta = input.metadata()?;
    if meta.len() > MAX_BYTES {
        return Ok(None);
    }
    let mut data = Vec::new();
    input.take(MAX_BYTES + 1).read_to_end(&mut data)?;
    if data.len() as u64 > MAX_BYTES || data.contains(&0) {
        return Ok(None);
    }
    let modified = meta
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    Ok(String::from_utf8(data).ok().map(|s| (s, modified)))
}

pub(super) fn refresh(
    db: &mut Store,
    project: &Path,
    changed: Option<&BTreeSet<String>>,
    cancel: &AtomicBool,
) -> Result<i64> {
    let paths = crate::index::indexed_files(project).ok_or("Waiting for inventory")?;
    if crate::index::index_status(project).truncated {
        return Err("Incomplete inventory".into());
    }
    reconcile(db, project, paths, changed, cancel)
}

pub(super) fn reconcile(
    db: &mut Store,
    project: &Path,
    paths: Vec<String>,
    changed: Option<&BTreeSet<String>>,
    cancel: &AtomicBool,
) -> Result<i64> {
    let root = project.canonicalize()?;
    let blocked = crate::agent_ignore::matcher(&root);
    let mut generation = db.generation()?;
    let mut remove = if let Some(events) = changed {
        events.clone()
    } else {
        db.connection()
            .prepare("SELECT path FROM files")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<BTreeSet<String>>>()?
    };
    let mut batch = Vec::new();
    let mut bytes = 0;
    for path in paths {
        if cancel.load(Ordering::Acquire) {
            return Err("Cancelled".into());
        }
        if changed.is_some_and(|events| !events.contains(&path))
            || !supported(&path)
            || blocked(&path, false)
        {
            continue;
        }
        let Some((source, modified)) = read(&root, &path)? else {
            continue;
        };
        remove.remove(&path);
        let hash: [u8; 32] = Sha256::digest(source.as_bytes()).into();
        if db.reusable(&path, &hash, parser::VERSION)? {
            continue;
        }
        bytes += source.len();
        batch.push((path, source, modified, hash));
        if batch.len() >= 32 || bytes >= 4 * 1024 * 1024 {
            generation = submit(db, generation, &batch, &[], cancel)?;
            batch.clear();
            bytes = 0;
            std::thread::yield_now();
        }
    }
    let removed: Vec<_> = remove
        .iter()
        .map(String::as_str)
        .filter(|p| supported(p))
        .collect();
    if !batch.is_empty() || !removed.is_empty() {
        generation = submit(db, generation, &batch, &removed, cancel)?;
    }
    Ok(generation)
}

type Input = (String, String, i64, [u8; 32]);
fn submit(
    db: &mut Store,
    generation: i64,
    inputs: &[Input],
    removed: &[&str],
    cancel: &AtomicBool,
) -> Result<i64> {
    let parsed = inputs
        .iter()
        .map(|(path, text, ..)| {
            if cancel.load(Ordering::Acquire) {
                return Err("Cancelled".into());
            }
            parser::parse(path, text)
        })
        .collect::<Result<Vec<_>>>()?;
    let symbols: Vec<Vec<_>> = parsed
        .iter()
        .map(|p| {
            p.symbols
                .iter()
                .map(|s| Symbol {
                    key: &s.key,
                    name: &s.name,
                    kind: s.kind,
                    start_byte: s.start as i64,
                    end_byte: s.end as i64,
                    signature: &s.signature,
                    docs: &s.docs,
                })
                .collect()
        })
        .collect();
    let edges: Vec<Vec<_>> = parsed
        .iter()
        .map(|p| {
            p.edges
                .iter()
                .map(|e| Edge {
                    source: &e.source,
                    relation: e.relation,
                    spelling: &e.spelling,
                    site: Some((e.start as i64, e.end as i64)),
                    target: None,
                    confidence: "unresolved",
                })
                .collect()
        })
        .collect();
    let files: Vec<_> = inputs
        .iter()
        .enumerate()
        .map(|(i, (path, text, modified, hash))| File {
            path,
            hash: *hash,
            modified_ms: *modified,
            size: text.len() as i64,
            parser: parser::VERSION,
            symbols: &symbols[i],
            edges: &edges[i],
        })
        .collect();
    db.publish(generation, false, removed, &files, cancel)
}
