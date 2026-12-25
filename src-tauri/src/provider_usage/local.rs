use super::{Snapshot, Status, milliseconds};
use serde_json::Value;
use std::{fs, io::Read, path::Path};
use tauri::Manager;

// Local history is opt-in. Only a count and the report modification time cross IPC.
// A recent observation is not necessarily a daily total or a plan allowance.
fn count(v: &Value, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|key| v[*key].as_u64())
}

fn tokens(v: &Value) -> Option<u64> {
    if let Some(total) = count(
        v,
        &["totalTokens", "totalTokenCount", "total_tokens", "total"],
    ) {
        return Some(total);
    }
    let input = count(
        v,
        &[
            "inputTokens",
            "input_tokens",
            "input",
            "promptTokenCount",
            "gen_ai.usage.input_tokens",
        ],
    )?;
    let output = count(
        v,
        &[
            "outputTokens",
            "output_tokens",
            "output",
            "candidatesTokenCount",
            "gen_ai.usage.output_tokens",
        ],
    )?;
    input.checked_add(output)
}

fn observation(name: &str, row: &Value) -> Option<u64> {
    match name {
        "claude" if row["type"] == "assistant" => {
            let usage = &row["message"]["usage"];
            tokens(usage)?
                .checked_add(usage["cache_read_input_tokens"].as_u64().unwrap_or(0))?
                .checked_add(usage["cache_creation_input_tokens"].as_u64().unwrap_or(0))
        }
        "grok-build" => tokens(&row["params"]["update"]["usage"])
            .or_else(|| tokens(&row["usage"]))
            .or_else(|| tokens(row)),
        "copilot" => tokens(&row["attributes"]),
        _ => None,
    }
}

fn read_count(path: &Path, name: &str, budget: &mut u64) -> Option<u64> {
    let file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if size == 0 || size > *budget {
        return None;
    }
    *budget -= size;
    let mut bytes = Vec::new();
    file.take(size).read_to_end(&mut bytes).ok()?;
    let parse = |line: &[u8]| observation(name, &serde_json::from_slice(line).ok()?);
    if path.extension()?.to_str()? == "jsonl" {
        bytes.rsplit(|b| *b == b'\n').find_map(parse)
    } else {
        parse(&bytes)
    }
}

fn latest(home: &Path, name: &str) -> Option<(u64, u64)> {
    let (root, depth) = match name {
        "claude" => (".claude/projects", 2),
        "copilot" => (".copilot/otel", 2),
        "grok-build" => (".grok/sessions", 3),
        _ => return None,
    };
    let mut paths = vec![];
    let mut collect = |root: &Path, depth| {
        if !root.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
            return;
        }
        for entry in ignore::WalkBuilder::new(root)
            .max_depth(Some(depth))
            .hidden(false)
            .standard_filters(false)
            .follow_links(false)
            .build()
            .take(4096)
            .flatten()
        {
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                continue;
            }
            let Some(file) = entry.file_name().to_str() else {
                continue;
            };
            let matches = match name {
                "claude" | "copilot" => file.ends_with(".jsonl"),
                "grok-build" => matches!(file, "updates.jsonl" | "usage.json"),
                _ => false,
            };
            if matches
                && let Ok(meta) = entry.metadata()
                && let Ok(time) = meta.modified()
            {
                paths.push((time, entry.into_path()));
            }
        }
    };
    collect(&home.join(root), depth);
    if name == "grok-build" {
        collect(&home.join(".grok/agent-host/sessions"), 2);
    }
    paths.sort_unstable_by(|a, b| b.0.cmp(&a.0));
    let mut budget = 16 * 1024 * 1024;
    paths.into_iter().take(24).find_map(|(time, path)| {
        let n = read_count(&path, name, &mut budget)?;
        (n <= 9_007_199_254_740_991).then_some((milliseconds(time), n))
    })
}

pub(super) fn supplement(app: &tauri::AppHandle, provider: &str, s: &mut Snapshot) {
    if !s.windows.is_empty() || s.today_tokens.is_some() || s.credits.is_some() {
        return;
    }
    let Ok(home) = app.path().home_dir() else {
        return;
    };
    if let Some((time, n)) = latest(&home, provider) {
        s.recent_tokens = Some(n);
        s.measured_at = time;
        s.source = "Local usage report";
        s.status = Status::Ok;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn picks_one_observation_without_summing_cumulative_snapshots() {
        assert_eq!(
            observation(
                "claude",
                &json!({"type":"assistant","message":{"usage":{"input_tokens":2,"output_tokens":3,"cache_read_input_tokens":6}}})
            ),
            Some(11)
        );
        assert_eq!(
            observation(
                "grok-build",
                &json!({"params":{"update":{"usage":{"totalTokens":22}}}})
            ),
            Some(22)
        );
        assert_eq!(
            observation(
                "copilot",
                &json!({"attributes":{"gen_ai.usage.input_tokens":2,"gen_ai.usage.output_tokens":4}})
            ),
            Some(6)
        );
        assert_eq!(observation("grok-build", &json!({"text":"100 tokens"})), None);
    }
}
