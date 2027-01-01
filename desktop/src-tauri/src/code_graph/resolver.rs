use super::storage::Result;
use rusqlite::{Connection, params};
use std::path::Path;

// Inspect only local JSON. Never execute project configuration.
pub(super) fn alias(root: &Path) -> String {
    for prefix in ["frontend/", "", "desktop/frontend/"] {
        let path = root.join(format!("{prefix}tsconfig.json"));
        if !path.is_file()
            || path.canonicalize().ok().as_ref() != Some(&path)
            || !path.metadata().is_ok_and(|m| m.len() < 262144)
        {
            continue;
        }
        let Some(json) = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        else {
            continue;
        };
        if let Some(base) = json["compilerOptions"]["paths"]["@/*"][0]
            .as_str()
            .and_then(|s| s.strip_suffix("/*"))
        {
            let base = base.trim_start_matches("./");
            if base.split('/').all(|s| !matches!(s, "" | "." | "..")) {
                return format!("{prefix}{base}/");
            }
        }
    }
    String::new()
}

fn candidates(source: &str, specifier: &str) -> Vec<String> {
    let mut parts: Vec<_> = source.split('/').collect();
    let file = parts.pop().unwrap_or_default();
    if let Some(stem) = file.strip_suffix(".rs") {
        if !matches!(stem, "mod" | "lib" | "main") {
            parts.push(stem);
        }
        if specifier.contains("::") {
            let mut seg = specifier.split("::").collect::<Vec<_>>();
            match seg[0] {
                "crate" => {
                    parts.truncate(parts.iter().rposition(|&p| p == "src").map_or(0, |i| i + 1));
                    seg.remove(0);
                }
                "self" => {
                    seg.remove(0);
                }
                "super" => {
                    while seg.first() == Some(&"super") {
                        if parts.pop().is_none() {
                            return vec![];
                        }
                        seg.remove(0);
                    }
                }
                _ => return vec![],
            }
            let mut paths = vec![];
            for part in seg {
                parts.push(part);
                let base = parts.join("/");
                paths.extend([format!("{base}.rs"), format!("{base}/mod.rs")]);
            }
            return paths;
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
    if let Some(ext) = Path::new(&base).extension().and_then(|s| s.to_str()) {
        let mut paths = vec![base.clone()];
        let alternatives: &[&str] = match ext {
            "js" => &["ts", "tsx"],
            "jsx" => &["tsx"],
            "cjs" => &["cts"],
            "mjs" => &["mts"],
            _ => &[],
        };
        for e in alternatives {
            paths.push(format!("{}{}", &base[..base.len() - ext.len()], e));
        }
        return paths;
    }
    ["ts", "tsx", "js", "jsx", "mts", "mjs", "cts", "cjs"]
        .into_iter()
        .flat_map(|ext| [format!("{base}.{ext}"), format!("{base}/index.{ext}")])
        .collect()
}

pub(super) fn register(tx: &Connection, id: i64, source: &str, specifier: &str) -> Result<()> {
    let mut insert =
        tx.prepare_cached("INSERT OR IGNORE INTO candidates(edge,path) VALUES(?,?)")?;
    let paths = if let Some(rest) = specifier.strip_prefix("@/") {
        let base: String = tx.query_row("SELECT base FROM alias", [], |r| r.get(0))?;
        if base.is_empty() || !source.starts_with(base.strip_suffix("src/").unwrap_or("")) {
            return Ok(());
        }
        candidates("root.ts", &format!("./{base}{rest}"))
    } else {
        candidates(source, specifier)
    };
    for path in paths {
        insert.execute(params![id, path])?;
    }
    Ok(())
}

pub(super) fn resolve(tx: &Connection, path: &str) -> Result<()> {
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
