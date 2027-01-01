use super::*;
use crate::agent_models::AgentModelQuote;

const LEVELS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

fn rank(value: &str) -> Option<usize> {
    LEVELS.iter().position(|&level| level == value)
}

pub(super) fn models(req: &PromptRequest, options: &[AdvertisedConfig]) -> Vec<AdvertisedModel> {
    let catalogs = advertised_session_models(std::slice::from_ref(&req.agent));
    if let Some(row) = catalogs.iter().find(|c| {
        c.agent == req.agent && c.session == req.session && !c.models.is_empty()
            && crate::project_ade::project_key(&c.cwd) == crate::project_ade::project_key(&req.project)
    }) {
        return row.models.clone();
    }
    // Cursor's CLI cache replaces per-session rows. Never borrow a different chat's list.
    let probe = catalogs.into_iter().find(|c| c.agent == req.agent && c.session == MODEL_PROBE_SESSION)
        .map(|c| c.models).unwrap_or_default();
    let Some(option) = options.iter().find(|o| o.id == "model" && !o.values.is_empty()) else {
        return probe;
    };
    option.values.iter().map(|id| {
        probe.iter().find(|m| &m.id == id).cloned().unwrap_or_else(|| AdvertisedModel {
            id: id.clone(), name: id.clone(), fast: false, efforts: None, input_modalities: None,
        })
    }).collect()
}

pub(super) fn select(
    app: &AppHandle,
    req: &PromptRequest,
    models: &[AdvertisedModel],
    prices: &[AgentModelQuote],
) -> Result<(String, bool), String> {
    if !req.attachments.is_empty() {
        return Err("Attachments require the selected model.".into());
    }
    if req.thinking.as_deref().is_some_and(|level| rank(level).is_none()) {
        return Err("Cannot compare this thinking limit.".into());
    }
    let lead = models.iter().find(|m| Some(&m.id) == req.model.as_ref())
        .ok_or("No advertised model matches the selection for this session.")?;
    let settings = crate::app_settings::app_settings(app)?;
    let hidden = settings.agents.hidden_models.get(&req.agent);
    let ignored = crate::model_ignore::ModelIgnore::new(&settings.agents.model_ignore, &req.agent)?;
    if ignored.matches(&lead.id, &lead.name) {
        return Err("Choose a model not excluded by Model Ignore in AI Agent settings.".into());
    }
    let context = (req.prompt.len() as u64).saturating_add(32_768);
    let quotes: HashMap<_, _> = prices.iter().map(|q| (q.id.as_str(), q)).collect();
    fn describe<'a>(m: &'a AdvertisedModel, quotes: &HashMap<&str, &AgentModelQuote>) -> grouping::Model<'a> {
        grouping::Model {
            id: m.id.as_str(),
            name: m.name.as_str(),
            price: quotes.get(m.id.as_str()).map(|q| (q.input_per_million, q.output_per_million)),
        }
    }
    let workers = models.iter()
        .filter(|m| !hidden.is_some_and(|h| h.contains(&m.id)) && !ignored.matches(&m.id, &m.name))
        .filter(|m| quotes.get(m.id.as_str()).is_none_or(|q| {
            q.tool_context.is_some_and(|limit| limit >= context)
        }))
        .map(|m| describe(m, &quotes));
    grouping::choose(describe(lead, &quotes), workers)
        .map(|(id, estimated)| (id.to_owned(), estimated))
        .ok_or("No lower-cost worker found among the available models.".into())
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
        || (root.thinking != child.thinking && !matches!((root.thinking.as_deref().and_then(rank), child.thinking.as_deref().and_then(rank)),
            (Some(max), Some(value)) if value <= max))
    {
        return Err("Refused a stage outside the selected model or thinking limits.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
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
