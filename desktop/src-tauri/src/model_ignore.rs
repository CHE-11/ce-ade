//! Model Ignore uses the same whole-string * and ? globs as the desktop pickers.
use regex::RegexSet;

pub(crate) struct ModelIgnore<'a> {
    provider: &'a str,
    patterns: RegexSet,
}

impl<'a> ModelIgnore<'a> {
    pub fn new(text: &str, provider: &'a str) -> Result<Self, String> {
        let patterns = text.lines().map(str::trim).filter(|line| !line.is_empty()).map(|line| {
            let glob = regex::escape(line).replace(r"\*", ".*").replace(r"\?", ".");
            format!(r"(?i)\A{glob}\z")
        });
        let patterns = RegexSet::new(patterns).map_err(|_| "Simplify the patterns in Model Ignore.")?;
        Ok(Self { provider, patterns })
    }

    pub fn matches(&self, id: &str, name: &str) -> bool {
        if self.patterns.is_empty() {
            return false;
        }
        let id = id.trim();
        let matches = |text: &str| self.patterns.is_match(text);
        matches(self.provider) || matches(&format!("{}/{id}", self.provider))
            || matches(id) || matches(name.trim())
            || id.split_once('/').is_some_and(|(provider, _)| {
                matches(provider) || matches(id.rsplit('/').next().unwrap_or(id))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::ModelIgnore;

    #[test]
    fn model_ignore_matches_names_providers_and_ids_not_regexes() {
        let rules = ModelIgnore::new(" OPENAI/* \r\n\npreview ?\ngpt-5.1\npi/other/old\nlab", "pi").unwrap();
        assert!(rules.matches("openai/custom", ""));
        assert!(rules.matches("alias", "Preview 2"));
        assert!(rules.matches("other/gpt-5.1", ""));
        assert!(rules.matches("other/old", ""));
        assert!(rules.matches("lab/custom", ""));
        assert!(!rules.matches("other/gpt-5x1", "Preview 20"));
        assert!(!rules.matches("", ""));
        assert!(ModelIgnore::new("pi/*", "pi").unwrap().matches("", ""));
        assert!(!ModelIgnore::new("pi/*", "vercel").unwrap().matches("other/a", ""));
    }
}
