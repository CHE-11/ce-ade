//! Two-tier adaptation of the jev-harness model-router recipe.
use super::{AppHandle, PromptRequest, cheap, check, json, note};
use crate::agents::{AdvertisedModel, advertised_session_models, probe_agent_models};
use serde::Deserialize;
use std::time::Duration;

#[derive(Deserialize)]
struct Response {
    answers: Answers,
}

#[derive(Deserialize)]
struct Answers {
    tier: Tier,
    risk: Risk,
}

#[derive(Deserialize)]
struct Tier {
    choice: String,
    confidence: f64,
}

#[derive(Deserialize)]
struct Risk {
    score: f64,
    confidence: f64,
}

fn available_models(app: &AppHandle, agent: &str) -> Option<Vec<AdvertisedModel>> {
    let settings = crate::app_settings::app_settings(app).ok()?;
    let mut catalog = advertised_session_models(&[agent.to_owned()])
        .into_iter().next()
        .or_else(|| probe_agent_models(agent).ok())?;
    let hidden = settings.agents.hidden_models.get(agent);
    let ignored = crate::model_ignore::ModelIgnore::new(&settings.agents.model_ignore, agent).ok()?;
    catalog.models.retain(|model| !hidden.is_some_and(|ids| ids.contains(&model.id))
        && !ignored.matches(&model.id, &model.name));
    Some(catalog.models)
}

fn payload(prompt: &str, provider: &str, models: &[AdvertisedModel]) -> serde_json::Value {
    let mut state = json!({ "prompt": prompt });
    if !models.is_empty() {
        state["provider"] = json!(provider);
        state["models"] = models.iter().map(|model| json!({
            "id": model.id,
            "name": model.name,
            "thinkingLevels": model.efforts,
            "supportsFast": model.fast,
        })).collect();
    }
    json!({
        "model": "jev-latest",
        "state": state,
        "questions": {
            "tier": {
                "type": "choice",
                "instructions": "How complex is the user's request?",
                "criteria": {
                    "routine": "A self-contained lookup, formatting task or small well-defined edit",
                    "complex": "Multi-step implementation, debugging, design, or missing context"
                }
            },
            "risk": {
                "type": "score",
                "instructions": "How costly would a mistake be?",
                "criteria": ["Low, easy to reverse", "Moderate, significant rework", "High, sensitive or irreversible"]
            }
        }
    })
}

fn routine(answers: Answers) -> bool {
    answers.tier.choice == "routine"
        && (0.7..=1.0).contains(&answers.tier.confidence)
        && (0.7..=1.0).contains(&answers.risk.confidence)
        && (0.0..0.5).contains(&answers.risk.score)
}

async fn classify(request: serde_json::Value, key: String) -> Result<bool, &'static str> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Jev client unavailable.")?;
    let response = client.post("https://api.typesafe.ai/v1/systemone")
        .bearer_auth(key)
        .json(&request)
        .send().await.map_err(|_| "Jev request failed.")?;
    match response.status().as_u16() {
        200 => response.json::<Response>().await
            .map(|result| routine(result.answers))
            .map_err(|_| "Invalid Jev response."),
        401 | 403 => Err("Check the Jev key in Settings → Decision Models."),
        429 => Err("Jev rate limit reached."),
        _ => Err("Jev request rejected."),
    }
}

pub(super) fn route(app: &AppHandle, root: &mut PromptRequest, prompt: Option<&str>) -> Result<(), String> {
    check(&root.turn_id)?;
    let status = |text: &str| note(app, &root.turn_id, &format!("Jev · {text}\n"));
    let Some(prompt) = prompt.map(str::trim).filter(|s| !s.is_empty() && root.attachments.is_empty()) else {
        status("Keeping the selected model for additional context.");
        return Ok(());
    };
    status("Checking complexity and risk…");
    let result = match crate::decision_models::jev_key() {
        Ok(key) => {
            let mut models = Vec::new();
            if root.mode_spec.as_ref().is_some_and(|spec| spec.jev_all_models) {
                models = available_models(app, &root.agent).unwrap_or_default();
                check(&root.turn_id)?;
                if models.is_empty() {
                    status("No models available. Checking the prompt alone.");
                }
            }
            tauri::async_runtime::block_on(classify(payload(prompt, &root.agent, &models), key))
        }
        Err(reason) => Err(reason),
    };
    check(&root.turn_id)?;
    match result {
        Ok(true) => {
            if let Some((model, thinking)) = cheap::lighter_model(app, root) {
                check(&root.turn_id)?;
                status(&format!("Routine request. Using {model}."));
                root.model = Some(model);
                root.thinking = thinking;
                root.fast = None;
            } else {
                status("No compatible lighter model. Keeping the selected model.");
            }
        }
        Ok(false) => status("Complex, risky or uncertain. Keeping the selected model."),
        Err(reason) => status(&format!("{reason} Keeping the selected model.")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jev_only_downshifts_confident_low_risk_requests() {
        let decide = |choice: &str, tier: f64, risk: f64, score: f64| {
            let response: Response = serde_json::from_value(json!({ "answers": {
                "tier": { "type": "choice", "choice": choice, "confidence": tier },
                "risk": { "type": "score", "score": score, "confidence": risk }
            }})).unwrap();
            routine(response.answers)
        };
        assert!(decide("routine", 0.9, 0.8, 0.1));
        assert!(!decide("complex", 0.9, 0.8, 0.1));
        assert!(!decide("routine", 0.69, 0.9, 0.0));
        assert!(!decide("routine", 0.9, 0.69, 0.0));
        assert!(!decide("routine", 0.9, 0.9, 0.5));
        assert!(serde_json::from_value::<Response>(json!({"answers": {}})).is_err());
    }

    #[test]
    fn jev_models_only_extend_state() {
        let plain = payload("sort this list", "codex", &[]);
        assert_eq!(plain["state"], json!({"prompt": "sort this list"}));
        let models: Vec<AdvertisedModel> = serde_json::from_value(json!([
            {"id":"a", "name":"Alpha", "efforts":["low","high"], "fast":true},
            {"id":"b", "name":"Beta", "efforts":[]},
            {"id":"c", "name":"Gamma"}
        ])).unwrap();
        let request = payload("sort this list", "codex", &models);
        assert_eq!(request["questions"], plain["questions"]);
        assert_eq!(request["state"], json!({
            "prompt": "sort this list",
            "provider": "codex",
            "models": [
                {"id":"a", "name":"Alpha", "thinkingLevels":["low","high"], "supportsFast":true},
                {"id":"b", "name":"Beta", "thinkingLevels":[], "supportsFast":false},
                {"id":"c", "name":"Gamma", "thinkingLevels":null, "supportsFast":false}
            ]
        }));
    }
}
