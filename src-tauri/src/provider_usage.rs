mod local;
#[cfg(test)]
mod tests;
mod tokscale;
mod transport;

use serde::Serialize;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Status {
    Ok,
    Unsupported,
    Unauthenticated,
    Unavailable,
    Failed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    status: Status,
    source: &'static str,
    plan: Option<String>,
    credits: Option<String>,
    measured_at: u64,
    today_tokens: Option<u64>,
    recent_tokens: Option<u64>,
    windows: Vec<Window>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Window {
    id: String,
    label: String,
    used_percent: Option<f64>,
    used: Option<f64>,
    limit: Option<f64>,
    unit: Option<&'static str>,
    unlimited: bool,
    window_minutes: Option<u64>,
    resets_at: Option<u64>,
    // Copilot and Tokscale can supply an ISO date instead of an epoch. Parsed in the IPC wrapper.
    #[serde(skip_serializing_if = "Option::is_none")]
    reset_date: Option<String>,
}

fn milliseconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| n.is_finite() && *n >= 0.)
}

fn text(v: &Value) -> Option<String> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 128)
        .map(str::to_owned)
}

fn reset(v: &Value) -> Option<u64> {
    let n = number(v)? as u64;
    let ms = if n < 100_000_000_000 { n * 1000 } else { n };
    (ms > 0 && ms < 8_640_000_000_000_000).then_some(ms)
}

fn window(id: String, prefix: &str, v: &Value, minutes: Option<u64>) -> Option<Window> {
    let used = number(&v["usedPercent"]).or_else(|| number(&v["used_percentage"]))?;
    let name = match minutes {
        Some(10080) => "Weekly limit".to_owned(),
        Some(n) if n % 60 == 0 => format!("{}-hour limit", n / 60),
        Some(n) => format!("{n}-minute limit"),
        None => text(&v["label"]).unwrap_or_else(|| id.clone()),
    };
    Some(Window {
        id,
        label: format!("{prefix}{name}"),
        used_percent: Some(used),
        resets_at: reset(&v["resetsAt"]).or_else(|| reset(&v["resets_at"])),
        window_minutes: minutes,
        ..Default::default()
    })
}

fn codex(s: &mut Snapshot, v: &Value) {
    let main = &v["rateLimits"];
    s.plan = text(&v["plan"]).or_else(|| text(&main["planType"]));
    let mut limits = vec![];
    if let Some(map) = v["rateLimitsByLimitId"].as_object() {
        limits.extend(map.iter().map(|(key, value)| (key.as_str(), value)));
    }
    let main_id = main["limitId"].as_str().unwrap_or("codex");
    if main.is_object() && !limits.iter().any(|(id, _)| *id == main_id) {
        limits.insert(0, (main_id, main));
    }
    for (id, limit) in limits {
        let credits = &limit["credits"];
        if credits["unlimited"] == true {
            s.credits = Some("Unlimited".into());
        } else if let Some(balance) = number(&credits["balance"]) {
            s.credits = Some(balance.to_string());
        }
        let prefix = if id == "codex" {
            String::new()
        } else {
            format!("{} · ", limit["limitName"].as_str().unwrap_or(id))
        };
        for key in ["primary", "secondary"] {
            let row = &limit[key];
            s.windows.extend(window(
                format!("{id}-{key}"),
                &prefix,
                row,
                row["windowDurationMins"].as_u64(),
            ));
        }
    }
}

fn copilot(s: &mut Snapshot, v: &Value) {
    s.plan = text(&v["copilotPlan"]).or_else(|| text(&v["plan"]));
    let Some(map) = v["quotaSnapshots"]
        .as_object()
        .or_else(|| v["quota_snapshots"].as_object())
    else {
        return;
    };
    for (id, row) in map {
        let unlimited = row["unlimited"] == true || row["isUnlimitedEntitlement"] == true;
        let limit = number(&row["entitlementRequests"]).or_else(|| number(&row["entitlement"]));
        let used = number(&row["usedRequests"])
            .or_else(|| number(&row["used"]))
            .or_else(|| Some((limit? - number(&row["remaining"])?).max(0.)));
        let used_percent = number(&row["remainingPercentage"])
            .or_else(|| number(&row["percentRemaining"]))
            .or_else(|| number(&row["percent_remaining"]))
            .map(|n| (100. - n).max(0.))
            .or_else(|| Some(100. * used? / limit.filter(|n| *n > 0.)?));
        if !unlimited && used_percent.is_none() && used.is_none() && limit.is_none() {
            continue;
        }
        let date = row
            .get("resetDate")
            .or_else(|| row.get("quotaResetDate"))
            .unwrap_or(&v["quotaResetDate"]);
        s.windows.push(Window {
            id: id.clone(),
            label: if id == "premium_interactions" || id == "premiumInteractions" {
                "Premium requests".into()
            } else {
                id.replace('_', " ")
            },
            used,
            limit,
            unlimited,
            used_percent,
            unit: Some("requests"),
            resets_at: reset(date),
            reset_date: text(date),
            ..Default::default()
        });
    }
}

fn claude(s: &mut Snapshot, account: &Value) {
    if account["loggedIn"] == false {
        s.status = Status::Unauthenticated;
        return;
    }
    s.plan = text(&account["subscriptionType"]);
    let Some(path) = std::env::var_os("CE_ADE_CLAUDE_USAGE_FILE").map(std::path::PathBuf::from)
    else {
        return;
    };
    if !path.is_absolute() {
        return;
    }
    let Ok(meta) = path.symlink_metadata() else {
        return;
    };
    if !meta.is_file() || meta.len() > 65536 {
        return;
    }
    let Ok(updated) = meta.modified() else { return };
    let Ok(file) = std::fs::File::open(path) else {
        return;
    };
    let mut data = Vec::new();
    use std::io::Read;
    if file.take(65537).read_to_end(&mut data).is_err() {
        return;
    }
    claude_limits(s, account, &data, milliseconds(updated));
}

fn claude_limits(s: &mut Snapshot, account: &Value, data: &[u8], updated: u64) {
    if data.len() > 65536 || updated > s.measured_at || s.measured_at - updated > 900_000 {
        return;
    }
    let Ok(v) = serde_json::from_slice::<Value>(data) else {
        return;
    };
    let Some(email) = text(&account["email"]) else {
        return;
    };
    if !v["email"]
        .as_str()
        .is_some_and(|e| e.eq_ignore_ascii_case(&email))
    {
        return;
    }
    for (id, mins) in [("five_hour", 300), ("seven_day", 10080)] {
        s.windows.extend(window(
            id.to_string(),
            "",
            &v["rate_limits"][id],
            Some(mins),
        ));
    }
    if !s.windows.is_empty() {
        s.measured_at = updated;
        s.source = "Claude status line";
    }
}

fn openclaw(s: &mut Snapshot, v: &Value) {
    let providers = v.pointer("/usage/providers").unwrap_or(&v["providers"]);
    for provider in providers.as_array().into_iter().flatten() {
        let name = text(&provider["displayName"])
            .or_else(|| text(&provider["provider"]))
            .unwrap_or_default();
        for (index, row) in provider["windows"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let Some(mut w) = window(format!("{name}-{index}"), &format!("{name} · "), row, None)
            else {
                continue;
            };
            w.resets_at = reset(&row["resetAt"]).or(w.resets_at);
            s.windows.push(w);
        }
    }
}

fn empty() -> Snapshot {
    Snapshot {
        status: Status::Ok,
        source: "CLI",
        plan: None,
        credits: None,
        measured_at: milliseconds(SystemTime::now()),
        today_tokens: None,
        recent_tokens: None,
        windows: vec![],
    }
}

fn probe(provider: &str) -> Snapshot {
    use transport::{document, run};
    let mut s = empty();
    let (result, parse): (_, fn(&mut Snapshot, &Value)) = match provider {
        "codex" => (run("codex", &["app-server"], transport::codex), codex),
        "copilot" => (
            run("copilot", &["--server", "--stdio"], transport::copilot),
            copilot,
        ),
        "claude" => (
            run("claude", &["auth", "status", "--json"], document),
            claude,
        ),
        "openclaw" => (
            run("openclaw", &["status", "--usage", "--json"], document),
            openclaw,
        ),
        _ => {
            s.status = Status::Unsupported;
            return s;
        }
    };
    match result {
        Err(status) => s.status = status,
        Ok(v) => {
            s.measured_at = milliseconds(SystemTime::now());
            parse(&mut s, &v);
            if s.status == Status::Ok && s.windows.is_empty() && s.credits.is_none() {
                s.status = Status::Unavailable;
            }
        }
    }
    s
}

#[tauri::command]
pub(crate) async fn provider_usage(
    app: tauri::AppHandle,
    provider: String,
    local_sessions: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut snapshot = match provider.as_str() {
            "gemini" | "cursor" | "grok-build" => tokscale::probe(&app, &provider),
            _ => probe(&provider),
        };
        if local_sessions == Some(true) {
            local::supplement(&app, &provider, &mut snapshot);
        }
        snapshot
    })
    .await
    .map_err(|_| "Usage check failed".into())
}
