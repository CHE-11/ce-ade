//! Reads what the index needs from one Markdown note.
//!
//! The rules match frontend/src/lib/knowledge-wiki.ts, so a link or tag means the same in both places.
use regex::Regex;
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;

static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!?\[\[([^\]|#\n]+)(?:#[^\]|\n]+)?(?:\|[^\]\n]+)?\]\]").unwrap());
static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?:^|[^\p{L}\p{N}_/-])#([\p{L}\p{N}_/-]+)").unwrap());
static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#{1,6}\s+(.+?)\s*$").unwrap());
static TASK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*[-*+]\s+\[([ xX])\]\s+(.*)$").unwrap());
static PAIR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$").unwrap());

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(super) struct Task {
    pub text: String,
    pub done: bool,
    pub line: usize,
}

/// Lines from one heading to the next. Text before the first heading has an empty heading.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Section {
    pub heading: String,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Debug, Default)]
pub(super) struct Note {
    pub title: String,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub links: Vec<String>,
    pub tasks: Vec<Task>,
    pub sections: Vec<Section>,
}

pub(super) fn title(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let lower = name.to_ascii_lowercase();
    let end = [".md", ".markdown", ".mdx"].iter().find(|end| lower.ends_with(*end)).map_or(0, |end| end.len());
    name[..name.len() - end].to_owned()
}

fn unquote(value: &str) -> &str {
    let value = value.trim();
    ['"', '\''].iter().find_map(|quote| value.strip_prefix(*quote)?.strip_suffix(*quote)).unwrap_or(value)
}

/// One frontmatter value. `list` is false for a plain value, which `values` holds alone.
struct Entry {
    values: Vec<String>,
    list: bool,
}

/// Frontmatter by key, and how many lines it takes.
fn frontmatter(lines: &[&str]) -> (HashMap<String, Entry>, usize) {
    let mut data = HashMap::new();
    if lines.first() != Some(&"---") {
        return (data, 0);
    }
    let Some(end) = lines.iter().skip(1).position(|line| *line == "---").map(|at| at + 1) else {
        return (data, 0);
    };
    let mut index = 1;
    while index < end {
        let pair = PAIR.captures(lines[index]);
        index += 1;
        let Some(pair) = pair else { continue };
        let raw = pair[2].trim();
        let entry = if raw.is_empty() {
            let mut values = Vec::new();
            while index < end && let Some(item) = lines[index].trim_start().strip_prefix("- ") {
                values.push(unquote(item).to_owned());
                index += 1;
            }
            Entry { values, list: true }
        } else if let Some(items) = raw.strip_prefix('[').and_then(|raw| raw.strip_suffix(']')) {
            Entry { values: items.split(',').map(|item| unquote(item).to_owned()).filter(|item| !item.is_empty()).collect(), list: true }
        } else {
            Entry { values: vec![unquote(raw).to_owned()], list: false }
        };
        data.insert(pair[1].to_owned(), entry);
    }
    (data, end + 1)
}

/// The line with inline code blanked out, so links and tags in it do not count.
fn outside_code(line: &str) -> String {
    let mut text = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(open) = rest.find('`') {
        let Some(close) = rest[open + 1..].find('`') else { break };
        text.push_str(&rest[..open]);
        text.push(' ');
        rest = &rest[open + close + 2..];
    }
    text + rest
}

/// The opening run of a code fence, such as "```".
fn fence_run(line: &str) -> Option<String> {
    let mark = line.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
    let run: String = line.chars().take_while(|other| *other == mark).collect();
    (run.len() > 2).then_some(run)
}

pub(super) fn parse(path: &str, source: &str) -> Note {
    let lines: Vec<&str> = source.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).collect();
    let (data, body) = frontmatter(&lines);
    let mut note = Note { title: title(path), ..Default::default() };
    if let Some(entry) = data.get("title").filter(|entry| !entry.list && !entry.values[0].is_empty()) {
        note.title.clone_from(&entry.values[0]);
    }
    let listed = |names: [&str; 2], split: &[char]| -> Vec<String> {
        let Some(entry) = names.iter().find_map(|name| data.get(*name)) else { return Vec::new() };
        if entry.list {
            return entry.values.clone();
        }
        entry.values[0].split(split).map(str::trim).filter(|item| !item.is_empty()).map(str::to_owned).collect()
    };
    note.aliases = listed(["aliases", "alias"], &[',']);
    let mut tags: BTreeSet<String> = listed(["tags", "tag"], &[',', ' ', '\t']).into_iter()
        .map(|tag| tag.trim_start_matches('#').to_owned()).filter(|tag| !tag.is_empty()).collect();
    let mut links = BTreeSet::new();
    let mut headings: Vec<(usize, String)> = Vec::new();
    let mut fence: Option<String> = None;
    for (index, line) in lines.iter().enumerate() {
        let run = fence_run(line);
        if let Some(open) = &fence {
            if run.is_some_and(|run| run.starts_with(open.as_str())) {
                fence = None;
            }
            continue;
        }
        if run.is_some() {
            fence = run;
            continue;
        }
        let visible = outside_code(line);
        links.extend(LINK.captures_iter(&visible).map(|found| found[1].trim().to_owned()));
        if index < body {
            continue;
        }
        tags.extend(TAG.captures_iter(&visible).map(|found| found[1].to_owned()));
        if let Some(found) = HEADING.captures(line) {
            headings.push((index, found[1].to_owned()));
        }
        if let Some(found) = TASK.captures(line) {
            note.tasks.push(Task { text: found[2].to_owned(), done: &found[1] != " ", line: index + 1 });
        }
    }
    let mut starts = vec![(0, String::new())];
    starts.extend(headings);
    for (at, (start, heading)) in starts.iter().enumerate() {
        let end = starts.get(at + 1).map_or(lines.len(), |next| next.0);
        let text = lines[*start..end].join("\n");
        if !text.trim().is_empty() {
            note.sections.push(Section { heading: heading.clone(), start: start + 1, end, text });
        }
    }
    note.tags = tags.into_iter().collect();
    note.links = links.into_iter().collect();
    note
}

/// Finds the note a wiki link names, with the same preferences as `wikiResolver`.
pub(super) struct Resolver {
    paths: HashMap<String, String>,
    aliases: HashMap<String, String>,
    titles: HashMap<String, Vec<String>>,
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

impl Resolver {
    pub fn new<'a>(notes: impl Iterator<Item = (&'a str, &'a [String])>) -> Self {
        let mut found = Self { paths: HashMap::new(), aliases: HashMap::new(), titles: HashMap::new() };
        for (path, aliases) in notes {
            found.paths.insert(path.to_lowercase(), path.to_owned());
            found.titles.entry(title(path).to_lowercase()).or_default().push(path.to_owned());
            for alias in aliases {
                found.aliases.insert(alias.to_lowercase(), path.to_owned());
            }
        }
        found
    }

    pub fn resolve(&self, from: &str, target: &str) -> Option<&str> {
        let wanted = target.replace('\\', "/");
        let wanted = wanted.strip_prefix("./").unwrap_or(&wanted).trim().to_lowercase();
        if wanted.is_empty() {
            return None;
        }
        let folder = parent(from).to_lowercase();
        let names = if super::is_note(&wanted) { vec![wanted.clone()] } else { vec![wanted.clone(), format!("{wanted}.md"), format!("{wanted}.markdown")] };
        let near = names.iter().filter(|_| !folder.is_empty()).map(|name| format!("{folder}/{name}"));
        if let Some(path) = near.chain(names.iter().cloned()).find_map(|name| self.paths.get(&name)) {
            return Some(path);
        }
        let name = title(&wanted);
        if let Some(path) = self.aliases.get(&wanted).or_else(|| self.aliases.get(&name)) {
            return Some(path);
        }
        let matches = self.titles.get(&name)?;
        matches.iter().find(|path| parent(path) == parent(from))
            .or_else(|| matches.iter().min_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b))))
            .map(String::as_str)
    }
}
