use super::storage::Result;
use rusqlite::{Transaction, params};
use std::path::Path;

// Candidate paths are matched against this database only. Never follow an
// import into the filesystem, execute project configuration or guess aliases.
fn candidates(source: &str, specifier: &str) -> Vec<String> {
    let mut parts: Vec<_> = source.split('/').collect();
    let file = parts.pop().unwrap_or_default();
    if let Some(stem) = file.strip_suffix(".rs") {
        if !matches!(stem, "mod" | "lib" | "main") {
            parts.push(stem);
        }
        let prefix = if parts.is_empty() {
            String::new()
        } else {
            format!("{}/", parts.join("/"))
        };
        return vec![
            format!("{prefix}{specifier}.rs"),
            format!("{prefix}{specifier}/mod.rs"),
        ];
    }
    if !specifier.starts_with("./") && !specifier.starts_with("../") {
        return vec![];
    }
    for component in specifier.split('/') {
        match component {
            "" | "." => (),
            ".." => {
                if parts.pop().is_none() {
                    return vec![];
                }
            }
            _ => parts.push(component),
        }
    }
    let base = parts.join("/");
    if Path::new(&base).extension().is_some() {
        return vec![base];
    }
    ["ts", "tsx", "js", "jsx", "mts", "mjs", "cts", "cjs"]
        .into_iter()
        .flat_map(|ext| [format!("{base}.{ext}"), format!("{base}/index.{ext}")])
        .collect()
}

pub(super) fn register(tx: &Transaction<'_>, id: i64, source: &str, specifier: &str) -> Result<()> {
    let mut insert =
        tx.prepare_cached("INSERT OR IGNORE INTO candidates(edge,path) VALUES(?,?)")?;
    for path in candidates(source, specifier) {
        insert.execute(params![id, path])?;
    }
    Ok(())
}

pub(super) fn resolve(tx: &Transaction<'_>, path: &str) -> Result<()> {
    // Re-evaluate both new imports and unchanged importers of a changed file.
    let mut affected = tx.prepare_cached(
        "SELECT edge FROM candidates WHERE path=?1 UNION
        SELECT rowid FROM edges WHERE src_path=?1 AND relation='IMPORTS'",
    )?;
    let mut targets=tx.prepare_cached("SELECT c.path FROM candidates c JOIN symbols s ON s.path=c.path AND s.id='@file' WHERE c.edge=? LIMIT 2")?;
    let mut update =
        tx.prepare_cached("UPDATE edges SET dst_path=?, dst=?, confidence=? WHERE rowid=?")?;
    for id in affected.query_map([path], |r| r.get::<_, i64>(0))? {
        let id = id?;
        let paths = targets
            .query_map([id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let (target, confidence) = match paths.as_slice() {
            [only] => (Some(only), "inferred"),
            [] => (None, "unresolved"),
            _ => (None, "ambiguous"),
        };
        update.execute(params![target, target.map(|_| "@file"), confidence, id])?;
    }
    Ok(())
}
