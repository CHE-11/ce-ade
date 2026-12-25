//! Custom Policy, always-ask rules and "Allow and retry", decided in ce-ade itself.
//!
//! `protection` runs as well and always wins. A policy can only choose among what it lets through.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Verdict {
    Allow,
    Deny,
    Ask,
    /// No rule covers the call. The access mode decides.
    None,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Policy {
    auto_approve: Vec<String>,
    auto_deny: Vec<String>,
    escalate: Vec<String>,
    default_action: String,
}

/// Every name a rule can use for this call: its kind, its tool, its server and each command in a chain.
fn names(call: &Value) -> Vec<String> {
    let mut names = Vec::new();
    for name in [call["kind"].as_str(), call["title"].as_str(), call["name"].as_str(),
        call.pointer("/rawInput/name").and_then(Value::as_str), call.pointer("/rawInput/toolName").and_then(Value::as_str)].into_iter().flatten()
    {
        names.push(name.to_owned());
        // `mail.send` and `mcp__mail__send` also match `mail` and `send`.
        let parts = name.strip_prefix("mcp__").and_then(|rest| rest.split_once("__")).or_else(|| name.split_once('.'));
        if let Some((server, tool)) = parts.filter(|_| call["kind"] == "other") {
            names.extend([server.to_owned(), tool.to_owned()]);
        }
    }
    let command = ["command", "cmd"].iter().find_map(|key| call["rawInput"][*key].as_str()).unwrap_or_default();
    if !command.is_empty() {
        names.extend(["execute", "bash", "shell"].map(str::to_owned));
        for word in command.split(|c: char| c.is_whitespace() || "|&;()\"'`{}$".contains(c)).filter(|word| !word.is_empty()) {
            let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
            names.push(name.to_owned());
            if let Some((stem, "exe" | "cmd" | "bat" | "ps1")) = name.rsplit_once('.') {
                names.push(stem.to_owned());
            }
        }
        // A rule can also name a command with its first arguments, such as `git push`.
        names.push(command.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    names
}

fn listed(rules: &[String], names: &[String]) -> bool {
    rules.iter().map(|rule| rule.trim()).filter(|rule| !rule.is_empty()).any(|rule| names.iter().any(|name| {
        name.eq_ignore_ascii_case(rule)
            || rule.contains(' ') && name.len() > rule.len() && name.is_char_boundary(rule.len())
                && name[..rule.len()].eq_ignore_ascii_case(rule) && name[rule.len()..].starts_with(' ')
    }))
}

/// True for a command that is more than one plain program call. An approval by name must not cover it,
/// because `git status && del x` also starts with `git`.
fn compound(call: &Value) -> bool {
    ["command", "cmd"].iter().filter_map(|key| call["rawInput"][*key].as_str())
        .any(|command| command.contains(['|', '&', ';', '`', '$', '(', ')', '<', '>', '\n', '\r', '{', '}']))
}

pub(super) fn verdict(request: &PromptRequest, call: &Value) -> Verdict {
    let names = names(call);
    let strict = matches!(request.permission_mode.as_str(), "read-project-strict" | "deny-all");
    let retry = request.policy_override.as_deref().map(str::trim).filter(|text| !text.is_empty());
    // "Allow and retry" replaces the saved rules for one turn.
    if retry.is_none() && listed(&request.always_ask, &names) {
        return if strict { Verdict::Deny } else { Verdict::Ask };
    }
    let text = match retry {
        Some(text) => text,
        None if request.permission_mode == "policy" => request.policy_json.trim(),
        None => return Verdict::None,
    };
    // An unreadable policy must never allow anything.
    let Ok(policy) = serde_json::from_str::<Policy>(text) else { return Verdict::Ask };
    // The strictest rule wins, whatever order the lists are in.
    if listed(&policy.auto_deny, &names) {
        Verdict::Deny
    } else if listed(&policy.escalate, &names) {
        Verdict::Ask
    } else if listed(&policy.auto_approve, &names) {
        if compound(call) { Verdict::Ask } else { Verdict::Allow }
    } else {
        match policy.default_action.as_str() {
            "approve" => Verdict::Allow,
            "deny" => Verdict::Deny,
            _ => Verdict::Ask,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(mode: &str, policy: &str, always_ask: &[&str]) -> PromptRequest {
        PromptRequest { permission_mode: mode.into(), policy_json: policy.into(), always_ask: always_ask.iter().map(|s| s.to_string()).collect(), ..Default::default() }
    }
    fn run(command: &str) -> Value {
        json!({"kind": "execute", "title": command, "rawInput": {"command": command}})
    }
    fn tool(name: &str) -> Value {
        json!({"kind": "other", "title": name, "rawInput": {"name": name}})
    }

    #[test]
    fn the_strictest_rule_wins() {
        let policy = r#"{"autoApprove":["git","mail"],"escalate":["git push"],"autoDeny":["rm","send"],"defaultAction":"escalate"}"#;
        let request = request("policy", policy, &["doppler"]);
        for (call, expected) in [
            (run("git status"), Verdict::Allow),
            (run("git push origin"), Verdict::Ask),
            (run("git pushy"), Verdict::Allow),
            (run("git status && echo x"), Verdict::Ask),
            (run("git status; /bin/rm x"), Verdict::Deny),
            (run("RM.exe x"), Verdict::Deny),
            (run("cargo test"), Verdict::Ask),
            (run("git log | doppler run"), Verdict::Ask),
            (tool("mail.read"), Verdict::Allow),
            (tool("mcp__mail__send"), Verdict::Deny),
        ] {
            assert_eq!(verdict(&request, &call), expected, "{call}");
        }
    }

    #[test]
    fn default_actions_and_broken_policies() {
        for (policy, expected) in [
            (r#"{"defaultAction":"approve"}"#, Verdict::Allow), (r#"{"defaultAction":"deny"}"#, Verdict::Deny),
            (r#"{"autoDeny":["x"]}"#, Verdict::Ask), ("not json", Verdict::Ask), ("", Verdict::Ask),
        ] {
            assert_eq!(verdict(&request("policy", policy, &[]), &run("ls")), expected, "{policy}");
        }
    }

    #[test]
    fn always_ask_applies_in_every_mode_until_the_user_retries() {
        for (mode, expected) in [("full-access", Verdict::Ask), ("edit-project-ask", Verdict::Ask), ("read-project-strict", Verdict::Deny)] {
            assert_eq!(verdict(&request(mode, "", &["deploy"]), &run("npm run deploy")), expected);
            assert_eq!(verdict(&request(mode, "", &["deploy"]), &run("npm test")), Verdict::None);
        }
        let mut retry = request("full-access", "", &["deploy"]);
        retry.policy_override = Some(r#"{"autoApprove":["execute"],"defaultAction":"escalate"}"#.into());
        assert_eq!(verdict(&retry, &run("deploy")), Verdict::Allow);
        assert_eq!(verdict(&retry, &tool("mail.send")), Verdict::Ask);
    }
}
