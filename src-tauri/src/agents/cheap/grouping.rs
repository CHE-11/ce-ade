#[derive(Clone, Copy)]
pub struct Model<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub price: Option<(f64, f64)>,
}

// Only use recognizable families when a catalog comparison is unavailable.
fn tier(model: Model<'_>) -> Option<u8> {
    let label = format!("{} {}", model.id, model.name).to_ascii_lowercase();
    let words: Vec<_> = label.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let has = |names: &[&str]| names.iter().any(|name| words.contains(name));
    if has(&["auto", "default", "embedding", "image", "audio"]) {
        None
    } else if has(&["nano", "lite"]) {
        Some(0)
    } else if has(&["mini", "flash", "haiku", "luna", "small"]) {
        Some(1)
    } else if has(&["opus", "astra", "pro", "ultra"]) {
        Some(3)
    } else if has(&["sonnet", "terra", "sol", "gpt", "grok", "large"]) {
        Some(2)
    } else {
        None
    }
}

// The caller restricts candidates to advertised, visible workers with sufficient context.
pub fn choose<'a>(lead: Model<'_>, candidates: impl Iterator<Item = Model<'a>>) -> Option<(&'a str, bool)> {
    candidates.filter(|m| m.id != lead.id).filter_map(|m| {
        let (estimated, cost) = match (lead.price, m.price) {
            (Some((i, o)), Some((x, y))) => {
                if x > i || y > o || (x == i && y == o) {
                    return None;
                }
                (false, x + y)
            }
            (Some((0.0, 0.0)), None) => return None,
            _ => {
                let level = tier(m)?;
                if level >= tier(lead)? {
                    return None;
                }
                (true, f64::from(level))
            }
        };
        Some((estimated, cost, m.id))
    }).min_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(b.2)))
        .map(|(estimated, _, id)| (id, estimated))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn model(id: &str, price: Option<(f64, f64)>) -> Model<'_> {
        Model { id, name: id, price }
    }

    #[test]
    fn catalog_prices_win_across_families_and_unknown_names() {
        let lead = model("gpt-6.3-astra", Some((5., 10.)));
        let workers = [
            model("gpt-6-luna", None),
            model("other/new-model", Some((1., 3.))),
            model("gpt-6.2-sol", Some((2., 4.))),
            model("gpt-6.1-terra", Some((2., 3.))),
        ];
        assert_eq!(choose(lead, workers.into_iter()), Some(("other/new-model", false)));
    }

    #[test]
    fn no_estimate_can_override_known_rates() {
        let lead = model("claude-opus", Some((2., 4.)));
        let workers = [model("haiku", Some((2., 4.))), model("mini", Some((3., 1.)))];
        assert_eq!(choose(lead, workers.into_iter()), None);
    }

    #[test]
    fn gateway_aliases_use_display_names_and_keep_original_ids() {
        for (lead, name) in [("gemini-3-pro-high", "Gemini Flash"), ("claude-opus-4", "Claude Haiku"), ("gpt-6.3-astra", "GPT Mini")] {
            let workers = [model("auto", None), model("unknown", None), Model { id: "alias", name, price: None }];
            assert_eq!(choose(model(lead, None), workers.into_iter()), Some(("alias", true)));
        }
        assert_eq!(choose(model("unknown", None), [model("mini", None)].into_iter()), None);
    }
}
