use super::{Snapshot, Status, Window, empty, number, reset, text, transport};
use serde_json::Value;
use std::{io::Read, path::Path};
use tauri::Manager;

// Only read the subscription report. Never open Tokscale's account or session stores.
fn cached_report(app: &tauri::AppHandle) -> Option<Value> {
    #[cfg(target_os = "macos")]
    let base = app.path().home_dir().ok()?.join(".config");
    #[cfg(not(target_os = "macos"))]
    let base = app.path().config_dir().ok()?;
    read_report(&base.join("tokscale/cache/subscription-usage-cache.json"))
}

fn read_report(path: &Path) -> Option<Value> {
    const MAX: u64 = 1024 * 1024;
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

fn subscription(report: &Value, provider: &str, now: u64) -> Option<Snapshot> {
    let expected = match provider {
        "cursor" => "Cursor",
        "grok-build" => "Grok",
        _ => return None,
    };
    let timestamp = reset(&report["timestamp"])?;
    if now.checked_sub(timestamp)? > 300_000 {
        return None;
    }
    let mut cards = report["data"]
        .as_array()?
        .iter()
        .filter(|card| card["provider"] == expected);
    let first = cards.next()?;
    // Avoid silently combining or picking between accounts.
    let card = if cards.next().is_none() {
        first
    } else {
        let mut active = report["data"]
            .as_array()?
            .iter()
            .filter(|card| card["provider"] == expected && card["account"]["is_active"] == true);
        let selected = active.next()?;
        if active.next().is_some() {
            return None;
        }
        selected
    };
    if card["freshness"]["stale"] == true {
        return None;
    }
    let measured = reset(&card["freshness"]["fetched_at"]).unwrap_or(timestamp);
    if now.checked_sub(measured)? > 300_000 {
        return None;
    }
    let mut s = empty();
    s.source = "Tokscale quota report";
    s.measured_at = measured;
    s.plan = text(&card["plan"]);
    let credits = &card["credit_status"];
    s.credits = if credits["unlimited"] == true {
        Some("Unlimited".into())
    } else {
        text(&credits["balance"])
    };
    for (index, metric) in card["metrics"].as_array()?.iter().enumerate() {
        let Some(label) = text(&metric["label"]) else {
            continue;
        };
        let Some(percent) = number(&metric["used_percent"]).or_else(|| {
            number(&metric["remaining_percent"])
                .filter(|p| *p <= 100.)
                .map(|p| 100. - p)
        }) else {
            continue;
        };
        let end = &metric["resets_at"];
        s.windows.push(Window {
            id: format!("{provider}-{index}"),
            label,
            used_percent: Some(percent),
            resets_at: reset(end),
            reset_date: text(end),
            ..Default::default()
        });
    }
    (!s.windows.is_empty() || s.credits.is_some()).then_some(s)
}

// Tokscale models --json reports disjoint token buckets per client and model.
fn today(report: &Value, client: &str) -> Option<u64> {
    let mut total = None;
    for entry in report["entries"].as_array()? {
        if entry["client"] != client {
            continue;
        }
        for key in ["input", "output", "cacheRead", "cacheWrite", "reasoning"] {
            if let Some(value) = entry.get(key).filter(|v| !v.is_null()) {
                total = Some(total.unwrap_or(0u64).checked_add(value.as_u64()?)?);
            }
        }
    }
    total.filter(|n| *n <= 9_007_199_254_740_991)
}

pub(super) fn probe(app: &tauri::AppHandle, provider: &str) -> Snapshot {
    let mut s = empty();
    let client = match provider {
        "gemini" => "gemini",
        "cursor" => "cursor",
        "grok-build" => "grok",
        _ => unreachable!(),
    };
    if provider != "gemini"
        && let Some(snapshot) =
            cached_report(app).and_then(|report| subscription(&report, provider, s.measured_at))
    {
        return snapshot;
    }
    let args = [
        "models",
        "--offline",
        "--no-spinner",
        "--json",
        "--today",
        "--client",
        client,
    ];
    s.source = "Tokscale local";
    s.today_tokens = transport::run("tokscale", &args, transport::document)
        .ok()
        .and_then(|report| today(&report, client));
    if s.today_tokens.is_none() {
        s.status = Status::Unavailable;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn reports_match_accounts_and_expire() {
        let mut report = json!({"timestamp":1800000000,"data":[
            {"provider":"Grok Bot","metrics":[{"label":"Weekly","used_percent":88}]},
            {"provider":"Antigravity","metrics":[{"label":"Gemini","used_percent":88}]},
            {"provider":"Cursor","metrics":[{"label":"Auto","used_percent":0},{"label":"API","used_percent":50}]},
            {"provider":"Grok","metrics":[{"label":"Weekly","used_percent":17,"resets_at":"2027-02-01T00:00:00Z"}]}
        ]});
        let now = 1800000000000;
        assert_eq!(
            subscription(&report, "cursor", now).unwrap().windows.len(),
            2
        );
        let grok = subscription(&report, "grok-build", now).unwrap();
        assert_eq!(grok.windows[0].used_percent, Some(17.));
        assert_eq!(
            grok.windows[0].reset_date.as_deref(),
            Some("2027-02-01T00:00:00Z")
        );
        assert!(subscription(&report, "gemini", now).is_none());
        assert!(subscription(&report, "cursor", now + 300001).is_none());
        assert!(subscription(&report, "cursor", now - 1).is_none());
        report["data"][3]["freshness"] = json!({"stale":true});
        assert!(subscription(&report, "grok-build", now).is_none());
        report["data"][3]["provider"] = json!("Cursor");
        assert!(subscription(&report, "cursor", now).is_none());
    }

    #[test]
    fn separates_clients_and_rejects_missing_or_invalid_counts() {
        let report = json!({"entries":[{"client":"gemini","input":2,"output":3,"cacheRead":4,"cacheWrite":5,"reasoning":6},
            {"client":"gemini","input":1},{"client":"grok","input":0},{"client":"cursor","output":-1}]});
        assert_eq!(today(&report, "gemini"), Some(21));
        assert_eq!(today(&report, "grok"), Some(0));
        assert_eq!(today(&report, "cursor"), None);
        assert_eq!(today(&report, "missing"), None);
    }
}
