use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

const CATALOG_URL: &str = "https://models.dev/api.json";
const MODELS_DEV_CATALOG_URL: &str = "https://models.dev/catalog.json";
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_MODELS: usize = 80;

/// Catalog group to the models.dev provider that publishes its models. Each group is an
/// agent name, except `gemini`, which prices Gemini models other agents offer.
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
    pub release_date: Option<String>,
    pub last_updated: Option<String>,
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_modalities: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    /// USD per million input tokens.
    pub input_per_million: f64,
    /// USD per million output tokens.
    pub output_per_million: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_per_million: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_per_million: Option<f64>,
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

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDates {
    release_date: Option<String>,
    last_updated: Option<String>,
}

impl ModelDates {
    fn from_catalog(model: &Value) -> Self {
        let date = |key: &str| {
            model.get(key).and_then(Value::as_str).map(str::trim)
                .filter(|value| !value.is_empty()).map(str::to_owned)
        };
        Self {
            release_date: date("release_date"),
            last_updated: date("last_updated"),
        }
    }
}

#[derive(Clone, Default)]
struct PriceIndex {
    dates: HashMap<(String, String), ModelDates>,
    by_provider: HashMap<(String, String), Rate>,
    unique: HashMap<String, Rate>,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
static MODELS_DEV_CACHE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

#[cfg(all(test, windows))]
pub(crate) fn fixture_prices(catalog: Value) {
    *CACHE.lock().unwrap() = Some(Cache {
        at: Instant::now(),
        groups: groups_from_catalog(&catalog),
        prices: prices_from_catalog(&catalog),
    });
}

async fn fetch_json(url: &str, label: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(url)
        .header("user-agent", "ce-ade")
        .send()
        .await
        .map_err(|error| format!("Could not load the {label}: {error}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| format!("Could not read the {label}: {error}"))?;
    if !status.is_success() {
        return Err(format!("The {label} returned {status}."));
    }
    serde_json::from_str(&text).map_err(|error| format!("The {label} was not JSON: {error}"))
}

/// Full models.dev catalog (`catalog.json`) for the Models panel. Cached for an hour.
#[tauri::command]
pub async fn models_dev_catalog(refresh: bool) -> Result<Value, String> {
    if !refresh {
        if let Ok(cache) = MODELS_DEV_CACHE.lock() {
            if let Some((at, catalog)) = cache.as_ref() {
                if at.elapsed() < CACHE_TTL {
                    return Ok(catalog.clone());
                }
            }
        }
    }
    let catalog = fetch_json(MODELS_DEV_CATALOG_URL, "models.dev catalog").await?;
    if catalog.get("models").and_then(Value::as_object).is_none()
        || catalog.get("providers").and_then(Value::as_object).is_none()
    {
        return Err("The models.dev catalog was missing models or providers.".into());
    }
    if let Ok(mut cache) = MODELS_DEV_CACHE.lock() {
        *cache = Some((Instant::now(), catalog.clone()));
    }
    Ok(catalog)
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
    let mut groups: Vec<_> = PROVIDERS
        .iter()
        .map(|(agent, provider)| AgentModelGroup {
            agent: (*agent).to_string(),
            models: provider_models(catalog, provider),
        })
        .collect();

    // Reference rows enrich advertised IDs only. Never offer them as an agent's model list.
    for (provider, entry) in catalog.as_object().into_iter().flatten() {
        let Some(models) = entry.get("models").and_then(Value::as_object) else {
            continue;
        };
        let rows: Vec<_> = models.iter().filter_map(|(key, model)| {
            let id = model.get("id").and_then(Value::as_str).unwrap_or(key);
            let slug = id.rsplit('/').next()?.to_ascii_lowercase();
            let name = model.get("name").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
            let relevant = matches!(provider.as_str(), "opencode" | "cursor")
                || ["composer", "muse", "flint", "hy4", "big-pickle"].iter()
                    .any(|prefix| slug.starts_with(prefix) || name.starts_with(prefix))
                || (provider == "google" && slug.starts_with("gemini-"))
                || (matches!(provider.as_str(), "xai" | "moonshotai" | "zai" | "deepseek"
                    | "xiaomi" | "nvidia" | "vercel" | "openrouter")
                    && ["grok-", "kimi-", "glm-", "deepseek-", "mimo-", "nemotron-",
                        "nvidia-nemotron-"].iter().any(|prefix| slug.starts_with(prefix)));
            if !relevant {
                return None;
            }
            let free = provider == "opencode" && slug.ends_with("-free");
            catalog_quote(key, model, Some(if free { 0.0 } else { f64::NAN }))
        }).collect();
        if !rows.is_empty() {
            groups.push(AgentModelGroup { agent: format!("@{provider}"), models: rows });
        }
    }
    groups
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
            let id = model
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or(key)
                .trim();
            if id.is_empty() {
                continue;
            }
            let dates = ModelDates::from_catalog(model);
            if dates.release_date.is_some() || dates.last_updated.is_some() {
                if key != id {
                    index.dates.insert((provider_key.clone(), key.to_ascii_lowercase()), dates.clone());
                }
                index.dates.insert((provider_key.clone(), id.to_ascii_lowercase()), dates);
            }
            let Some(input) = model.pointer("/cost/input").and_then(Value::as_f64) else {
                continue;
            };
            let Some(output) = model.pointer("/cost/output").and_then(Value::as_f64) else {
                continue;
            };
            if !input.is_finite() || !output.is_finite() || input < 0.0 || output < 0.0 {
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
            id: id.into(), name: id.into(), input_modalities: None, reasoning: None,
            input_per_million: rate.input, output_per_million: rate.output,
            cache_read_per_million: None,
            cache_write_per_million: None,
            tool_context: rate.tool_context,
            release_date: None,
            last_updated: None,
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

fn gateway_dates(index: &PriceIndex, id: &str) -> ModelDates {
    let id = id.trim().to_ascii_lowercase();
    let mut dates = index.dates.get(&("vercel".into(), id.clone())).cloned().unwrap_or_default();
    if let Some((provider, model)) = id.split_once('/') {
        let provider = catalog_alias(provider).to_owned();
        if let Some(upstream) = index.dates.get(&(provider.clone(), model.into()))
            .or_else(|| index.dates.get(&(provider, id.clone())))
        {
            dates.release_date = dates.release_date.or_else(|| upstream.release_date.clone());
            dates.last_updated = dates.last_updated.or_else(|| upstream.last_updated.clone());
        }
    }
    dates
}

#[tauri::command]
pub async fn gateway_model_dates(ids: Vec<String>) -> Result<HashMap<String, ModelDates>, String> {
    list_agent_models(false).await?;
    let cache = CACHE.lock().map_err(|_| "Model catalog unavailable")?;
    let index = &cache.as_ref().ok_or("Model catalog unavailable")?.prices;
    Ok(ids.into_iter().map(|id| {
        let dates = gateway_dates(index, &id);
        (id, dates)
    }).collect())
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
    let mut quotes: Vec<AgentModelQuote> = models
        .iter()
        .filter_map(|(key, model)| quote(key, model))
        .collect();
    quotes.sort_by(|left, right| {
        right
            .release_date
            .cmp(&left.release_date)
            .then_with(|| left.id.cmp(&right.id))
    });
    quotes
        .into_iter()
        .take(MAX_MODELS)
        .collect()
}

fn tool_context(model: &Value) -> Option<u64> {
    model.pointer("/limit/context").and_then(Value::as_u64)
        .filter(|_| model.get("tool_call").and_then(Value::as_bool) == Some(true))
}

fn quote(key: &str, model: &Value) -> Option<AgentModelQuote> {
    catalog_quote(key, model, None)
}

// Only reference rows can be missing prices. Non-finite numbers serialize as null.
/// Providers use different names for the same input list. Missing or malformed
/// metadata must not disable attachments for an otherwise usable model.
pub(crate) fn input_modalities(model: &Value) -> Option<Vec<String>> {
    let values = model.pointer("/modalities/input")
        .or_else(|| model.get("inputModalities"))
        .or_else(|| model.get("input_modalities"))
        .or_else(|| model.get("input"))?
        .as_array()?;
    let inputs = values.iter().map(|value| {
        let name = value.as_str()?.trim();
        (!name.is_empty()).then(|| name.to_ascii_lowercase())
    }).collect::<Option<Vec<_>>>()?;
    (!inputs.is_empty()).then_some(inputs)
}

fn catalog_quote(key: &str, model: &Value, missing_price: Option<f64>) -> Option<AgentModelQuote> {
    let id = model
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(key)
        .trim();
    if id.is_empty() || !is_chat_model(id, model) {
        return None;
    }
    let price = |path: &str| model.pointer(path).and_then(Value::as_f64)
        .filter(|price| price.is_finite() && *price >= 0.0);
    let input = price("/cost/input").or(missing_price)?;
    let output = price("/cost/output").or(missing_price)?;
    let name = model
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    let dates = ModelDates::from_catalog(model);
    Some(AgentModelQuote {
        id: id.to_string(),
        name: name.to_string(),
        input_modalities: input_modalities(model),
        reasoning: model.get("reasoning").and_then(Value::as_bool),
        release_date: dates.release_date,
        last_updated: dates.last_updated,
        input_per_million: input,
        output_per_million: output,
        cache_read_per_million: price("/cost/cache_read"),
        cache_write_per_million: price("/cost/cache_write"),
        tool_context: tool_context(model),
    })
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
    use super::{gateway_dates, input_modalities, lookup_price, models_from_catalog, prices_from_catalog, quote};

    #[test]
    fn model_input_modalities_keep_text_only_and_unknown_distinct() {
        let model = serde_json::json!({"modalities":{"input":["text"],"output":["text"]},"cost":{"input":1,"output":3}});
        let row = quote("amazon/ergo-1.0", &model).unwrap();
        assert_eq!(serde_json::to_value(row).unwrap()["inputModalities"], serde_json::json!(["text"]));
        assert_eq!(input_modalities(&serde_json::json!({"inputModalities":["text","Image"]})).unwrap(), ["text", "image"]);
        for unknown in [serde_json::json!({}), serde_json::json!({"input":[]}), serde_json::json!({"input":["text",null]})] {
            assert!(input_modalities(&unknown).is_none());
        }
    }

    #[test]
    fn cache_prices_preserve_free_and_omit_missing_or_invalid_rates() {
        let model = serde_json::json!({"cost":{"input":3,"output":15,"cache_read":0,"cache_write":3.75}});
        let row = serde_json::to_value(quote("chat", &model).unwrap()).unwrap();
        assert_eq!(row["cacheReadPerMillion"], 0.0);
        assert_eq!(row["cacheWritePerMillion"], 3.75);
        let model = serde_json::json!({"cost":{"input":3,"output":15,"cache_read":-1}});
        let row = serde_json::to_value(quote("chat", &model).unwrap()).unwrap();
        assert!(row.get("cacheReadPerMillion").is_none());
        assert!(row.get("cacheWritePerMillion").is_none());
    }

    #[test]
    fn catalog_keeps_priced_text_models_and_skips_the_rest() {
        let groups = models_from_catalog(
            r#"{"openai":{"models":{
                "gpt-5.4":{"id":"gpt-5.4","name":"GPT-5.4","release_date":"2026-03-05","last_updated":"2026-04-01","modalities":{"output":["text"]},"cost":{"input":2.5,"output":15}},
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
        assert_eq!(codex.models[0].release_date.as_deref(), Some("2026-03-05"));
        assert_eq!(codex.models[0].last_updated.as_deref(), Some("2026-04-01"));
        assert_eq!(codex.models[1].last_updated, None);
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
    fn references_keep_unpriced_dates_and_provider_specific_names() {
        let groups = models_from_catalog(r#"{
            "cursor":{"models":{"composer-v2.5":{"release_date":"2026-09-01"}}},
            "other":{"models":{"internal":{"name":"Muse Wonder 1.0","cost":{"input":1,"output":2}}}},
            "opencode":{"models":{"flint-v1.1-free":{"last_updated":"2026-09-02"}}}
        }"#).unwrap();
        let entry = |name: &str| &groups.iter().find(|g| g.agent == name).unwrap().models[0];
        assert_eq!(entry("@cursor").release_date.as_deref(), Some("2026-09-01"));
        assert!(serde_json::to_value(entry("@cursor")).unwrap()["inputPerMillion"].is_null());
        assert_eq!(entry("@other").output_per_million, 2.0);
        assert_eq!(entry("@opencode").input_per_million, 0.0);
    }

    #[test]
    fn reference_models_are_separate_from_available_choices() {
        let groups = models_from_catalog(r#"{
            "xai":{"models":{"grok-4.7":{"cost":{"input":1,"output":2}}}},
            "opencode":{"models":{"mimo-v2.6-flash-free":{"release_date":"2026-10-01"}}}
        }"#).unwrap();
        let group = |name: &str| groups.iter().find(|g| g.agent == name).unwrap();
        assert_eq!(group("@xai").models[0].id, "grok-4.7");
        assert_eq!(group("@opencode").models[0].output_per_million, 0.0);
        assert!(group("opencode").models.is_empty());
    }

    #[test]
    fn gateway_dates_fill_missing_fields_from_upstream_without_pricing() {
        let index = prices_from_catalog(&serde_json::json!({
            "vercel": {"models": {"x-ai/test": {"last_updated": "2026-10-01"}}},
            "xai": {"models": {"test": {"release_date": "2026-05-01", "last_updated": "2026-06-01"}}}
        }));
        let dates = gateway_dates(&index, "x-ai/test");
        assert_eq!(dates.release_date.as_deref(), Some("2026-05-01"));
        assert_eq!(dates.last_updated.as_deref(), Some("2026-10-01"));
        assert!(gateway_dates(&index, "other/test").release_date.is_none());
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
