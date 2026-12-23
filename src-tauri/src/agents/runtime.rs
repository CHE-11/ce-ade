use super::{AppHandle, PromptRequest, TurnResult};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub(super) const PASEO_VERSION: &str = "0.22.3";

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
        sdk_version: PASEO_VERSION,
    }
}

#[cfg(test)]
std::thread_local! { static TEST_PASEO: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

pub fn paseo() -> bool {
    #[cfg(test)]
    if TEST_PASEO.get() {
        return true;
    }
    super::emitter()
        .map(|app| crate::app_settings::selected_paseo(app).unwrap_or(true))
        .unwrap_or(!cfg!(test))
}

pub fn validate(requested: Option<RuntimeId>) -> Result<(), String> {
    if let Some(requested) = requested {
        let selected = match super::emitter() {
            Some(app) => crate::app_settings::selected_paseo(app)?,
            None => paseo(),
        };
        if selected != (requested == RuntimeId::Paseo) {
            return Err("Agent runtime changed. Refresh this chat before continuing.".into());
        }
    }
    Ok(())
}

pub fn require_acpx() -> Result<(), String> {
    if paseo() {
        return Err("Switch to ACPX to use this operation.".into());
    }
    Ok(())
}

type Adapter = fn(&AppHandle, PromptRequest) -> Result<TurnResult, String>;

pub fn dispatch(request: &PromptRequest) -> Adapter {
    match request.runtime {
        RuntimeId::Acpx => super::prompt_acpx,
        RuntimeId::Paseo => super::paseo_chat::prompt_paseo,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn paseo_rejects_acpx_before_resolving_any_executable() {
        TEST_PASEO.set(true);
        assert!(validate(Some(RuntimeId::Acpx)).is_err());
        assert!(validate(Some(RuntimeId::Paseo)).is_ok());
        for provider in ["codex", "gemini", "copilot", "freehand-wsl-test"] {
            for operation in ["history", "new", "ensure", "prompt", "cancel", "--version"] {
                let mut args = vec![operation.to_string()];
                assert!(
                    matches!(super::super::runner_for("project",provider,&mut args),Err(e) if e.contains("Switch to ACPX"))
                );
            }
        }
        assert!(super::super::acpx().is_err());
        TEST_PASEO.set(false);
    }

    #[test]
    fn routes_production_prompt_and_rejects_unknown_runtime() {
        let mut payload =
            json!({"project":"repo","turnId":"t","session":"s","agent":"codex","prompt":"test"});
        for runtime in [None, Some("acpx"), Some("paseo")] {
            if let Some(id) = runtime {
                payload["runtime"] = json!(id);
            }
            let request: PromptRequest = from_value(payload.clone()).unwrap();
            assert_eq!(
                std::ptr::fn_addr_eq(dispatch(&request), super::super::prompt_acpx as Adapter),
                runtime != Some("paseo")
            );
            assert_eq!(
                serde_json::to_value(request.runtime).unwrap(),
                json!(runtime.unwrap_or("acpx"))
            );
        }
        payload["runtime"] = json!("../unknown");
        assert!(from_value::<PromptRequest>(payload).is_err());
    }
}
