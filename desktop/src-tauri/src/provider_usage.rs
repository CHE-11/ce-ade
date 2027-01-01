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
    paid_overage: bool,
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
    // Several providers supply an ISO date instead of an epoch. Parsed in the IPC wrapper.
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
        if id == main_id && credits["hasCredits"] != false {
            s.paid_overage = credits["unlimited"] == true
                || number(&credits["balance"]).is_some_and(|n| n > 0.)
                || (credits["hasCredits"] == true && credits["balance"].is_null());
        }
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
        if !id.to_ascii_lowercase().contains("completion")
            && (row["overagePermitted"] == true || row["overage_permitted"] == true)
            && used_percent.is_some_and(|n| n >= 100.)
        {
            s.paid_overage = true;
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
    match transport::run("claude", CLAUDE_USAGE, transport::claude) {
        Ok(usage) => claude_usage(s, &usage),
        Err(status) => s.status = status,
    }
    if !s.windows.is_empty() {
        return;
    }
    claude_status_line(s, account);
    if !s.windows.is_empty() {
        s.status = Status::Ok;
    }
}

// Safe mode skips the user's hooks, plugins and MCP servers. No prompt is sent, so no model runs.
const CLAUDE_USAGE: &[&str] = &[
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--safe-mode",
];

fn quota(id: String, label: String, used: f64, date: &Value) -> Window {
    Window {
        id,
        label,
        used_percent: Some(used),
        resets_at: reset(date),
        reset_date: text(date),
        ..Default::default()
    }
}

fn claude_usage(s: &mut Snapshot, v: &Value) {
    if v["rate_limits_available"] != true {
        return;
    }
    let limits = &v["rate_limits"];
    if !limits.is_object() {
        s.status = Status::Failed;
        return;
    }
    for (id, label) in [
        ("five_hour", "5-hour limit"),
        ("seven_day", "Weekly limit"),
        ("seven_day_opus", "Weekly limit · Opus"),
        ("seven_day_sonnet", "Weekly limit · Sonnet"),
    ] {
        let row = &limits[id];
        if let Some(used) = number(&row["utilization"]) {
            s.windows
                .push(quota(id.into(), label.into(), used, &row["resets_at"]));
        }
    }
    for row in limits["model_scoped"].as_array().into_iter().flatten() {
        let (Some(name), Some(used)) = (text(&row["display_name"]), number(&row["utilization"]))
        else {
            continue;
        };
        let label = format!("Weekly limit · {name}");
        if !s.windows.iter().any(|w| w.label == label) {
            s.windows
                .push(quota(format!("model-{name}"), label, used, &row["resets_at"]));
        }
    }
    let extra = &limits["extra_usage"];
    if extra["is_enabled"] == true {
        let cap = number(&extra["monthly_limit"]);
        let percent = number(&extra["utilization"]).or_else(|| {
            Some(100. * number(&extra["used_credits"])? / cap.filter(|n| *n > 0.)?)
        });
        s.paid_overage = cap != Some(0.) && percent.is_none_or(|n| n < 100.);
        if let Some(used) = percent {
            s.windows
                .push(quota("extra".into(), "Extra usage".into(), used, &Value::Null));
        }
    }
}

fn antigravity(s: &mut Snapshot, v: &Value) {
    let Some(groups) = v
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .filter(|_| v["status"] == "SUCCESS")
    else {
        return;
    };
    for group in groups {
        let name = text(&group["name"]).unwrap_or_else(|| "Models".into());
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(left) = number(&bucket["remaining_fraction"]).filter(|n| *n <= 1.) else {
                continue;
            };
            let limit = match bucket["window"].as_str() {
                Some("weekly") => "Weekly limit".into(),
                Some("5h") => "5-hour limit".into(),
                _ => text(&bucket["name"])
                    .map(|n| n.trim_end_matches(" Remaining").to_owned())
                    .unwrap_or_else(|| "Limit".into()),
            };
            s.windows.push(quota(
                text(&bucket["id"]).unwrap_or_else(|| format!("agy-{}", s.windows.len())),
                format!("{name} · {limit}"),
                100. * (1. - left),
                &bucket["reset_time"],
            ));
        }
    }
}

fn grok(s: &mut Snapshot, v: &Value) {
    if v["status"] != "ok" {
        return;
    }
    s.plan = text(&v["plan"]);
    if let Some(used) = number(&v["usedPercent"]) {
        let label = match v["period"].as_str() {
            Some("monthly") => "Monthly limit",
            Some("weekly") => "Weekly limit",
            Some("daily") => "Daily limit",
            _ => "Usage limit",
        };
        s.windows
            .push(quota("plan".into(), label.into(), used, &v["resetsAt"]));
    }
    let extra = &v["payAsYouGo"];
    let enabled = extra["enabled"] != false
        && !matches!(extra["mode"].as_str(), Some("off" | "disabled" | "none"));
    s.paid_overage = enabled && extra["mode"] == "unlimited";
    if let (Some(used), Some(limit)) = (
        number(&extra["usedCents"]),
        number(&extra["limitCents"]).filter(|n| *n > 0.),
    ) {
        s.paid_overage = enabled && used < limit;
        s.windows.push(Window {
            id: "pay-as-you-go".into(),
            label: "Pay-as-you-go".into(),
            used_percent: Some(100. * used / limit),
            used: Some(used / 100.),
            limit: Some(limit / 100.),
            unit: Some("USD"),
            ..Default::default()
        });
    }
}

fn claude_status_line(s: &mut Snapshot, account: &Value) {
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

fn empty() -> Snapshot {
    Snapshot {
        status: Status::Ok,
        source: "CLI",
        plan: None,
        credits: None,
        paid_overage: false,
        measured_at: milliseconds(SystemTime::now()),
        today_tokens: None,
        recent_tokens: None,
        windows: vec![],
    }
}

pub(crate) fn probe(provider: &str) -> Snapshot {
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
        "antigravity" => (
            run("antigravity", &["usage", "--json"], document),
            antigravity,
        ),
        "grok-build" => (run("grok-build", &["usage", "--json"], document), grok),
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

// A paired composer only needs the blocking windows, never a plan, balance or activity.
impl Snapshot {
    pub(crate) fn picker_quota(&self) -> Value {
        let exhausted: Vec<_> = self.windows.iter().filter(|row| {
            !row.unlimited && !matches!(row.id.as_str(), "extra" | "pay-as-you-go")
                && row.used_percent.map_or_else(
                    || matches!((row.used, row.limit), (Some(n), Some(cap)) if cap > 0. && n >= cap),
                    |n| n >= 100.,
                )
        }).map(|row| serde_json::json!({
            "id": row.id, "label": row.label, "resetsAt": row.resets_at, "resetDate": row.reset_date,
        })).collect();
        serde_json::json!({
            "measuredAt": self.measured_at, "exhausted": exhausted,
            "paidOverage": !exhausted.is_empty() && self.paid_overage,
        })
    }
}

#[tauri::command]
pub(crate) async fn provider_usage(
    app: tauri::AppHandle,
    provider: String,
    local_sessions: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut snapshot = match provider.as_str() {
            "grok-build" => {
                let account = probe(&provider);
                if account.windows.is_empty() {
                    let report = tokscale::grok(&app);
                    if report.status == Status::Ok { report } else { account }
                } else {
                    account
                }
            }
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
