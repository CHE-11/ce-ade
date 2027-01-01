use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    path::Path,
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
type Pages = HashMap<(String, usize), usize>;
thread_local! {static PAGES:RefCell<Option<Pages>>=const{RefCell::new(None)};}
static LOG: Mutex<VecDeque<(String, Value, Pages)>> = Mutex::new(VecDeque::new());
pub(super) fn page(path: &str, line: usize, text: &str) {
    PAGES.with_borrow_mut(|pages| {
        if let Some(map) = pages {
            let n = (line - 1) / 80;
            map.entry((path.into(), n)).or_insert_with(|| {
                text.lines()
                    .skip(n * 80)
                    .take(80)
                    .map(str::len)
                    .map(|l| l + 1)
                    .sum::<usize>()
                    .saturating_sub(1)
            });
        }
    })
}
pub(crate) fn measure(
    root: &Path,
    agent: &str,
    session: &str,
    turn: &str,
    call: &Value,
    read: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    let start = Instant::now();
    PAGES.set(Some(Pages::new()));
    let result = read();
    let pages = PAGES.take().unwrap_or_default();
    let v = result.as_ref().unwrap_or(&Value::Null);
    let count = v["items"].as_array().map_or(0, Vec::len);
    let outcome = match &result {
        Err(e) if e.to_lowercase().contains("cancel") => "cancelled",
        Err(_) => "failed",
        Ok(_) if v["available"] != true => "unavailable",
        _ => "success",
    };
    let term = call["args"][1].as_str().unwrap_or("");
    let target = if term.len() <= 256
        && term
            .chars()
            .all(|c| c.is_alphanumeric() || "_@./$-:#*".contains(c))
    {
        term
    } else {
        ""
    };
    let op = call["args"][0]
        .as_str()
        .filter(|s| {
            matches!(
                *s,
                "status"
                    | "symbols"
                    | "definition"
                    | "context"
                    | "references"
                    | "callers"
                    | "callees"
                    | "dependencies"
                    | "dependents"
            )
        })
        .unwrap_or("unknown");
    let item = json!({"time":SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),"agent":agent,"session":session,"turn":turn,"op":op,"target":target,"count":count,"bytes":result.as_ref().ok().map_or(0,|v|v.to_string().len()),"ms":start.elapsed().as_millis(),"generation":v["generation"],"fresh":v["fresh"],"truncated":v["truncated"],"outcome":outcome,"baseline":null});
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    if log.len() >= 256 {
        log.pop_front();
    }
    log.push_back((
        crate::index::project_key(root),
        item,
        if count > 0 && v["fresh"] == true {
            pages
        } else {
            Pages::new()
        },
    ));
    result
}
// Attribute a source range once, to the last graph result in this turn
// covering at least one of its pages. No file contents enter the log.
pub(crate) fn source_read(
    root: &Path,
    agent: &str,
    session: &str,
    turn: &str,
    start: u64,
    result: &Value,
) {
    let key = crate::index::project_key(root);
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let files = result
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(result));
    for file in files {
        let (Some(path), Some(lines)) = (file["path"].as_str(), file["lines"].as_array()) else {
            continue;
        };
        if lines.is_empty() {
            continue;
        }
        let first = start.saturating_sub(1);
        let last = first.saturating_add(lines.len() as u64 - 1);
        for (p, row, pages) in log.iter_mut().rev() {
            if *p == key
                && row["turn"] == turn
                && row["agent"] == agent
                && row["session"] == session
                && pages
                    .keys()
                    .any(|(f, n)| f == path && (first / 80..=last / 80).contains(&(*n as u64)))
            {
                let bytes = lines
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::len)
                    .sum::<usize>()
                    + lines.len()
                    - 1;
                row["reads"] = json!(row["reads"].as_u64().unwrap_or(0) + bytes as u64);
                break;
            }
        }
    }
}

#[test]
fn project_history_deduplicates_pages_and_clears() {
    let root = Path::new("target/activity-fixture");
    for _ in 0..2 {
        measure(
            root,
            "agent",
            "session",
            "turn",
            &json!({"args":["definition","f"]}),
            || {
                page("a.rs", 1, "abc");
                page("a.rs", 2, "abc");
                Ok(json!({"fresh":true,"available":true,"items":[1]}))
            },
        )
        .unwrap();
    }
    source_read(
        root,
        "agent",
        "session",
        "turn",
        1,
        &json!([{"path":"a.rs","lines":["🍎","y"]}]),
    );
    let rows = list(root);
    assert_eq!(rows[0]["reads"], 6);
    assert!(rows[1]["reads"].is_null());
    assert_eq!(rows[0]["baseline"], 3);
    assert_eq!(rows[0]["unique"], 0);
    assert_eq!(rows[1]["unique"], 3);
    assert_eq!(list(Path::new("target/other-fixture")), json!([]));
    clear(root);
    assert_eq!(list(root), json!([]));
}

pub(super) fn clear(root: &Path) {
    let key = crate::index::project_key(root);
    LOG.lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(p, ..)| p != &key);
}
pub(super) fn list(root: &Path) -> Value {
    let key = crate::index::project_key(root);
    let mut seen = std::collections::HashSet::new();
    let mut entries = vec![];
    for (_, v, pages) in LOG
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(p, ..)| p == &key)
    {
        let mut row = v.clone();
        if !pages.is_empty() {
            row["baseline"] = json!(pages.values().sum::<usize>());
            row["unique"] = json!(
                pages
                    .iter()
                    .filter(|(k, _)| seen.insert((
                        v["agent"].clone(),
                        v["session"].clone(),
                        v["turn"].clone(),
                        v["generation"].clone(),
                        (*k).clone()
                    )))
                    .map(|(_, n)| *n)
                    .sum::<usize>()
            );
        }
        entries.push(row)
    }
    entries.reverse();
    json!(entries)
}
