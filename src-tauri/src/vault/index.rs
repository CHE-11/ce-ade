//! A full-text index of the vault's notes in SQLite. It is a cache: a lost or damaged file is built again.
use super::note::{self, Resolver, Task};
use super::{MAX_NOTE_BYTES, hidden, is_note, mtime, relative, trash_folder, under};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params, params_from_iter};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

const VERSION: i64 = 1;
const SCHEMA: &str = "
CREATE TABLE notes(
    id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
    aliases TEXT NOT NULL, tags TEXT NOT NULL, links TEXT NOT NULL, tasks TEXT NOT NULL,
    mtime INTEGER NOT NULL, size INTEGER NOT NULL,
    open_tasks INTEGER NOT NULL, done_tasks INTEGER NOT NULL,
    low_path TEXT NOT NULL, low_title TEXT NOT NULL, low_tags TEXT NOT NULL, low_tasks TEXT NOT NULL, low_text TEXT NOT NULL
);
CREATE TABLE sections(id INTEGER PRIMARY KEY, note INTEGER NOT NULL, heading TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL);
CREATE INDEX section_note ON sections(note);
CREATE VIRTUAL TABLE section_text USING fts5(title, aliases, tags, heading, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
";
/// How much a match counts in: title, aliases, tags, heading, body.
const WEIGHTS: &str = "8.0, 6.0, 4.0, 3.0, 1.0";
const MAX_SECTIONS: usize = 600;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hit {
    pub path: String,
    pub title: String,
    pub heading: String,
    pub line: usize,
    pub end_line: usize,
    pub snippet: String,
    pub score: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Match {
    /// Every word must appear, as in the search box.
    All,
    /// Any word can match, for a question in plain language. Fields and exclusions still apply.
    Any,
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let mut db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "NORMAL")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != VERSION {
        tx.execute_batch("DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS sections; DROP TABLE IF EXISTS section_text;")?;
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "user_version", VERSION)?;
    }
    tx.commit()?;
    Ok(db)
}

fn damaged(error: &rusqlite::Error) -> bool {
    matches!(error.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase))
}

/// Runs `work` on the index. A damaged file is replaced and filled again first.
pub(super) fn with<T>(path: &Path, root: &Path, work: impl Fn(&mut Connection) -> rusqlite::Result<T>) -> Result<T, String> {
    let failed = |error: rusqlite::Error| format!("The vault index could not be read: {error}");
    std::fs::create_dir_all(path.parent().ok_or("The vault index has no folder.")?).map_err(|error| error.to_string())?;
    match connect(path).and_then(|mut db| work(&mut db)) {
        Err(error) if damaged(&error) => {
            for suffix in ["-wal", "-shm", ""] {
                let mut file = path.as_os_str().to_owned();
                file.push(suffix);
                match std::fs::remove_file(&file) {
                    Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(format!("The vault index is damaged and could not be replaced: {error}")),
                    _ => {}
                }
            }
            let mut db = connect(path).map_err(failed)?;
            fill(&mut db, root).map_err(failed)?;
            work(&mut db).map_err(failed)
        }
        result => result.map_err(failed),
    }
}

/// The vault's notes with their time and size. Git's ignore files inside the vault apply, as in the file list.
fn walk(root: &Path) -> HashMap<String, (u64, u64)> {
    let trash = trash_folder(root);
    let base = root.to_owned();
    ignore::WalkBuilder::new(root)
        .hidden(false)
        .parents(false)
        .git_global(false)
        .require_git(false)
        .filter_entry(move |entry| {
            entry.depth() == 0 || relative(&base, entry.path()).is_some_and(|path| !hidden(&path) && !under(&path, &trash))
        })
        .build()
        .flatten()
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let path = relative(root, entry.path()).filter(|path| is_note(path))?;
            let meta = entry.metadata().ok()?;
            (meta.len() <= MAX_NOTE_BYTES).then(|| (path, (mtime(&meta), meta.len())))
        })
        .collect()
}

fn remove(db: &Connection, path: &str) -> rusqlite::Result<usize> {
    let Some(id) = db.query_row("SELECT id FROM notes WHERE path=?1", [path], |row| row.get::<_, i64>(0)).optional()? else {
        return Ok(0);
    };
    db.prepare_cached("DELETE FROM section_text WHERE rowid IN (SELECT id FROM sections WHERE note=?1)")?.execute([id])?;
    db.prepare_cached("DELETE FROM sections WHERE note=?1")?.execute([id])?;
    db.prepare_cached("DELETE FROM notes WHERE id=?1")?.execute([id])
}

fn json(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "[]".into())
}

fn add(db: &Connection, root: &Path, path: &str, (time, size): (u64, u64)) -> rusqlite::Result<usize> {
    let removed = remove(db, path)?;
    let Some((text, _)) = std::fs::read(root.join(path)).ok().and_then(|bytes| crate::fs_edit::decode(&bytes)) else {
        return Ok(removed);
    };
    let note = note::parse(path, &text);
    let done = note.tasks.iter().filter(|task| task.done).count();
    let tasks = note.tasks.iter().map(|task| task.text.as_str()).collect::<Vec<_>>().join("\n");
    db.prepare_cached("INSERT INTO notes(path,title,aliases,tags,links,tasks,mtime,size,open_tasks,done_tasks,low_path,low_title,low_tags,low_tasks,low_text)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)")?
        .execute(params![
            path, note.title, json(&note.aliases), json(&note.tags), json(&note.links), json(&note.tasks), time as i64, size as i64,
            (note.tasks.len() - done) as i64, done as i64, path.to_lowercase(), note.title.to_lowercase(),
            note.tags.join("\n").to_lowercase(), tasks.to_lowercase(), text.to_lowercase(),
        ])?;
    let id = db.last_insert_rowid();
    let (aliases, tags) = (note.aliases.join("\n"), note.tags.join("\n"));
    if note.sections.is_empty() {
        // An empty note is still found by its name.
        section(db, id, "", 1, 1, &note.title, &aliases, &tags, "")?;
    }
    for part in &note.sections {
        section(db, id, &part.heading, part.start, part.end, &note.title, &aliases, &tags, &part.text)?;
    }
    Ok(1)
}

#[allow(clippy::too_many_arguments)]
fn section(db: &Connection, note: i64, heading: &str, start: usize, end: usize, title: &str, aliases: &str, tags: &str, body: &str) -> rusqlite::Result<()> {
    db.prepare_cached("INSERT INTO sections(note,heading,start,end) VALUES(?1,?2,?3,?4)")?.execute(params![note, heading, start as i64, end as i64])?;
    db.prepare_cached("INSERT INTO section_text(rowid,title,aliases,tags,heading,body) VALUES(?1,?2,?3,?4,?5,?6)")?
        .execute(params![db.last_insert_rowid(), title, aliases, tags, heading, body])?;
    Ok(())
}

/// Compares every note's time and size with the index, and reads only those that differ.
fn fill(db: &mut Connection, root: &Path) -> rusqlite::Result<usize> {
    let disk = walk(root);
    let saved: HashMap<String, (u64, u64)> = db.prepare("SELECT path,mtime,size FROM notes")?
        .query_map([], |row| Ok((row.get(0)?, (row.get::<_, i64>(1)? as u64, row.get::<_, i64>(2)? as u64))))?
        .collect::<rusqlite::Result<_>>()?;
    let changed: Vec<_> = disk.iter().filter(|(path, stamp)| saved.get(*path) != Some(stamp)).collect();
    let gone: Vec<_> = saved.keys().filter(|path| !disk.contains_key(*path)).collect();
    if changed.is_empty() && gone.is_empty() {
        return Ok(0);
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut count = 0;
    for path in gone {
        count += remove(&tx, path)?;
    }
    for (path, stamp) in changed {
        count += add(&tx, root, path, *stamp)?;
    }
    tx.commit()?;
    Ok(count)
}

/// Brings the index up to date and returns how many notes changed in it.
/// With `paths`, only those files are read. A new note or a changed folder needs the full comparison.
pub(super) fn update(path: &Path, root: &Path, paths: Option<&[String]>) -> Result<usize, String> {
    let trash = trash_folder(root);
    let paths = paths.map(|paths| {
        paths.iter().map(|path| path.replace('\\', "/")).filter(|path| !path.is_empty() && !hidden(path) && !under(path, &trash)).collect::<HashSet<_>>()
    });
    with(path, root, |db| {
        let Some(paths) = &paths else { return fill(db, root) };
        let mut known = Vec::new();
        for path in paths {
            let meta = root.join(path).symlink_metadata().ok();
            let indexed = db.query_row("SELECT 1 FROM notes WHERE path=?1", [path], |_| Ok(())).optional()?.is_some();
            match meta {
                Some(meta) if meta.is_file() && indexed && meta.len() <= MAX_NOTE_BYTES => known.push((path, Some((mtime(&meta), meta.len())))),
                Some(meta) if meta.is_file() && !is_note(path) && !path.ends_with(".gitignore") => {}
                Some(_) => return fill(db, root),
                None => known.push((path, None)),
            }
        }
        if known.is_empty() {
            return Ok(0);
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut count = 0;
        for (path, stamp) in known {
            if let Some(stamp) = stamp {
                count += add(&tx, root, path, stamp)?;
                continue;
            }
            // A removed folder is reported once, without the notes that were in it.
            let gone: Vec<String> = tx.prepare_cached("SELECT path FROM notes WHERE path=?1 OR substr(path,1,length(?1)+1)=?1||'/'")?
                .query_map([path], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            for path in gone {
                count += remove(&tx, &path)?;
            }
        }
        tx.commit()?;
        Ok(count)
    })
}

#[derive(Debug, PartialEq, Eq)]
enum Kind {
    Term,
    Phrase,
    Field(&'static str),
}

#[derive(Debug, PartialEq, Eq)]
struct Token {
    kind: Kind,
    value: String,
    exclude: bool,
}

/// The same syntax as `tokenize` in knowledge-search.ts.
fn tokenize(query: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut rest = query.trim();
    while !rest.is_empty() {
        let exclude = rest.len() > 1 && rest.starts_with('-') && !rest[1..].starts_with(' ');
        if exclude {
            rest = &rest[1..];
        }
        if let Some(open) = rest.strip_prefix('"') {
            let end = open.find('"').unwrap_or(open.len());
            tokens.push(Token { kind: Kind::Phrase, value: open[..end].to_lowercase(), exclude });
            rest = open.get(end + 1..).unwrap_or_default().trim_start();
            continue;
        }
        let end = rest.find(' ').unwrap_or(rest.len());
        let raw = &rest[..end];
        let field = raw.split_once(':').filter(|(_, value)| !value.is_empty())
            .and_then(|(name, value)| Some((["tag", "path", "file", "task", "line"].into_iter().find(|field| name.eq_ignore_ascii_case(field))?, value)));
        let (kind, value) = field.map_or((Kind::Term, raw), |(name, value)| (Kind::Field(name), value));
        tokens.push(Token { kind, value: value.to_lowercase(), exclude });
        rest = rest[end..].trim_start();
    }
    tokens.retain(|token| !token.value.is_empty());
    tokens
}

/// The SQL test for one token, with its value as the next parameter.
fn condition(token: &Token, values: &mut Vec<String>) -> String {
    let mut has = |columns: &[&str], value: &str| {
        values.push(value.to_owned());
        let at = values.len();
        format!("({})", columns.iter().map(|column| format!("instr({column}, ?{at})>0")).collect::<Vec<_>>().join(" OR "))
    };
    let test = match token.kind {
        Kind::Field("tag") => has(&["low_tags"], token.value.trim_start_matches('#')),
        Kind::Field("path") => has(&["low_path"], &token.value),
        Kind::Field("file") => {
            // The title or the file name, without the folder.
            values.push(token.value.clone());
            let at = values.len();
            format!("(instr(low_title, ?{at})>0 OR instr(replace(low_path, rtrim(low_path, replace(low_path, '/', '')), ''), ?{at})>0)")
        }
        Kind::Field("task") => match token.value.as_str() {
            "done" | "complete" | "completed" | "true" | "x" => "done_tasks>0".into(),
            "open" | "todo" | "false" | "incomplete" => "open_tasks>0".into(),
            _ => has(&["low_tasks"], &token.value),
        },
        Kind::Field(_) => has(&["low_text"], &token.value),
        Kind::Term | Kind::Phrase => has(&["low_title", "low_path", "low_tags", "low_text"], &token.value),
    };
    if token.exclude { format!("NOT {test}") } else { test }
}

fn list(text: &str) -> Vec<String> {
    serde_json::from_str(text).unwrap_or_default()
}

pub(super) struct Row {
    pub path: String,
    pub title: String,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub links: Vec<String>,
}

pub(super) fn rows(db: &Connection) -> rusqlite::Result<Vec<Row>> {
    db.prepare_cached("SELECT path,title,aliases,tags,links FROM notes ORDER BY path")?
        .query_map([], |row| {
            Ok(Row {
                path: row.get(0)?, title: row.get(1)?, aliases: list(&row.get::<_, String>(2)?),
                tags: list(&row.get::<_, String>(3)?), links: list(&row.get::<_, String>(4)?),
            })
        })?
        .collect()
}

pub(super) fn resolver(rows: &[Row]) -> Resolver {
    Resolver::new(rows.iter().map(|row| (row.path.as_str(), row.aliases.as_slice())))
}

pub(super) fn tasks(db: &Connection) -> rusqlite::Result<Vec<(String, Vec<Task>)>> {
    db.prepare_cached("SELECT path,tasks FROM notes WHERE open_tasks+done_tasks>0 ORDER BY path")?
        .query_map([], |row| Ok((row.get(0)?, serde_json::from_str(&row.get::<_, String>(1)?).unwrap_or_default())))?
        .collect()
}

/// Notes linked with `current` in either direction.
pub(super) fn linked(rows: &[Row], resolver: &Resolver, current: &str) -> HashSet<String> {
    let mut found = HashSet::new();
    for row in rows {
        for target in row.links.iter().filter_map(|link| resolver.resolve(&row.path, link)) {
            if row.path == current && target != current {
                found.insert(target.to_owned());
            } else if target == current && row.path != current {
                found.insert(row.path.clone());
            }
        }
    }
    found
}

struct Candidate {
    note: i64,
    path: String,
    title: String,
    aliases: Vec<String>,
    tags: Vec<String>,
    score: f64,
    section: Option<i64>,
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|letter: char| !letter.is_alphanumeric()).filter(|word| !word.is_empty())
}

pub(super) fn search(path: &Path, root: &Path, query: &str, current: Option<&str>, mode: Match, limit: usize) -> Result<Vec<Hit>, String> {
    let tokens = tokenize(query);
    let current = current.map(|path| path.replace('\\', "/"));
    with(path, root, |db| {
        let found = find(db, &tokens, current.as_deref(), mode, limit)?;
        // A question whose words are only parts of longer words still deserves the exact search.
        if found.is_empty() && mode == Match::Any { find(db, &tokens, current.as_deref(), Match::All, limit) } else { Ok(found) }
    })
}

fn find(db: &Connection, tokens: &[Token], current: Option<&str>, mode: Match, limit: usize) -> rusqlite::Result<Vec<Hit>> {
    let mut values = Vec::new();
    let tests: Vec<String> = tokens.iter()
        .filter(|token| mode == Match::All || token.exclude || token.kind != Kind::Term)
        .map(|token| condition(token, &mut values)).collect();
    let filter = if tests.is_empty() { "1".to_owned() } else { tests.join(" AND ") };
    let mut candidates: HashMap<i64, Candidate> = db
        .prepare(&format!("SELECT id,path,title,aliases,tags FROM notes WHERE {filter}"))?
        .query_map(params_from_iter(&values), |row| {
            Ok(Candidate {
                note: row.get(0)?, path: row.get(1)?, title: row.get(2)?, aliases: list(&row.get::<_, String>(3)?),
                tags: list(&row.get::<_, String>(4)?), score: 0.0, section: None,
            })
        })?
        .map(|row| row.map(|row| (row.note, row)))
        .collect::<rusqlite::Result<_>>()?;

    let needles: Vec<&str> = tokens.iter().filter(|token| !token.exclude && !matches!(token.kind, Kind::Field("tag" | "path" | "file" | "task")))
        .map(|token| token.value.as_str()).collect();
    let terms: Vec<&str> = needles.iter().flat_map(|needle| words(needle)).collect::<HashSet<_>>().into_iter().collect();
    let mut matched = HashSet::new();
    if !terms.is_empty() {
        let query = terms.iter().map(|term| format!("\"{term}\"*")).collect::<Vec<_>>().join(" OR ");
        let mut statement = db.prepare_cached(&format!(
            "SELECT sections.note, sections.id, bm25(section_text, {WEIGHTS}), lower(section_text.heading||' '||section_text.body)
             FROM section_text JOIN sections ON sections.id=section_text.rowid
             WHERE section_text MATCH ?1 ORDER BY bm25(section_text, {WEIGHTS}) LIMIT {MAX_SECTIONS}"))?;
        let mut rows = statement.query([query])?;
        while let Some(row) = rows.next()? {
            let Some(candidate) = candidates.get_mut(&row.get(0)?) else { continue };
            let text: String = row.get(3)?;
            // One section that covers the question beats a long note that repeats a single word.
            let covered = terms.iter().filter(|term| text.contains(**term)).count() as f64 / terms.len() as f64;
            let score = -row.get::<_, f64>(2)? * (0.5 + covered) + covered * 2.0;
            if score > candidate.score || candidate.section.is_none() {
                candidate.score = score;
                candidate.section = Some(row.get(1)?);
            }
            matched.insert(candidate.note);
        }
    }
    if mode == Match::Any && !terms.is_empty() {
        candidates.retain(|note, _| matched.contains(note));
    }
    let near = match current {
        Some(current) if candidates.len() > 1 => {
            let rows = rows(db)?;
            linked(&rows, &resolver(&rows), current)
        }
        _ => HashSet::new(),
    };
    let wanted = needles.join(" ");
    for candidate in candidates.values_mut() {
        let has_all = |text: &str| !terms.is_empty() && terms.iter().all(|term| text.contains(term));
        let title = candidate.title.to_lowercase();
        if !wanted.is_empty() && title == wanted {
            candidate.score += 8.0;
        } else if has_all(&title) {
            candidate.score += 4.0;
        } else if candidate.aliases.iter().any(|alias| has_all(&alias.to_lowercase())) {
            candidate.score += 3.0;
        }
        if candidate.tags.iter().any(|tag| terms.contains(&tag.to_lowercase().as_str())) {
            candidate.score += 2.0;
        }
        if near.contains(&candidate.path) {
            candidate.score += 1.5;
        }
    }
    let mut ranked: Vec<Candidate> = candidates.into_values().collect();
    ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
    ranked.truncate(limit);
    ranked.into_iter().map(|candidate| hit(db, candidate, &needles, &terms)).collect()
}

/// Picks the line that shows why the note matched.
fn hit(db: &Connection, candidate: Candidate, needles: &[&str], terms: &[&str]) -> rusqlite::Result<Hit> {
    let mut statement = db.prepare_cached(
        "SELECT sections.heading, sections.start, sections.end, section_text.body FROM sections JOIN section_text ON section_text.rowid=sections.id
         WHERE sections.note=?1 AND (?2 IS NULL OR sections.id=?2) ORDER BY sections.start")?;
    let mut rows = statement.query(params![candidate.note, candidate.section])?;
    let mut best: Option<(usize, Hit)> = None;
    while let Some(row) = rows.next()? {
        let (heading, start, end, body): (String, i64, i64, String) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
        for (index, line) in body.lines().enumerate() {
            let low = line.to_lowercase();
            let count = 2 * needles.iter().filter(|needle| low.contains(**needle)).count() + terms.iter().filter(|term| low.contains(**term)).count();
            if line.trim().is_empty() || best.as_ref().is_some_and(|(most, _)| *most >= count) {
                continue;
            }
            best = Some((count, Hit {
                path: candidate.path.clone(), title: candidate.title.clone(), heading: heading.clone(),
                line: start as usize + index, end_line: end as usize, snippet: excerpt(line.trim(), needles, terms), score: candidate.score,
            }));
        }
    }
    Ok(best.map_or_else(
        || Hit { path: candidate.path.clone(), title: candidate.title.clone(), heading: String::new(), line: 1, end_line: 1, snippet: candidate.path, score: candidate.score },
        |(_, hit)| hit,
    ))
}

/// At most 200 characters of a line, around its first match.
fn excerpt(line: &str, needles: &[&str], terms: &[&str]) -> String {
    const LIMIT: usize = 200;
    let letters: Vec<char> = line.chars().collect();
    if letters.len() <= LIMIT {
        return line.to_owned();
    }
    let low: String = letters.iter().map(|letter| letter.to_lowercase().next().unwrap_or(*letter)).collect();
    let at = needles.iter().chain(terms).filter_map(|needle| low.find(needle)).min().map_or(0, |byte| low[..byte].chars().count());
    let start = at.saturating_sub(60).min(letters.len() - LIMIT);
    let text: String = letters[start..start + LIMIT].iter().collect();
    format!("{}{}{}", if start > 0 { "…" } else { "" }, text.trim(), if start + LIMIT < letters.len() { "…" } else { "" })
}
