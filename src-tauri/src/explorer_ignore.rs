use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub folder: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub path: String,
    pub agent: bool,
    pub suggestion: bool,
}

pub fn marks(root: &Path, entries: Vec<Entry>, always_ignore: &str) -> Vec<Mark> {
    let agent = crate::agent_ignore::matcher(root);
    let suggestions = crate::suggestion_ignore::matcher(root, always_ignore).ok();
    entries.into_iter().filter_map(|entry| {
        let path = Path::new(&entry.path);
        if entry.path.is_empty() || path.components().any(|c| !matches!(c, Component::Normal(_))) {
            return None;
        }
        let agent = agent(&entry.path, entry.folder);
        let suggestion = suggestions.as_ref().is_some_and(|ignored| ignored(path, entry.folder));
        (agent || suggestion).then_some(Mark { path: entry.path, agent, suggestion })
    }).collect()
}
