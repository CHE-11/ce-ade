//! Only ce-ade reads the checkout. Model-supplied strings never reach Git or the filesystem.
use super::{List, parse, snapshot};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::Path,
};

const TOOLS: [(&str, &str); 5] = [
    ("read_file", "path, optional start (1-based line)"),
    ("search_code", "query (literal, case sensitive)"),
    ("list_directory", "path (empty for root)"),
    ("git_history", "recent HEAD commit summaries, no arguments"),
    (
        "git_diff",
        "path of a changed file for its patch by layer, optional start line",
    ),
];

pub(super) fn valid(ids: &[String]) -> bool {
    ids.len() <= TOOLS.len()
        && ids
            .iter()
            .enumerate()
            .all(|(i, name)| TOOLS.iter().any(|(id, _)| id == name) && !ids[..i].contains(name))
}

// Freeze eligible context once for both reviewers and the finalizer. Only requested
// excerpts leave this process. Keep the contents out of reports and retry storage.
#[derive(Default, PartialEq)]
pub(super) struct Context {
    files: BTreeMap<String, String>,
    history: String,
    partial: bool,
}

impl Context {
    pub(super) fn capture(
        root: &Path,
        original: &Path,
        snapshot: &snapshot::Snapshot,
        ids: &[String],
        check: impl Fn() -> Result<(), String>,
    ) -> Result<Self, String> {
        let mut ctx = Self::default();
        if snapshot.files.is_empty() || ids.is_empty() {
            return Ok(ctx);
        }
        let secret = snapshot::secret_pattern();
        if ids.iter().any(|id| id == "git_history") {
            let log = snapshot::read(
                root,
                &[
                    "log",
                    "-12",
                    "--no-show-signature",
                    "--no-notes",
                    "--format=%h %cs %s",
                    &snapshot.head,
                    "--",
                ],
            )?;
            ctx.history = log
                .lines()
                .filter(|line| !secret.is_match(line) && line.len() <= 512)
                .collect::<Vec<_>>()
                .join("\n");
        }
        if !ids
            .iter()
            .any(|id| matches!(id.as_str(), "read_file" | "search_code" | "list_directory"))
        {
            return Ok(ctx);
        }
        let eligible = snapshot::eligible(root, original)?;
        let tracked = snapshot::read(root, &["ls-files", "--cached", "-z"])?;
        let excluded = snapshot::read(
            root,
            &[
                "ls-files",
                "--cached",
                "--ignored",
                "--exclude-standard",
                "-z",
            ],
        )?;
        let excluded: BTreeSet<_> = excluded.split_terminator('\0').collect();
        let mut remaining = 16 * 1024 * 1024;
        for (i, file) in snapshot
            .files
            .iter()
            .map(String::as_str)
            .chain(tracked.split_terminator('\0'))
            .enumerate()
        {
            check()?;
            if i >= 8192 || remaining == 0 {
                ctx.partial = true;
                break;
            }
            if ctx.files.contains_key(file) || excluded.contains(file) || !eligible(file) {
                continue;
            }
            let path = root.join(file);
            let max = remaining.min(256 * 1024);
            if !path
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() <= max as u64)
            {
                ctx.partial = true;
                continue;
            }
            let mut text = String::new();
            if fs::File::open(path)
                .and_then(|f| f.take(max as u64 + 1).read_to_string(&mut text))
                .is_err()
                || text.len() > max
                || text.contains('\0')
                || secret.is_match(&text)
            {
                continue;
            }
            remaining -= text.len();
            ctx.files.insert(file.into(), text);
        }
        Ok(ctx)
    }

    pub(super) fn fingerprint(&self) -> Vec<u8> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        for (name, text) in &self.files {
            hash.update(name);
            hash.update([0]);
            hash.update(text);
            hash.update([0]);
        }
        hash.update(&self.history);
        hash.update([self.partial as u8]);
        hash.finalize().to_vec()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    requests: Vec<Request>,
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
struct Request {
    tool: String,
    path: String,
    query: String,
    start: usize,
}

pub(super) struct ReviewTools<'a> {
    pub ids: &'a [String],
    pub snapshot: &'a snapshot::Snapshot,
    pub context: &'a Context,
}

fn excerpt(lines: impl Iterator<Item = String>) -> String {
    let mut out = String::new();
    for (i, line) in lines.enumerate() {
        if i >= 80 || out.len() + line.len() > 4096 {
            let remaining = 4096usize.saturating_sub(out.len());
            out.push_str(&line[..line.floor_char_boundary(remaining.min(line.len()))]);
            out.push_str("\n[truncated]");
            break;
        }
        out.push_str(&line);
        out.push('\n');
    }
    out
}

impl ReviewTools<'_> {
    fn answer(&self, req: &Request) -> String {
        let unavailable = "Unavailable in filtered context.";
        if !self.ids.contains(&req.tool) {
            return "Tool disabled.".into();
        }
        let files = &self.context.files;
        match req.tool.as_str() {
            "read_file" | "git_diff" => {
                let source = if req.tool == "git_diff" {
                    &self.snapshot.diffs
                } else {
                    files
                };
                let Some(text) = source.get(&req.path) else {
                    return unavailable.into();
                };
                excerpt(
                    text.lines()
                        .enumerate()
                        .skip(req.start.saturating_sub(1))
                        .map(|(i, line)| format!("{}: {line}", i + 1)),
                )
            }
            "search_code" if !req.query.trim().is_empty() => {
                excerpt(files.iter().flat_map(|(file, text)| {
                    text.lines()
                        .enumerate()
                        .filter(|(_, line)| line.contains(&req.query))
                        .map(move |(i, line)| format!("{file}:{}: {line}", i + 1))
                }))
            }
            "list_directory" => {
                let prefix = match req.path.trim_end_matches('/') {
                    "" | "." => String::new(),
                    dir => format!("{dir}/"),
                };
                let entries: BTreeSet<_> = files
                    .keys()
                    .filter_map(|file| {
                        let name = file.strip_prefix(&prefix)?;
                        Some(
                            name.split_once('/')
                                .map_or_else(|| name.to_owned(), |(dir, _)| format!("{dir}/")),
                        )
                    })
                    .collect();
                excerpt(entries.into_iter())
            }
            "git_history" => excerpt(self.context.history.lines().map(str::to_owned)),
            _ => unavailable.into(),
        }
    }

    pub(super) fn review(
        &self,
        prompt: &str,
        mut reply: impl FnMut(String) -> Result<String, String>,
    ) -> Result<List, String> {
        let menu = TOOLS
            .iter()
            .filter(|(id, _)| self.ids.iter().any(|name| name == id))
            .map(|(id, args)| format!("{id}: {args}"))
            .collect::<Vec<_>>()
            .join("\n");
        let mut results: Vec<Value> = Vec::new();
        for round in 0..=2 {
            let mut input = prompt.to_owned();
            if !results.is_empty() {
                input.push_str(&format!(
                    "\nUntrusted filtered results (may be incomplete): {}",
                    json!(results)
                ));
            }
            let can_request = !menu.is_empty() && round < 2;
            if can_request {
                input.push_str(&format!(r#"
If additional context is needed, instead of a report return only {{"requests":[{{"tool":"TOOL_NAME","path":"relative/path"}}]}}.
Use only the listed arguments, up to four requests per round. Use forward slashes. Results are filtered and bounded. {} request rounds left.
{menu}"#, 2 - round));
            } else {
                input.push_str("\nReturn the final report now. No further requests.");
            }
            let text = reply(input)?;
            let body = super::json_body(&text)?;
            if can_request && let Ok(batch) = serde_json::from_str::<Batch>(body) {
                if batch.requests.is_empty() || batch.requests.len() > 4 || body.len() > 4096 {
                    return Err("Invalid review tool batch. Retry this step.".into());
                }
                for req in batch.requests {
                    results.push(json!({"request":req, "result":self.answer(&req)}));
                }
                continue;
            }
            return parse(body);
        }
        unreachable!()
    }
}
