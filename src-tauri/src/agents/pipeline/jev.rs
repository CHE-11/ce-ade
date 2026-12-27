//! Two-tier adaptation of the jev-harness model-router recipe.
use super::{AppHandle, PromptRequest, cheap, check, json, note};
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

fn payload(prompt: &str) -> serde_json::Value {
    json!({
        "model": "jev-latest",
        "state": { "prompt": prompt },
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

async fn classify(prompt: &str, key: String) -> Result<bool, &'static str> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Jev client unavailable.")?;
    let response = client.post("https://api.typesafe.ai/v1/systemone")
        .bearer_auth(key)
        .json(&payload(prompt))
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
    let result = crate::decision_models::jev_key()
        .and_then(|key| tauri::async_runtime::block_on(classify(prompt, key)));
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
        assert_eq!(payload("sort this list")["state"], json!({"prompt": "sort this list"}));
    }
}
