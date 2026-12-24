use super::{Snapshot, Status, Window, milliseconds};
use serde_json::Value;
use std::{fs, io::Read, path::Path, time::SystemTime};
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
        "gemini" => {
            if let Some(messages) = row["messages"].as_array() {
                return messages.iter().rev().find_map(|msg| tokens(&msg["tokens"]));
            }
            tokens(&row["tokens"])
                .or_else(|| tokens(&row["stats"]))
                .or_else(|| tokens(&row["message"]["tokens"]))
        }
        "cursor" => row["usageEventsDisplay"]
            .as_array()?
            .iter()
            .filter_map(|event| {
                let time = event["timestamp"]
                    .as_u64()
                    .or_else(|| event["timestamp"].as_str()?.parse().ok())?;
                let usage = &event["tokenUsage"];
                let n = tokens(usage)?
                    .checked_add(usage["cacheReadTokens"].as_u64().unwrap_or(0))?
                    .checked_add(usage["cacheWriteTokens"].as_u64().unwrap_or(0))?;
                Some((time, n))
            })
            .max()
            .map(|(_, n)| n),
        "grok-build" => tokens(&row["params"]["update"]["usage"])
            .or_else(|| tokens(&row["usage"]))
            .or_else(|| tokens(row)),
        "copilot" => tokens(&row["attributes"]),
        "opencode" if row["role"] == "assistant" => tokens(&row["tokens"]),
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
        "gemini" => (".gemini/tmp", 3),
        "copilot" => (".copilot/otel", 2),
        "cursor" => (".config/tokscale/cursor-cache", 1),
        "grok-build" => (".grok/sessions", 3),
        "opencode" => (".local/share/opencode/storage/message", 2),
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
                "gemini" => {
                    file.starts_with("session-")
                        && (file.ends_with(".json") || file.ends_with(".jsonl"))
                }
                "cursor" => file.starts_with("usage") && file.ends_with(".json"),
                "grok-build" => matches!(file, "updates.jsonl" | "usage.json"),
                "opencode" => file.starts_with("msg_") && file.ends_with(".json"),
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

fn opencode(home: &Path) -> Option<(u64, u64)> {
    use rusqlite::{Connection, OpenFlags};
    let path = home.join(".local/share/opencode/opencode.db");
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let row: (i64, String) = db
        .query_row(
            "SELECT time_created, json_extract(data,'$.tokens') FROM message
         WHERE json_valid(data) AND json_extract(data,'$.role')='assistant'
         AND json_type(data,'$.tokens')='object' ORDER BY time_created DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    Some((
        u64::try_from(row.0).ok()?,
        tokens(&serde_json::from_str(&row.1).ok()?)?,
    ))
}

fn agy_windows(output: &str) -> Vec<Window> {
    let ansi = regex::Regex::new(r"\x1b\[[0-9;]*m").unwrap();
    let pattern = regex::Regex::new(r"(?i)(\d{1,3}(?:\.\d+)?)\s*%").unwrap();
    let mut windows = vec![];
    for line in output.lines().take(200) {
        let line = ansi.replace_all(line, "");
        let lower = line.to_ascii_lowercase();
        let Some(capture) = pattern.captures(&lower) else {
            continue;
        };
        let Some(percent) = capture[1].parse::<f64>().ok().filter(|n| *n <= 100.) else {
            continue;
        };
        let used = if lower.contains("remaining") || lower.contains("left") {
            100. - percent
        } else if lower.contains("used") || lower.contains("consumed") {
            percent
        } else {
            continue;
        };
        let label = if lower.contains("weekly") {
            "Weekly limit"
        } else if lower.contains("daily") {
            "Daily limit"
        } else if lower.contains("gemini") {
            "Gemini"
        } else if lower.contains("claude") {
            "Claude"
        } else {
            "Usage"
        };
        windows.push(Window {
            id: format!("agy-{}", windows.len()),
            label: label.to_owned(),
            used_percent: Some(used),
            ..Default::default()
        });
    }
    windows
}

pub(super) fn supplement(app: &tauri::AppHandle, provider: &str, s: &mut Snapshot) {
    if !s.windows.is_empty() || s.today_tokens.is_some() || s.credits.is_some() {
        return;
    }
    if provider == "antigravity" {
        if let Ok(output) =
            super::transport::run("antigravity", &["usage"], super::transport::plain)
            && let Some(raw) = output.as_str()
        {
            s.windows = agy_windows(raw);
            if !s.windows.is_empty() {
                s.source = "Antigravity CLI";
                s.measured_at = milliseconds(SystemTime::now());
                s.status = Status::Ok;
            }
        }
        return;
    }
    let Ok(home) = app.path().home_dir() else {
        return;
    };
    let db = if provider == "opencode" {
        opencode(&home)
    } else {
        None
    };
    if let Some((time, n)) = db.or_else(|| latest(&home, provider)) {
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
                "gemini",
                &json!({"messages":[{"tokens":{"total":13}},{"tokens":{"total":20}},{"type":"user"}]})
            ),
            Some(20)
        );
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
        assert_eq!(
            observation(
                "cursor",
                &json!({"usageEventsDisplay":[{"timestamp":"20","tokenUsage":{"inputTokens":7,"outputTokens":1}},{"timestamp":10,"tokenUsage":{"inputTokens":5,"outputTokens":1}}]})
            ),
            Some(8)
        );
        assert_eq!(
            observation(
                "opencode",
                &json!({"role":"assistant","tokens":{"input":3,"output":4}})
            ),
            Some(7)
        );
        assert_eq!(observation("gemini", &json!({"text":"100 tokens"})), None);
    }
    #[test]
    fn percentages_require_direction() {
        let rows = agy_windows("Daily 80% remaining\nUnknown 50%\nWeekly 33% used");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].used_percent, Some(20.));
        assert_eq!(rows[1].used_percent, Some(33.));
    }
}
