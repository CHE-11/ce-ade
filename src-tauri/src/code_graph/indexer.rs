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
    force: bool,
    report: impl FnMut(super::service::Progress),
) -> Result<i64> {
    let paths = crate::index::graph_inventory(project, changed).ok_or("Incomplete inventory")?;
    run(db, project, paths, changed, cancel, force, report)
}

#[cfg(test)]
pub(super) fn reconcile(
    db: &mut Store,
    project: &Path,
    paths: Vec<String>,
    changed: Option<&BTreeSet<String>>,
    cancel: &AtomicBool,
) -> Result<i64> {
    run(db, project, paths, changed, cancel, false, |_| {})
}
fn run(
    db: &mut Store,
    project: &Path,
    paths: Vec<String>,
    changed: Option<&BTreeSet<String>>,
    cancel: &AtomicBool,
    force: bool,
    mut report: impl FnMut(super::service::Progress),
) -> Result<i64> {
    let start = std::time::Instant::now();
    let mut p = super::service::Progress {
        total: paths.len(),
        ..Default::default()
    };
    report(p.clone());
    let snapshot = db.connection().unchecked_transaction()?;
    let root = project.canonicalize()?;
    let blocked = crate::agent_ignore::matcher(&root);
    let alias = super::resolver::alias(&root);
    let version = format!("{}:{alias}", parser::VERSION);
    db.connection()
        .execute_batch("CREATE TEMP TABLE IF NOT EXISTS alias(base TEXT); DELETE FROM alias;")?;
    db.connection()
        .execute("INSERT INTO alias VALUES(?)", [&alias])?;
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
        let elapsed = start.elapsed().as_millis() as u64;
        if elapsed >= p.elapsed + 150 {
            p.elapsed = elapsed;
            report(p.clone());
        }
        p.processed += 1;
        p.skipped += 1;
        if cancel.load(Ordering::Acquire) {
            return Err("Cancelled".into());
        }
        if changed.is_some_and(|events| !events.contains(&path))
            || !supported(&path)
            || blocked(&path, false)
        {
            continue;
        }
        let Some((source, modified)) = read(&root, &path).inspect_err(|_| {
            p.failed += 1;
            p.skipped -= 1;
            report(p.clone());
        })?
        else {
            continue;
        };
        remove.remove(&path);
        let hash: [u8; 32] = Sha256::digest(source.as_bytes()).into();
        p.skipped -= 1;
        if !force && db.reusable(&path, &hash, &version)? {
            p.reused += 1;
            continue;
        }
        p.changed += 1;
        bytes += source.len();
        batch.push((path, source, modified, hash));
        if batch.len() >= 32 || bytes >= 4 * 1024 * 1024 {
            generation = submit(db, generation, &batch, &[], cancel, &version)?;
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
        generation = submit(db, generation, &batch, &removed, cancel, &version)?;
    }
    if cancel.load(Ordering::Acquire) {
        return Err("Cancelled".into());
    }
    snapshot.commit()?;
    p.elapsed = start.elapsed().as_millis() as u64;
    report(p);
    Ok(generation)
}

type Input = (String, String, i64, [u8; 32]);
fn submit(
    db: &Store,
    generation: i64,
    inputs: &[Input],
    removed: &[&str],
    cancel: &AtomicBool,
    version: &str,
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
            parser: version,
            symbols: &symbols[i],
            edges: &edges[i],
        })
        .collect();
    db.apply_batch(generation, false, removed, &files, cancel)
}
