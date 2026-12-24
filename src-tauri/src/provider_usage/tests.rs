use super::*;
use serde_json::json;

#[test]
fn codex_limits() {
    let mut s = empty();
    codex(
        &mut s,
        &json!({"rateLimits":{"primary":{"usedPercent":0,"windowDurationMins":300},
        "secondary":{"usedPercent":100,"windowDurationMins":10080,"resetsAt":1800000000},
        "credits":{"balance":"12.50"}},"rateLimitsByLimitId":{"review":{"primary":{"usedPercent":30}}}}),
    );
    assert_eq!(s.windows.len(), 3);
    assert_eq!(s.windows[0].used_percent, Some(0.));
    assert_eq!(s.windows[0].resets_at, None);
    assert_eq!(s.windows[1].resets_at, Some(1800000000000));
    assert_eq!(s.windows[1].label, "Weekly limit");
    assert_eq!(s.credits.as_deref(), Some("12.5"));
}

#[test]
fn claude_status_line_is_optional_and_account_scoped() {
    let mut s = empty();
    let now = s.measured_at;
    let data =
        br#"{"email":"test@example.com","rate_limits":{"seven_day":{"used_percentage":45}}}"#;
    let account = json!({"email":"test@example.com"});
    claude_limits(&mut s, &account, data, now - 900001);
    claude_limits(&mut s, &account, b"{}", now);
    claude_limits(&mut s, &account, b"malformed", now);
    claude_limits(&mut s, &json!({"email":"other@example.com"}), data, now);
    let mut oversized = data.to_vec();
    oversized.resize(65537, b' ');
    claude_limits(&mut s, &account, &oversized, now);
    assert!(s.windows.is_empty());
    claude_limits(&mut s, &account, data, now - 900000);
    assert_eq!(s.windows[0].used_percent, Some(45.));
}

#[test]
fn copilot_limits_and_openclaw_sources() {
    let mut s = empty();
    copilot(
        &mut s,
        &json!({"quotaSnapshots":{"requests":{"usedRequests":25,"entitlementRequests":100},"chat":{"unlimited":true}}}),
    );
    assert!(s.windows.iter().any(|w| w.unlimited));
    assert!(s.windows.iter().any(|w| w.used_percent == Some(25.)));
    openclaw(
        &mut s,
        &json!({"usage":{"providers":[{"provider":"A","windows":[{"label":"Day","usedPercent":2}]},{"provider":"B","windows":[{"label":"Week","usedPercent":35}]}]}}),
    );
    assert_eq!(s.windows.len(), 4);
    assert_eq!(s.windows[3].label, "B · Week");
    assert_eq!(probe("custom").status, Status::Unsupported);
}
