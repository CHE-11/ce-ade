use super::*;

pub(super) fn read(agent: &str) -> Result<Value, String> {
    #[cfg(all(test, windows))]
    if desktop::enabled() {
        return desktop::limits(agent);
    }
    let data =
        serde_json::to_value(crate::provider_usage::probe(agent)).map_err(|e| e.to_string())?;
    validate(&data, agent)?;
    Ok(data)
}

pub(super) fn validate(data: &Value, agent: &str) -> Result<(), String> {
    if data["status"] != "ok"
        || now().saturating_sub(data["measuredAt"].as_u64().unwrap_or(0)) > 120_000
    {
        return Err(format!(
            "{agent} quota unavailable or stale ({}). Refresh before continuing.",
            data["status"]
        ));
    }
    Ok(())
}

pub(super) fn account_refusal(error: &str) -> bool {
    let e = error.to_ascii_lowercase();
    [
        "subscription limit reached",
        "account quota exhausted",
        "account quota exceeded",
        "insufficient_quota",
    ]
    .iter()
    .any(|v| e.contains(v))
}

fn key(s: &str) -> String {
    s.to_ascii_lowercase().replace([' ', '_', '.'], "-")
}

pub(super) fn left(data: &Value, agent: &str, model: &str) -> Result<f64, String> {
    let mut found: Option<f64> = None;
    for row in data["windows"].as_array().into_iter().flatten() {
        let id = row["id"].as_str().unwrap_or("");
        if row["unlimited"] == true || matches!(id, "extra" | "pay-as-you-go") {
            continue;
        }
        let scope = match (agent, id) {
            ("claude", "seven_day_opus") => Some("opus"),
            ("claude", "seven_day_sonnet") => Some("sonnet"),
            ("claude", _) => id.strip_prefix("model-"),
            ("codex", _) if !id.starts_with("codex-") || id.matches('-').count() > 1 => {
                id.rsplit_once('-').map(|v| v.0)
            }
            ("antigravity", _) => row["label"]
                .as_str()
                .and_then(|v| v.split_once(" · "))
                .map(|v| v.0)
                .filter(|s| *s != "Models"),
            ("copilot", _) if id.to_lowercase().contains("completion") => continue,
            _ => None,
        };
        if let Some(s) = scope {
            let s = key(s);
            let m = key(model);
            if !m.contains(&s)
                && !s.contains(&m)
                && !s
                    .split('-')
                    .filter(|v| matches!(*v, "opus" | "sonnet" | "spark" | "haiku"))
                    .any(|v| m.contains(v))
            {
                continue;
            }
        }
        let used = row["usedPercent"].as_f64().or_else(|| {
            Some(row["used"].as_f64()? * 100. / row["limit"].as_f64().filter(|n| *n > 0.)?)
        });
        if let Some(n) = used.filter(|n| n.is_finite() && *n >= 0.) {
            found = Some(found.unwrap_or(100.).min((100. - n).max(0.)))
        }
    }
    found.ok_or_else(|| format!("No reliable subscription limit for {agent} / {model}."))
}

pub(super) fn refusal(error: &str) -> bool {
    let e = error.to_ascii_lowercase();
    [
        "usage limit reached",
        "hit your usage limit",
        "quota exhausted",
        "quota exceeded",
        "out of quota",
        "subscription limit reached",
        "insufficient_quota",
        "usage_limit_reached",
        "weekly limit reached",
        "you've hit your limit",
    ]
    .iter()
    .any(|s| e.contains(s))
}
