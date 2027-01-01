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
    assert_eq!(s.picker_quota(), json!({
        "measuredAt":s.measured_at, "paidOverage":true,
        "exhausted":[{"id":"codex-secondary", "label":"Weekly limit", "resetsAt":1800000000000u64, "resetDate":null}]
    }));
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
fn claude_account_limits() {
    let mut s = empty();
    claude_usage(
        &mut s,
        &json!({"rate_limits_available":true,"rate_limits":{
            "five_hour":{"utilization":53,"resets_at":"2026-12-25T10:10:00+00:00"},
            "seven_day":{"utilization":0,"resets_at":null},"seven_day_opus":null,
            "seven_day_sonnet":{"utilization":4},
            "model_scoped":[{"display_name":"Sonnet","utilization":4},{"display_name":"Fable","utilization":9}],
            "extra_usage":{"is_enabled":false,"utilization":3}}}),
    );
    let labels: Vec<_> = s.windows.iter().map(|w| w.label.as_str()).collect();
    assert_eq!(
        labels,
        [
            "5-hour limit",
            "Weekly limit",
            "Weekly limit · Sonnet",
            "Weekly limit · Fable"
        ]
    );
    assert_eq!(s.windows[0].used_percent, Some(53.));
    assert_eq!(
        s.windows[0].reset_date.as_deref(),
        Some("2026-12-25T10:10:00+00:00")
    );
    let mut s = empty();
    claude_usage(&mut s, &json!({"rate_limits_available":false}));
    assert!(s.windows.is_empty() && s.status == Status::Ok);
    claude_usage(
        &mut s,
        &json!({"rate_limits_available":true,"rate_limits":null}),
    );
    assert_eq!(s.status, Status::Failed);
}

#[test]
fn antigravity_reports_used_share_per_group() {
    let mut s = empty();
    let mut report = json!({"status":"SUCCESS","command":{"data":{"groups":[
        {"name":"Gemini Models","buckets":[
            {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.75,"reset_time":"2026-12-26T21:51:23Z"},
            {"id":"gemini-5h","window":"5h"}]},
        {"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":1}]}]}}});
    antigravity(&mut s, &report);
    assert_eq!(s.windows.len(), 2);
    assert_eq!(s.windows[0].label, "Gemini Models · Weekly limit");
    assert_eq!(s.windows[0].used_percent, Some(25.));
    assert_eq!(s.windows[1].used_percent, Some(0.));
    report["status"] = json!("ERROR");
    let mut s = empty();
    antigravity(&mut s, &report);
    assert!(s.windows.is_empty());
}

#[test]
fn grok_plan_and_pay_as_you_go() {
    let mut s = empty();
    let mut report = json!({"status":"ok","plan":"Ultra","period":"monthly","usedPercent":46.5,
        "resetsAt":"2026-12-27T04:59:12Z","payAsYouGo":{"mode":"limited","usedCents":10008,"limitCents":10000}});
    grok(&mut s, &report);
    assert_eq!(s.plan.as_deref(), Some("Ultra"));
    assert_eq!(s.windows[0].label, "Monthly limit");
    assert_eq!(s.windows[0].used_percent, Some(46.5));
    assert_eq!(s.windows[1].used, Some(100.08));
    assert_eq!(s.windows[1].limit, Some(100.));
    assert!(!s.paid_overage);
    report["usedPercent"] = json!(100);
    for (mode, paid) in [("limited", true), ("disabled", false)] {
        report["payAsYouGo"] = json!({"mode":mode,"usedCents":0,"limitCents":500});
        let mut s = empty();
        grok(&mut s, &report);
        assert_eq!(s.picker_quota()["paidOverage"], paid);
    }
    report["payAsYouGo"] = Value::Null;
    let mut s = empty();
    grok(&mut s, &report);
    assert_eq!(s.windows.len(), 1);
}

#[test]
fn copilot_limits_and_unknown_providers() {
    let mut s = empty();
    copilot(
        &mut s,
        &json!({"quotaSnapshots":{"requests":{"usedRequests":25,"entitlementRequests":100},"chat":{"unlimited":true}}}),
    );
    assert!(s.windows.iter().any(|w| w.unlimited));
    assert!(s.windows.iter().any(|w| w.used_percent == Some(25.)));
    assert_eq!(probe("custom").status, Status::Unsupported);
}

#[test]
fn picker_only_counts_available_overage() {
    for (used, enabled) in [(99, true), (100, false)] {
        let mut s = empty();
        claude_usage(&mut s, &json!({"rate_limits_available":true,"rate_limits":{
            "seven_day_opus":{"utilization":100}, "extra_usage":{"is_enabled":true,"utilization":used}
        }}));
        let reply = s.picker_quota();
        assert_eq!(reply["paidOverage"], enabled);
        assert_eq!(reply["exhausted"].as_array().unwrap().len(), 1);
        assert_eq!(reply["exhausted"][0]["id"], "seven_day_opus");
    }
}

#[test]
fn runaway_scoped_and_paid_windows_keep_distinct_ids() {
    let mut s = empty();
    claude_usage(
        &mut s,
        &json!({"rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":12},"seven_day_opus":{"utilization":100},"extra_usage":{"is_enabled":true,"utilization":33}}}),
    );
    assert_eq!(
        s.windows.iter().map(|w| w.id.as_str()).collect::<Vec<_>>(),
        vec!["five_hour", "seven_day_opus", "extra"]
    );
}
