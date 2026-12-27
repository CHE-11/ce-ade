use super::{activity, service, storage::Result};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::Path};

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub(crate) struct Request {
    pub op: String,
    pub term: String,
    pub path: String,
    pub id: String,
    pub direction: String,
    pub offset: u32,
    pub language: String,
    pub kind: String,
    pub relation: String,
}
pub(crate) fn get(
    root: &Path,
    r: Request,
    read: impl Fn(&str) -> std::result::Result<String, String>,
) -> Result<Value> {
    if r.op == "clear" {
        activity::clear(root);
        return Ok(json!({"activity":[]}));
    }
    // Failed lookups are most useful when the index itself is unavailable.
    if r.op == "activity" {
        return Ok(json!({"activity": activity::list(root)}));
    }
    let Some((s, path)) = service::reader(root) else {
        return Ok(json!({"unavailable":true}));
    };
    let size = path.metadata()?.len();
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(std::time::Duration::from_millis(150))?;
    let tx = db.transaction()?;
    let generation: i64 = tx.query_row("SELECT generation FROM state", [], |r| r.get(0))?;
    if Some(generation) != s.generation {
        return Err("Generation changed".into());
    }
    let mut reply = execute(&tx, &r, read)?;
    if service::reader(root).is_none_or(|(now, _)| now.generation != Some(generation)) {
        return Err("Generation changed".into());
    }
    reply["generation"] = json!(generation);
    reply["size"] = json!(size);
    Ok(reply)
}

#[test]
fn activity_includes_unavailable_queries_without_an_index() {
    let root = Path::new("target/graph-offline-activity");
    let request = |op: &str| {
        get(root, Request { op: op.into(), ..Default::default() }, |_| unreachable!()).unwrap()
    };
    activity::measure(root, "agent", "session", "turn", &json!({"args":["context","f"]}), || {
        Ok(json!({"available":false}))
    }).unwrap();
    assert_eq!(request("activity")["activity"][0]["outcome"], "unavailable");
    request("clear");
    assert_eq!(request("activity")["activity"], json!([]));
}

#[test]
fn editor_columns_count_utf16_units() {
    assert_eq!(position("a\n🍎x", 6), Some((2, 3)));
    assert_eq!(position("a\n🍎x", 4), None);
}

fn position(text: &str, byte: usize) -> Option<(usize, usize)> {
    let before = text.get(..byte)?;
    Some((
        before.bytes().filter(|&b| b == b'\n').count() + 1,
        before.rsplit('\n').next()?.encode_utf16().count() + 1,
    ))
}

pub(super) fn execute(
    db: &Connection,
    r: &Request,
    read: impl Fn(&str) -> std::result::Result<String, String>,
) -> Result<Value> {
    if r.term.len() > 1024 {
        return Err("Invalid search".into());
    }
    let mut out = json!({"items":[],"links":[],"stats":{}});
    if r.op == "statistics" {
        for (key, sql) in [
            (
                "Kinds",
                "SELECT kind,count(*) FROM symbols WHERE id!='@file' GROUP BY kind",
            ),
            (
                "Relationships",
                "SELECT relation,count(*) FROM edges GROUP BY relation",
            ),
            (
                "Stored confidence",
                "SELECT confidence,count(*) FROM edges GROUP BY confidence",
            ),
            (
                "Language",
                "SELECT CASE WHEN path LIKE '%.rs' THEN 'Rust' WHEN path LIKE '%ts' OR path LIKE '%.tsx' THEN 'TypeScript' ELSE 'JavaScript' END,count(*) FROM symbols WHERE id!='@file' GROUP BY 1",
            ),
        ] {
            let mut st = db.prepare(sql)?;
            let mut rows = st.query([])?;
            while let Some(row) = rows.next()? {
                out["stats"][key][row.get::<_, String>(0)?] = json!(row.get::<_, i64>(1)?);
            }
        }
        return Ok(out);
    }
    let mut cache = HashMap::<String, Option<String>>::new();
    let mut stale = false;
    let mut symbol = |path: &str,
                      id: &str,
                      site: Option<usize>|
     -> Result<Option<(Value, usize, usize, bool)>> {
        let mut stmt=db.prepare_cached("SELECT name,kind,start_byte,signature,docs,hash FROM symbols JOIN files USING(path) WHERE path=? AND id=?")?;
        let mut rows = stmt.query([path, id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        if !cache.contains_key(path) {
            if cache.len() >= 80 {
                return Ok(None);
            }
            let hash: Vec<u8> = row.get(5)?;
            let data = read(path)
                .ok()
                .filter(|s| Sha256::digest(s.as_bytes())[..] == hash[..]);
            if data.is_none() {
                stale = true;
            }
            cache.insert(path.into(), data);
        }
        let Some(text) = &cache[path] else {
            return Ok(None);
        };
        let byte = usize::try_from(row.get::<_, i64>(2)?)?;
        let Some((line, column)) = position(text, byte) else {
            return Ok(None);
        };
        let pos = site.unwrap_or(byte);
        let Some((l, c)) = position(text, pos) else {
            return Ok(None);
        };
        Ok(Some((
            json!({"path":path,"id":id,"name":row.get::<_,String>(0)?,"kind":row.get::<_,String>(1)?,"signature":row.get::<_,String>(3)?,"docs":row.get::<_,String>(4)?,"line":line,"column":column}),
            l,
            c,
            text[..pos].trim_end().ends_with('.'),
        )))
    };
    if r.op == "location" {
        // The primary key is already known. Avoid the ranked project scan.
        if let Some((item, ..)) = symbol(&r.path, &r.id, None)? {
            out["items"] = json!([item]);
        }
    } else if r.op == "search" {
        let mut st=db.prepare("SELECT path,id FROM symbols WHERE (?2='' OR path=?2) AND (?3='' OR id=?3) AND (?4='' OR kind=?4) AND (?5='' OR path LIKE '%.'||?5) AND (instr(lower(name),lower(?1)) OR instr(lower(path),lower(?1))) ORDER BY name=?1 COLLATE NOCASE DESC,path=?1 COLLATE NOCASE DESC,instr(lower(name),lower(?1))=1 DESC,kind='file' DESC,path,start_byte,id LIMIT 41 OFFSET ?6")?;
        let mut rows = st.query(params![r.term, r.path, r.id, r.kind, r.language, r.offset])?;
        let mut i = 0;
        while let Some(row) = rows.next()? {
            if i == 40 {
                out["next"] = json!(r.offset.saturating_add(i));
                break;
            }
            i += 1;
            if let Some((v, ..)) =
                symbol(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?, None)?
            {
                out["items"].as_array_mut().unwrap().push(v)
            }
        }
    } else if r.op == "links" {
        let Some((center, ..)) = symbol(&r.path, &r.id, None)? else {
            return Ok(json!({"stale":true}));
        };
        let incoming = r.direction == "in";
        let condition = if incoming {
            if r.id == "@file" {
                "dst_path=?1 AND dst=?2"
            } else {
                "spelling=?3 AND relation IN ('CALLS','REFERENCES','IMPLEMENTS','DECLARES','EXPORTS')"
            }
        } else {
            "src_path=?1 AND src=?2"
        };
        let sql = format!(
            "SELECT src_path,src,relation,spelling,site_start,dst_path,dst,confidence FROM edges WHERE {condition} AND (?4='' OR relation=?4) ORDER BY rowid LIMIT 21 OFFSET ?5"
        );
        let mut st = db.prepare(&sql)?;
        let mut rows = st.query(params![
            r.path,
            r.id,
            center["name"].as_str(),
            r.relation,
            r.offset
        ])?;
        let mut i = 0;
        while let Some(row) = rows.next()? {
            if i == 20 {
                out["next"] = json!(r.offset.saturating_add(i));
                break;
            }
            i += 1;
            let path: String = row.get(0)?;
            let id: String = row.get(1)?;
            let rel: String = row.get(2)?;
            let spelling: String = row.get(3)?;
            let site_byte: Option<i64> = row.get(4)?;
            let site = site_byte.and_then(|x| usize::try_from(x).ok());
            let Some((source, line, column, receiver)) = symbol(&path, &id, site)? else {
                continue;
            };
            let mut confidence: String = row.get(7)?;
            let mut target = None;
            let mut candidates = vec![];
            if let (Some(p), Some(k)) = (
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ) {
                let Some((v, ..)) = symbol(&p, &k, None)? else {
                    continue;
                };
                target = Some(v)
            } else if matches!(
                rel.as_str(),
                "DECLARES" | "EXPORTS" | "CALLS" | "REFERENCES" | "IMPLEMENTS"
            ) {
                // DECLARES records the name token inside its own declaration.
                // Calls and references have use sites, so keep their candidate sets.
                let sql = match rel.as_str() {
                    "DECLARES" => "SELECT path,id FROM symbols WHERE name=?1 AND path=?2
                        AND id!='@file' AND start_byte<=?3 AND end_byte>?3
                        ORDER BY start_byte DESC LIMIT 1",
                    "EXPORTS" => "SELECT path,id FROM symbols WHERE name=?1
                        AND path=?2 AND id!='@file' LIMIT 4",
                    _ => "SELECT path,id FROM symbols WHERE name=?1 AND id!='@file' LIMIT 4",
                };
                let mut find = db.prepare_cached(sql)?;
                let mut found = match rel.as_str() {
                    "DECLARES" => find.query(params![spelling, path, site_byte])?,
                    "EXPORTS" => find.query(params![spelling, path])?,
                    _ => find.query(params![spelling])?,
                };
                let mut count = 0;
                while let Some(f) = found.next()? {
                    count += 1;
                    if let Some((v, ..)) =
                        symbol(&f.get::<_, String>(0)?, &f.get::<_, String>(1)?, None)?
                    {
                        candidates.push(v)
                    }
                }
                if count > 1 {
                    confidence = "ambiguous".into()
                } else if !receiver && let Some(v) = candidates.first() {
                    let dest = v["path"].as_str().unwrap_or("");
                    let linked=dest==path||db.query_row("SELECT EXISTS(SELECT 1 FROM edges WHERE src_path=? AND dst_path=? AND relation='IMPORTS')",[path.as_str(),dest],|r|r.get::<_,bool>(0))?;
                    if linked {
                        confidence = if rel == "DECLARES" {
                            "exact"
                        } else {
                            "inferred"
                        }
                        .into();
                        target = candidates.pop();
                    }
                }
                if incoming
                    && target
                        .as_ref()
                        .is_some_and(|v| v["path"] != r.path || v["id"] != r.id)
                {
                    continue;
                }
            }
            out["links"].as_array_mut().unwrap().push(json!({"source":source,"target":target,"candidates":candidates,"line":line,"column":column,"confidence":confidence,"relation":rel,"spelling":spelling}));
        }
    } else {
        return Err("Unknown operation".into());
    }
    out["stale"] = json!(stale);
    Ok(out)
}
