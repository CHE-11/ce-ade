// File nodes and import hints remain useful for incomplete source. These edges
// carry only the written module specifier, never a claim of semantic binding.
use super::storage::Result;
use regex::Regex;
use std::sync::LazyLock;

pub(super) const VERSION: &str = "module-hints-v1";
pub(super) struct Parsed {
    pub symbols: Vec<Declaration>,
    pub edges: Vec<Reference>,
}
pub(super) struct Declaration {
    pub key: String,
    pub kind: &'static str,
    pub name: String,
    pub start: usize,
    pub end: usize,
    pub signature: String,
    pub docs: String,
}
pub(super) struct Reference {
    pub source: String,
    pub spelling: String,
    pub relation: &'static str,
    pub start: usize,
    pub end: usize,
}

pub(super) fn parse(path: &str, text: &str) -> Result<Parsed> {
    static JS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?m)^[\t ]*(?:import[\t ]+(?:[^;\r\n'"]+?[\t ]+from[\t ]*)?|export[\t ]+[^;\r\n'"]+?[\t ]+from[\t ]*)["']([^'"\r\n]+)["']"#).unwrap()
    });
    static RUST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^[\t ]*(?:pub(?:\([^)\r\n]+\))?\s+)?mod\s+(\w+)\s*;").unwrap()
    });
    let regex = if path.ends_with(".rs") { &*RUST } else { &*JS };
    let mut parsed = Parsed {
        symbols: vec![Declaration {
            key: "@file".into(),
            kind: "file",
            name: path.rsplit('/').next().unwrap_or(path).into(),
            start: 0,
            end: text.len(),
            signature: String::new(),
            docs: String::new(),
        }],
        edges: Vec::new(),
    };
    for cap in regex.captures_iter(text).take(2048) {
        let site = cap.get(1).unwrap();
        if site.len() > 1024 {
            continue;
        }
        parsed.edges.push(Reference {
            source: "@file".into(),
            relation: "IMPORTS",
            spelling: site.as_str().into(),
            start: site.start(),
            end: site.end(),
        });
    }
    Ok(parsed)
}
