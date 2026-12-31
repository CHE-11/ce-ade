//! Local cache primitives. No filesystem walk or agent access at module startup.
mod indexer;
pub(crate) mod activity;
pub(crate) mod panel;
mod model;
mod parser;
pub(crate) mod query;
mod resolver;
mod service;
mod storage;
pub(crate) use service::{Service, Status};

/// Symbols for a validated host document. No repository or local client paths.
pub(crate) fn outline(path: &str, text: &str) -> Result<Vec<serde_json::Value>, String> {
    let parsed = parser::parse(path, text).map_err(|_| "Could not index this file.")?;
    let starts: Vec<_> = std::iter::once(0).chain(text.match_indices('\n').map(|(i,_)| i+1)).collect();
    Ok(parsed.symbols.iter().filter(|s| s.kind != "file").take(256).map(|s| serde_json::json!({
        "line": starts.partition_point(|i| *i <= s.start),
        "label": format!("{} {}",s.kind,s.name.chars().take(120).collect::<String>()),
    })).collect())
}

#[cfg(test)]
mod tests;
