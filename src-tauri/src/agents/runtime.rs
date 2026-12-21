use super::{AppHandle, PromptRequest, TurnResult};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeId {
    #[default]
    Acpx,
    Paseo,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installation {
    path: Option<PathBuf>,
    version: Option<String>,
    sdk_version: &'static str,
}

pub fn installation() -> Installation {
    let (path, version) = crate::agent_cli::paseo_installation().unzip();
    Installation {
        path,
        version,
        sdk_version: "0.22.1",
    }
}

pub fn authorize_session(runtime: Option<RuntimeId>) -> Result<(), String> {
    match runtime.unwrap_or_default() {
        RuntimeId::Acpx => Ok(()),
        RuntimeId::Paseo => {
            Err("Paseo sessions are blocked. Project isolation has not been verified.".into())
        }
    }
}

type Adapter = fn(&AppHandle, PromptRequest) -> Result<TurnResult, String>;

// Check before registering the writer or turn. Discovery alone does not
// establish that the provider enforces this project's tool restrictions.
pub fn dispatch(request: &PromptRequest) -> Result<Adapter, String> {
    authorize_session(Some(request.runtime))?;
    Ok(super::prompt_acpx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn routes_production_prompt_and_rejects_unknown_runtime() {
        let mut payload =
            json!({"project":"repo","turnId":"t","session":"s","agent":"codex","prompt":"test"});
        for runtime in [None, Some("acpx"), Some("paseo")] {
            if let Some(id) = runtime {
                payload["runtime"] = json!(id);
            }
            let request: PromptRequest = from_value(payload.clone()).unwrap();
            assert_eq!(dispatch(&request).is_ok(), runtime != Some("paseo"));
            assert_eq!(
                serde_json::to_value(request.runtime).unwrap(),
                json!(runtime.unwrap_or("acpx"))
            );
        }
        payload["runtime"] = json!("../unknown");
        assert!(from_value::<PromptRequest>(payload).is_err());
    }
}
