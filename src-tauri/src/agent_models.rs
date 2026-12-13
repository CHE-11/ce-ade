use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

const CATALOG_URL: &str = "https://models.dev/api.json";
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_MODELS: usize = 80;

/// acpx agent name to the models.dev provider that publishes that agent's models.
const PROVIDERS: &[(&str, &str)] = &[
    ("codex", "openai"),
    ("claude", "anthropic"),
    ("gemini", "google"),
    ("copilot", "github-copilot"),
    ("opencode", "opencode"),
];

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelQuote {
    pub id: String,
    pub name: String,
    /// USD per million input tokens.
    pub input_per_million: f64,
    /// USD per million output tokens.
    pub output_per_million: f64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentModelGroup {
    pub agent: String,
    pub models: Vec<AgentModelQuote>,
}

struct Cache {
    at: Instant,
    groups: Vec<AgentModelGroup>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

pub async fn list_agent_models(refresh: bool) -> Result<Vec<AgentModelGroup>, String> {
    if !refresh {
        if let Some(groups) = fresh_cache() {
            return Ok(groups);
        }
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(CATALOG_URL)
        .header("user-agent", "ce-ade")
        .send()
        .await
        .map_err(|error| format!("Could not load the model catalog: {error}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| format!("Could not read the model catalog: {error}"))?;
    if !status.is_success() {
        return Err(format!("The model catalog returned {status}."));
    }
    let groups = models_from_catalog(&text)?;
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some(Cache {
            at: Instant::now(),
            groups: groups.clone(),
        });
    }
    Ok(groups)
}

fn fresh_cache() -> Option<Vec<AgentModelGroup>> {
    let cache = CACHE.lock().ok()?;
    let cached = cache.as_ref()?;
    if cached.at.elapsed() < CACHE_TTL {
        Some(cached.groups.clone())
    } else {
        None
    }
}

fn models_from_catalog(text: &str) -> Result<Vec<AgentModelGroup>, String> {
    let catalog: Value = serde_json::from_str(text)
        .map_err(|error| format!("The model catalog was not JSON: {error}"))?;
    Ok(PROVIDERS
        .iter()
        .map(|(agent, provider)| AgentModelGroup {
            agent: (*agent).to_string(),
            models: provider_models(&catalog, provider),
        })
        .collect())
}

fn provider_models(catalog: &Value, provider: &str) -> Vec<AgentModelQuote> {
    let Some(models) = catalog
        .get(provider)
        .and_then(|entry| entry.get("models"))
        .and_then(Value::as_object)
    else {
        return Vec::new();
    };
    let mut quotes: Vec<(String, AgentModelQuote)> = models
        .iter()
        .filter_map(|(key, model)| quote(key, model))
        .collect();
    quotes.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| left.1.id.cmp(&right.1.id))
    });
    quotes
        .into_iter()
        .take(MAX_MODELS)
        .map(|(_, quote)| quote)
        .collect()
}

fn quote(key: &str, model: &Value) -> Option<(String, AgentModelQuote)> {
    let id = model
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(key)
        .trim();
    if id.is_empty() || !is_chat_model(id, model) {
        return None;
    }
    let input = model.pointer("/cost/input").and_then(Value::as_f64)?;
    let output = model.pointer("/cost/output").and_then(Value::as_f64)?;
    if !input.is_finite() || !output.is_finite() {
        return None;
    }
    let name = model
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    let released = model
        .get("release_date")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Some((
        released,
        AgentModelQuote {
            id: id.to_string(),
            name: name.to_string(),
            input_per_million: input,
            output_per_million: output,
        },
    ))
}

fn is_chat_model(id: &str, model: &Value) -> bool {
    let lower = id.to_ascii_lowercase();
    const SKIP: &[&str] = &[
        "healthcare",
        "tts",
        "embed",
        "whisper",
        "transcri",
        "realtime",
        "audio",
        "image",
        "deep-research",
        "live-translate",
    ];
    if SKIP.iter().any(|part| lower.contains(part)) {
        return false;
    }
    match model
        .pointer("/modalities/output")
        .and_then(Value::as_array)
    {
        Some(items) => items.iter().any(|item| item.as_str() == Some("text")),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::models_from_catalog;

    #[test]
    fn catalog_keeps_priced_text_models_and_skips_the_rest() {
        let groups = models_from_catalog(
            r#"{"openai":{"models":{
                "gpt-5.4":{"id":"gpt-5.4","name":"GPT-5.4","release_date":"2026-03-05","modalities":{"output":["text"]},"cost":{"input":2.5,"output":15}},
                "old":{"id":"gpt-4o","name":"GPT-4o","release_date":"2024-05-13","modalities":{"output":["text"]},"cost":{"input":2.5,"output":10}},
                "pic":{"id":"gpt-image","name":"Image","release_date":"2026-12-01","modalities":{"output":["image"]},"cost":{"input":1,"output":2}},
                "blank":{"id":"gpt-free","name":"Free","modalities":{"output":["text"]}}
            }},"anthropic":{"models":{
                "claude-sonnet-5-5":{"id":"claude-sonnet-5-5","name":"Claude Sonnet 5.5","release_date":"2026-09-28","modalities":{"output":["text"]},"cost":{"input":2,"output":10}}
            }}}"#,
        )
        .unwrap();
        let codex = groups.iter().find(|group| group.agent == "codex").unwrap();
        assert_eq!(codex.models.len(), 2);
        assert_eq!(codex.models[0].id, "gpt-5.4");
        assert_eq!(codex.models[0].output_per_million, 15.0);
        assert_eq!(codex.models[1].id, "gpt-4o");
        let claude = groups.iter().find(|group| group.agent == "claude").unwrap();
        assert_eq!(claude.models[0].id, "claude-sonnet-5-5");
        assert!(
            groups
                .iter()
                .any(|group| group.agent == "gemini" && group.models.is_empty())
        );
    }
}
