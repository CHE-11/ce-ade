use super::*;
pub(super) fn validate(app: &AppHandle, providers: &[Provider]) -> Result<(), String> {
    if providers.is_empty() {
        return Err("Select a provider.".into());
    }
    #[cfg(all(test, windows))]
    if desktop::enabled() {
        return desktop::validate(providers);
    }
    let settings = crate::app_settings::app_settings(app)?.agents;
    let mut seen = HashSet::new();
    for p in providers {
        if !seen.insert(&p.agent)
            || !crate::app_settings::agent_enabled(&settings, &p.agent)
            || !matches!(
                p.agent.as_str(),
                "codex" | "claude" | "copilot" | "grok-build" | "antigravity"
            )
        {
            return Err(format!(
                "Disabled, unsupported or duplicate provider: {}",
                p.agent
            ));
        }
        if p.combos.len() > 10 || p.star >= p.combos.len() {
            return Err("Select 1–10 combinations and one star.".into());
        }
        let data = quota::read(&p.agent)?;
        let catalog = super::super::probe_agent_models(&p.agent)?;
        let mut unique = HashSet::new();
        for c in &p.combos {
            if c.model.trim().is_empty() || !unique.insert((&c.model, &c.thinking)) {
                return Err("Missing or duplicate combination.".into());
            }
            let model = catalog
                .models
                .iter()
                .find(|m| m.id == c.model)
                .ok_or_else(|| {
                    format!(
                        "{} does not advertise {}. Refresh its models.",
                        p.agent, c.model
                    )
                })?;
            if !c.thinking.is_empty()
                && !model
                    .efforts
                    .as_ref()
                    .is_some_and(|v| v.contains(&c.thinking))
            {
                return Err(format!("Unsupported thinking level for {}", c.model));
            }
            quota::left(&data, &p.agent, &c.model)?;
        }
    }
    Ok(())
}

pub(super) fn update(run: &mut Run, data: &Value) -> Result<(), String> {
    let p = &run.config.providers[run.index];
    for (i, c) in p.combos.iter().enumerate() {
        let left = quota::left(data, &p.agent, &c.model)?;
        if i == p.star {
            run.remaining = Some(left)
        }
        if left <= 0. && !run.disabled.contains(&c.model) {
            run.disabled.push(c.model.clone())
        }
    }
    Ok(())
}

pub(super) fn spent(run: &Run) -> bool {
    let p = &run.config.providers[run.index];
    run.disabled.contains(&p.combos[p.star].model)
}

pub(super) fn advance(run: &mut Run) {
    let p = &run.config.providers[run.index];
    let skipped = p.combos.iter().any(|c| !run.disabled.contains(&c.model));
    run.handoffs.push(format!(
        "{} reached its limit. {}",
        p.combos[p.star].model,
        if skipped {
            "Other models may have capacity left."
        } else {
            "No eligible combinations remain."
        }
    ));
    run.index += 1;
    run.disabled.clear();
    run.remaining = None;
    if run.index == run.config.providers.len() {
        run.finish("Exhausted", "All provider stars reached their limits.");
    } else {
        run.phase = "Switching provider".into();
        run.note = format!("Continuing with {}", run.config.providers[run.index].agent);
        for t in &mut run.tasks {
            if t.retry == "queued" {
                t.retry = "route".into()
            }
            if t.state == "queued" {
                t.state = "route".into()
            }
        }
    }
}
