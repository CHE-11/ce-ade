use super::*;
use crate::agent_models::AgentModelQuote;

const LEVELS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

fn rank(value: &str) -> Option<usize> {
    LEVELS.iter().position(|&level| level == value)
}

// Only compare model families within their native provider. A catalog price
// alone cannot establish relative capability, especially for gateway aliases.
fn tier(agent: &str, id: &str) -> Option<u8> {
    let parts: Vec<_> = id.split('-').collect();
    match agent {
        "codex" if id.starts_with("gpt-") && parts.get(1)?.starts_with(['4', '5', '6']) => {
            if parts.contains(&"nano") {
                Some(0)
            } else if parts.contains(&"mini") {
                Some(1)
            } else if parts.contains(&"pro") {
                Some(3)
            } else {
                Some(2)
            }
        }
        "claude" if id.starts_with("claude-") => ["haiku", "sonnet", "opus"]
            .iter()
            .position(|name| parts.contains(name))
            .map(|i| i as u8),
        "gemini" if id.starts_with("gemini-") && parts.contains(&"flash") => Some(1),
        "gemini" if id.starts_with("gemini-") && parts.contains(&"pro") => Some(2),
        _ => None,
    }
}

fn eligible(
    agent: &str,
    lead: &AgentModelQuote,
    candidate: &AgentModelQuote,
    context: u64,
) -> bool {
    matches!((tier(agent, &lead.id), tier(agent, &candidate.id)), (Some(a), Some(b)) if b < a)
        && candidate.tool_context.is_some_and(|limit| limit >= context)
        && candidate.input_per_million >= 0.0
        && candidate.output_per_million >= 0.0
        && candidate.input_per_million <= lead.input_per_million
        && candidate.output_per_million <= lead.output_per_million
        && (candidate.input_per_million < lead.input_per_million
            || candidate.output_per_million < lead.output_per_million)
}

pub(super) fn prices(agent: &str) -> Vec<AgentModelQuote> {
    crate::agent_models::fresh_cache()
        .unwrap_or_default()
        .into_iter()
        .find(|group| group.agent == agent)
        .map(|group| group.models)
        .unwrap_or_default()
}

pub(super) fn select(
    app: &AppHandle,
    req: &PromptRequest,
    prices: &[AgentModelQuote],
) -> Result<String, String> {
    if !req.attachments.is_empty() {
        return Err("Attachments require the selected model.".into());
    }
    let lead = prices
        .iter()
        .find(|q| Some(&q.id) == req.model.as_ref())
        .ok_or("No verified pricing for the selected model.")?;
    if req.thinking.as_deref().and_then(rank).is_none() {
        return Err("Provider default thinking could not be resolved.".into());
    }
    let catalogs = advertised_session_models(std::slice::from_ref(&req.agent));
    let catalog = catalogs
        .iter()
        .find(|c| {
            c.agent == req.agent
                && c.session == req.session
                && crate::project_ade::project_key(&c.cwd)
                    == crate::project_ade::project_key(&req.project)
        })
        .ok_or("No verified model list for this session.")?;
    if !catalog.models.iter().any(|m| m.id == lead.id) {
        return Err("The selected model is missing from this session’s catalog.".into());
    }
    let settings = crate::app_settings::app_settings(app)?;
    let hidden = settings.agents.hidden_models.get(&req.agent);
    let context = (req.prompt.len() as u64).saturating_add(32_768);
    prices
        .iter()
        .filter(|q| eligible(&req.agent, lead, q, context))
        .filter(|q| catalog.models.iter().any(|m| m.id == q.id))
        .filter(|q| !hidden.is_some_and(|h| h.contains(&q.id)))
        .min_by(|a, b| {
            (a.input_per_million + a.output_per_million)
                .total_cmp(&(b.input_per_million + b.output_per_million))
                .then(a.id.cmp(&b.id))
        })
        .map(|q| q.id.clone())
        .ok_or("No verified cheaper tool model for this session.".into())
}

pub(super) fn worker_level(options: &[AdvertisedConfig], ceiling: &str) -> Option<String> {
    let option = reasoning_option(options)?;
    let cap = rank(ceiling)?;
    // Prefer low for tool use, then lower levels, then the lowest level the provider allows.
    let n = option
        .values
        .iter()
        .filter_map(|v| rank(v))
        .filter(|&v| v <= cap)
        .min_by_key(|&v| if v <= 2 { 2 - v } else { v })?;
    Some(LEVELS[n].into())
}

pub(super) fn check(
    root: &PromptRequest,
    child: &PromptRequest,
    worker: &str,
) -> Result<(), String> {
    let model = child.model.as_deref().unwrap_or_default();
    if root.agent != child.agent
        || root.project != child.project
        || root.turn_id != child.turn_id
        || !(child.model == root.model || model == worker)
        || !matches!((root.thinking.as_deref().and_then(rank), child.thinking.as_deref().and_then(rank)),
            (Some(max), Some(value)) if value <= max)
    {
        return Err("Refused a stage outside the selected model or thinking limits.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn quote(id: &str, p: f64) -> AgentModelQuote {
        AgentModelQuote {
            id: id.into(),
            name: id.into(),
            input_per_million: p,
            output_per_million: p * 2.0,
            tool_context: Some(65536),
        }
    }
    #[test]
    fn routing_requires_tools_prices_and_lower_tier() {
        let lead = quote("gpt-5", 2.0);
        let mut light = quote("gpt-5-mini", 1.0);
        assert!(eligible("codex", &lead, &light, 40000));
        assert!(!eligible("codex", &lead, &light, 70000));
        assert!(!eligible("claude", &lead, &light, 40000));
        assert!(!eligible("codex", &light, &quote("gpt-5", 0.1), 100));
        light.output_per_million = 5.0;
        assert!(!eligible("codex", &lead, &light, 100));
        light.output_per_million = 1.0;
        light.tool_context = None;
        assert!(!eligible("codex", &lead, &light, 100));
    }
    #[test]
    fn low_is_a_hard_limit() {
        let options = [AdvertisedConfig {
            id: "reasoning_effort".into(),
            current: None,
            values: vec!["high".into(), "low".into()],
        }];
        assert_eq!(worker_level(&options, "low").as_deref(), Some("low"));
        assert_eq!(worker_level(&options, "minimal"), None);
        assert_eq!(worker_level(&options, "default"), None);
    }
}
