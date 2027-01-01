use super::{service, storage::Result};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
};

const EMPTY: &str = "Graph unavailable. Use project.search and project.read.";
pub(crate) fn call(
    root: &Path,
    args: &Value,
    check: &dyn Fn() -> std::result::Result<(), String>,
    authorize: fn(&Path, &str) -> std::result::Result<String, String>,
) -> std::result::Result<Value, String> {
    check()?;
    let op = args[0].as_str().unwrap_or("");
    let target = args[1].as_str().unwrap_or("");
    if op != "status" && (target.is_empty() || target.len() > 1024) {
        return Err("Specify a symbol name, ID or relative path".into());
    }
    let Some((status, path)) = service::reader(root) else {
        return Ok(json!({"available":false,"fallback":EMPTY}));
    };
    let mut db =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| EMPTY)?;
    db.busy_timeout(std::time::Duration::from_millis(100))
        .map_err(|_| EMPTY)?;
    let tx = db.transaction().map_err(|_| EMPTY)?;
    let generation: i64 = tx
        .query_row("SELECT generation FROM state", [], |r| r.get(0))
        .map_err(|_| EMPTY)?;
    if Some(generation) != status.generation {
        return Err(EMPTY.into());
    }
    let mut value = search(
        &tx,
        op,
        target,
        args[2].as_u64().unwrap_or(24).clamp(1, 64) as usize,
        args[3].as_u64().unwrap_or(1).clamp(1, 3),
        check,
        |p| authorize(root, p),
    )
    .map_err(|_| "Graph query failed. Check operation or use project.search.")?;
    check()?;
    let Some((now, _)) = service::reader(root) else {
        return Err(EMPTY.into());
    };
    if now.generation != Some(generation) {
        return Err(EMPTY.into());
    }
    value["generation"] = json!(generation);
    value["state"] = json!(now.state);
    if op == "status" {
        value["updated"] = json!(now.updated);
        value["languages"] = json!(["rs", "ts", "tsx", "js", "jsx", "cts", "mts", "cjs", "mjs"]);
    }
    value["available"] = json!(true);
    value["fresh"] =
        json!(now.state == "ready" && status.state == "ready" && value["stale"] == false);
    Ok(value)
}

pub(super) fn search(
    db: &Connection,
    op: &str,
    target: &str,
    limit: usize,
    depth: u64,
    check: &dyn Fn() -> std::result::Result<(), String>,
    read: impl Fn(&str) -> std::result::Result<String, String>,
) -> Result<Value> {
    let mut items = vec![];
    let mut bytes = 0;
    let mut truncated = false;
    let mut stale = false;
    let mut queue = VecDeque::from([(target.to_owned(), 0)]);
    let mut visited = HashSet::new();
    let mut sources = HashMap::<String, Option<String>>::new();
    let mut budget = 256;
    'walk: while let Some((key, level)) = queue.pop_front() {
        if !visited.insert(key.clone()) {
            continue;
        }
        if matches!(op, "context" | "references" | "callers" | "definition")
            && level < 3
            && visited.len() < 16
        {
            // Aliases are navigation hints only. Check their source before following
            // either direction so hidden barrels cannot affect visible results.
            let mut aliases=db.prepare("SELECT src_path,spelling,hash FROM edges JOIN files ON files.path=src_path WHERE relation='ALIAS' AND (substr(spelling,1,instr(spelling,'=')-1)=?1 OR substr(spelling,instr(spelling,'=')+1)=?1) LIMIT 16")?;
            let mut rows = aliases.query([&key])?;
            while let Some(row) = rows.next()? {
                check()?;
                let path: String = row.get(0)?;
                let Ok(text) = read(&path) else { continue };
                if Sha256::digest(text.as_bytes())[..] != row.get::<_, Vec<u8>>(2)?[..] {
                    stale = true;
                    continue;
                }
                let pair: String = row.get(1)?;
                if let Some((from, to)) = pair.split_once('=') {
                    if queue.len() >= 16 {
                        truncated = true;
                        break;
                    }
                    queue.push_back((if key == from { to } else { from }.to_owned(), level + 1));
                }
            }
        }
        let mut queries = vec![];
        if op=="symbols" && key.strip_suffix('*').is_some_and(|s|!s.is_empty() && !s.contains(['*','?','['])) {
            queries.push("SELECT path,id,name,kind,start_byte,signature,'DECLARES',name,NULL,'exact' FROM symbols WHERE name GLOB ?1 LIMIT 257".to_string());
        } else if matches!(op, "definition" | "symbols" | "context") {
            queries.push("SELECT path,id,name,kind,start_byte,signature,'DECLARES',name,NULL,'exact' FROM symbols WHERE name=?1 OR id=?1 OR path=?1 LIMIT 257".to_string());
        }
        let filter = match op {
            "status" | "definition" | "symbols" => None,
            "context" | "callers" => Some("e.relation='CALLS' AND e.spelling=?1"),
            "references" => Some(
                "e.spelling=?1 AND e.relation IN ('CALLS','REFERENCES','IMPLEMENTS','EXPORTS')",
            ),
            "callees" => Some(
                "e.relation='CALLS' AND (e.src_path,e.src) IN (SELECT path,id FROM symbols WHERE name=?1 OR id=?1 OR path=?1)",
            ),
            "dependencies" => Some("e.relation='IMPORTS' AND e.src_path=?1"),
            "dependents" => Some("e.relation='IMPORTS' AND e.dst_path=?1"),
            _ => return Err("Unknown operation".into()),
        };
        if let Some(filter) = filter {
            queries.push(format!("SELECT s.path,s.id,s.name,s.kind,e.site_start,s.signature,e.relation,e.spelling,e.dst_path,e.confidence FROM edges e JOIN symbols s ON s.path=e.src_path AND s.id=e.src WHERE {filter} LIMIT 257"));
        }
        for sql in queries {
            check()?;
            let mut stmt = db.prepare(&sql)?;
            let mut rows = stmt.query([&key])?;
            while let Some(row) = rows.next()? {
                check()?;
                if budget == 0 || items.len() >= limit {
                    truncated = true;
                    break 'walk;
                }
                budget -= 1;
                let path: String = row.get(0)?;
                let mut dst: Option<String> = row.get(8)?;
                for p in std::iter::once(&path).chain(dst.iter()) {
                    if sources.contains_key(p) {
                        continue;
                    }
                    if sources.len() >= 32 {
                        truncated = true;
                        break 'walk;
                    }
                    let expected: Vec<u8> =
                        db.query_row("SELECT hash FROM files WHERE path=?", [p], |r| r.get(0))?;
                    let source = read(p)
                        .ok()
                        .filter(|s| Sha256::digest(s.as_bytes())[..] == expected[..]);
                    stale |= source.is_none();
                    sources.insert(p.clone(), source);
                }
                let Some(text) = &sources[&path] else {
                    continue;
                };
                if dst.as_ref().is_some_and(|p| sources[p].is_none()) {
                    continue;
                }
                let start = usize::try_from(row.get::<_, i64>(4)?)?;
                let Some(prefix) = text.get(..start) else {
                    stale = true;
                    continue;
                };
                let line = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
                let name: String = row.get(2)?;
                let spelling: String = row.get(7)?;
                let relation: String = row.get(6)?;
                let mut confidence: String = row.get(9)?;
                if matches!(relation.as_str(), "CALLS" | "REFERENCES" | "IMPLEMENTS") {
                    // Re-evaluate targets in this snapshot, including unchanged callers.
                    // A method receiver requires type analysis, so leave it unresolved.
                    let mut matches=db.prepare_cached("SELECT path,hash FROM symbols JOIN files USING(path) WHERE name=?1 AND id!='@file' LIMIT 2")?;
                    let candidates = matches
                        .query_map([&spelling], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                        })?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    if candidates.len() > 1 {
                        confidence = "ambiguous".into();
                    } else if let Some((p, hash)) = candidates.first() {
                        let linked=p==&path || db.query_row("SELECT EXISTS(SELECT 1 FROM edges WHERE src_path=? AND relation='IMPORTS' AND dst_path=?)",rusqlite::params![path,p],|r|r.get::<_,bool>(0))?;
                        if linked
                            && !prefix.trim_end().ends_with('.')
                            && (p == &path
                                || read(p)
                                    .is_ok_and(|s| Sha256::digest(s.as_bytes())[..] == hash[..]))
                        {
                            confidence = "inferred".into();
                            dst = Some(p.clone());
                        }
                    }
                }
                // Supply one verified site for navigation without a follow-up file read.
                let line_start = prefix.rfind('\n').map_or(0, |i| i + 1);
                let site = text[line_start..].lines().next().filter(|s| s.len() <= 320);
                let item = json!({
                    "path":path, "id":row.get::<_,String>(1)?, "name":name,
                    "kind":row.get::<_,String>(3)?, "line":line, "byte":start,
                    "site":site, "signature":row.get::<_,String>(5)?,
                    "relation":relation, "spelling":spelling,
                    "target":dst, "confidence":confidence
                });
                bytes += item.to_string().len() + 1;
                if bytes > 16000 {
                    truncated = true;
                    break 'walk;
                }
                super::activity::page(&path,line,text);
                items.push(item);
                if level + 1 < depth {
                    let next = match op {
                        "dependencies" => dst,
                        "dependents" => Some(path),
                        "callers" => Some(name),
                        "callees" => Some(spelling),
                        _ => None,
                    };
                    if let Some(next) = next {
                        queue.push_back((next, level + 1));
                    }
                }
            }
        }
    }
    Ok(
        json!({"items":items,"truncated":truncated,"stale":stale,"coverage":"Rust and JS/TS syntax hints. Verify against source and search for missed references."}),
    )
}
