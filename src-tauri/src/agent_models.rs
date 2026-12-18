use std::collections::{HashMap, HashSet};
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
    #[serde(skip)]
    pub tool_context: Option<u64>,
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
    prices: PriceIndex,
}

#[derive(Clone, Copy)]
struct Rate {
    input: f64,
    output: f64,
    tool_context: Option<u64>,
}

#[derive(Clone, Default)]
struct PriceIndex {
    by_provider: HashMap<(String, String), Rate>,
    unique: HashMap<String, Rate>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

#[cfg(all(test, windows))]
pub(crate) fn fixture_prices(catalog: Value) {
    *CACHE.lock().unwrap() = Some(Cache {
        at: Instant::now(),
        groups: groups_from_catalog(&catalog),
        prices: prices_from_catalog(&catalog),
    });
}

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
    let catalog: Value = serde_json::from_str(&text)
        .map_err(|error| format!("The model catalog was not JSON: {error}"))?;
    let groups = groups_from_catalog(&catalog);
    let prices = prices_from_catalog(&catalog);
    if let Ok(mut cache) = CACHE.lock() {
        *cache = Some(Cache {
            at: Instant::now(),
            groups: groups.clone(),
            prices,
        });
    }
    Ok(groups)
}

/// USD per million tokens for an AI Chat model, from the models.dev catalog.
/// Prefers the gateway's own catalog entry, then the upstream provider in the model id.
pub async fn warm_chat_prices() {
    if fresh_cache().is_none() {
        let _ = list_agent_models(false).await;
    }
}

pub fn cached_chat_price(provider: &str, model_id: &str) -> Option<(f64, f64)> {
    let cache = CACHE.lock().ok()?;
    lookup_price(&cache.as_ref()?.prices, provider, model_id)
}

pub(crate) fn fresh_cache() -> Option<Vec<AgentModelGroup>> {
    let cache = CACHE.lock().ok()?;
    let cached = cache.as_ref()?;
    if cached.at.elapsed() < CACHE_TTL {
        Some(cached.groups.clone())
    } else {
        None
    }
}

#[cfg(test)]
fn models_from_catalog(text: &str) -> Result<Vec<AgentModelGroup>, String> {
    let catalog: Value = serde_json::from_str(text)
        .map_err(|error| format!("The model catalog was not JSON: {error}"))?;
    Ok(groups_from_catalog(&catalog))
}

fn groups_from_catalog(catalog: &Value) -> Vec<AgentModelGroup> {
    PROVIDERS
        .iter()
        .map(|(agent, provider)| AgentModelGroup {
            agent: (*agent).to_string(),
            models: provider_models(catalog, provider),
        })
        .collect()
}

fn prices_from_catalog(catalog: &Value) -> PriceIndex {
    let mut index = PriceIndex::default();
    let mut ambiguous = HashSet::new();
    let Some(providers) = catalog.as_object() else {
        return index;
    };
    for (provider, entry) in providers {
        let Some(models) = entry.get("models").and_then(Value::as_object) else {
            continue;
        };
        let provider_key = provider.to_ascii_lowercase();
        for (key, model) in models {
            let Some(input) = model.pointer("/cost/input").and_then(Value::as_f64) else {
                continue;
            };
            let Some(output) = model.pointer("/cost/output").and_then(Value::as_f64) else {
                continue;
            };
            if !input.is_finite() || !output.is_finite() || input < 0.0 || output < 0.0 {
                continue;
            }
            let id = model
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or(key)
                .trim();
            if id.is_empty() {
                continue;
            }
            let price = Rate { input, output, tool_context: tool_context(model) };
            index
                .by_provider
                .insert((provider_key.clone(), id.to_ascii_lowercase()), price);
            index
                .by_provider
                .insert((provider_key.clone(), key.to_ascii_lowercase()), price);
            remember_unique(&mut index, &mut ambiguous, id, price);
            remember_unique(&mut index, &mut ambiguous, key, price);
            if let Some((_, rest)) = id.split_once('/') {
                remember_unique(&mut index, &mut ambiguous, rest, price);
            }
        }
    }
    index
}

fn remember_unique(
    index: &mut PriceIndex,
    ambiguous: &mut HashSet<String>,
    id: &str,
    price: Rate,
) {
    let key = id.trim().to_ascii_lowercase();
    if key.is_empty() || ambiguous.contains(&key) {
        return;
    }
    match index.unique.get_mut(&key) {
        Some(existing) if existing.input != price.input || existing.output != price.output => {
            index.unique.remove(&key);
            ambiguous.insert(key);
        }
        Some(existing) => {
            existing.tool_context = existing.tool_context.min(price.tool_context);
        }
        None => {
            index.unique.insert(key, price);
        }
    }
}

fn lookup_price(prices: &PriceIndex, provider: &str, model_id: &str) -> Option<(f64, f64)> {
    lookup_rate(prices, provider, model_id).map(|rate| (rate.input, rate.output))
}

pub(crate) fn routing_quotes<'a>(agent: &str, ids: impl Iterator<Item = &'a str>) -> Vec<AgentModelQuote> {
    let Ok(cache) = CACHE.lock() else { return vec![] };
    let Some(cache) = cache.as_ref().filter(|c| c.at.elapsed() < CACHE_TTL) else {
        return vec![];
    };
    let provider = PROVIDERS.iter().find(|(a, _)| *a == agent)
        .map_or(agent, |(_, provider)| *provider);
    ids.filter_map(|id| {
        let rate = lookup_rate(&cache.prices, provider, id)?;
        Some(AgentModelQuote {
            id: id.into(), name: id.into(),
            input_per_million: rate.input, output_per_million: rate.output,
            tool_context: rate.tool_context,
        })
    }).collect()
}

fn lookup_rate(prices: &PriceIndex, provider: &str, model_id: &str) -> Option<Rate> {
    let id = model_id.trim().to_ascii_lowercase();
    if id.is_empty() {
        return None;
    }
    let catalog_provider = match provider {
        "cloudflare" => "cloudflare-ai-gateway",
        "litellm" => "",
        other => other,
    };
    if !catalog_provider.is_empty() {
        if let Some(price) = prices
            .by_provider
            .get(&(catalog_provider.to_string(), id.clone()))
        {
            return Some(*price);
        }
    }
    if let Some((upstream, rest)) = id.split_once('/') {
        let upstream = catalog_alias(upstream);
        if let Some(price) = prices
            .by_provider
            .get(&(upstream.to_string(), rest.to_string()))
        {
            return Some(*price);
        }
        if let Some(price) = prices
            .by_provider
            .get(&(upstream.to_string(), id.clone()))
        {
            return Some(*price);
        }
    }
    if let Some(price) = prices.unique.get(&id) {
        return Some(*price);
    }
    id.split_once('/')
        .and_then(|(_, rest)| prices.unique.get(rest).copied())
}

fn catalog_alias(provider: &str) -> &str {
    match provider {
        "x-ai" | "xai" => "xai",
        "mistralai" => "mistral",
        "meta-llama" | "meta" => "meta",
        "google-ai" | "gemini" => "google",
        "moonshot" => "moonshotai",
        "z-ai" | "zhipu" => "zai",
        other => other,
    }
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

fn tool_context(model: &Value) -> Option<u64> {
    model.pointer("/limit/context").and_then(Value::as_u64)
        .filter(|_| model.get("tool_call").and_then(Value::as_bool) == Some(true))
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
            tool_context: tool_context(model),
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
    use super::{lookup_price, models_from_catalog, prices_from_catalog};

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

    #[test]
    fn catalog_prices_match_gateway_and_upstream_ids() {
        let catalog: serde_json::Value = serde_json::from_str(
            r#"{
                "vercel":{"models":{
                    "openai/gpt-4o":{"id":"openai/gpt-4o","cost":{"input":2.5,"output":10}}
                }},
                "openai":{"models":{
                    "gpt-4o-mini":{"id":"gpt-4o-mini","cost":{"input":0.15,"output":0.6}}
                }},
                "anthropic":{"models":{
                    "shared":{"id":"shared","cost":{"input":1,"output":2}}
                }},
                "google":{"models":{
                    "shared":{"id":"shared","cost":{"input":3,"output":4}}
                }}
            }"#,
        )
        .unwrap();
        let prices = prices_from_catalog(&catalog);
        assert_eq!(
            lookup_price(&prices, "vercel", "openai/gpt-4o"),
            Some((2.5, 10.0))
        );
        assert_eq!(
            lookup_price(&prices, "litellm", "openai/gpt-4o-mini"),
            Some((0.15, 0.6))
        );
        assert_eq!(lookup_price(&prices, "vercel", "shared"), None);
        assert_eq!(lookup_price(&prices, "vercel", "missing"), None);
    }
}
