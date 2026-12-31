use keyring::{Entry, Error};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    Jev,
    GeminiDecisions,
}

impl Provider {
    fn account(&self) -> &'static str {
        match self {
            Self::Jev => "decision-model-jev",
            Self::GeminiDecisions => "decision-model-gemini-decisions",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum KeyRequest {
    Status,
    Save { key: String },
    Remove,
}

fn apply(entry: &Entry, request: KeyRequest) -> Result<bool, String> {
    match request {
        KeyRequest::Status => match entry.get_password() {
            Ok(key) => Ok(!key.is_empty()),
            Err(Error::NoEntry) => Ok(false),
            Err(_) => Err("Could not check the credential manager.".into()),
        },
        KeyRequest::Save { key } => {
            let key = key.trim();
            if key.is_empty() {
                return Err("Enter an API key.".into());
            }
            entry.set_password(key).map_err(|_| "Could not save the API key.")?;
            Ok(true)
        }
        KeyRequest::Remove => match entry.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(false),
            Err(_) => Err("Could not remove the API key.".into()),
        },
    }
}

pub(crate) fn jev_key() -> Result<String, &'static str> {
    Entry::new(crate::app_settings::profile(), Provider::Jev.account())
        .and_then(|entry| entry.get_password())
        .map_err(|error| match error {
            Error::NoEntry => "Add a Jev key in Settings → Decision Models.",
            _ => "Cannot access the Jev credential.",
        })
}

#[tauri::command]
pub async fn decision_model_key(provider: Provider, request: KeyRequest) -> Result<bool, String> {
    // keyring falls back to an in-memory mock on platforms without a native backend.
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("Credential storage is unavailable on this platform.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let entry = Entry::new(crate::app_settings::profile(), provider.account())
            .map_err(|_| "Could not open the credential manager.")?;
        apply(&entry, request)
    })
    .await
    .map_err(|_| "Credential operation failed.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decision_key_lifecycle() {
        assert_ne!(Provider::Jev.account(), Provider::GeminiDecisions.account());
        let entry = Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
        assert_eq!(apply(&entry, KeyRequest::Status), Ok(false));
        for key in ["first", "replacement"] {
            assert_eq!(apply(&entry, KeyRequest::Save { key: key.into() }), Ok(true));
            assert_eq!(entry.get_password().unwrap(), key);
        }
        assert!(apply(&entry, KeyRequest::Save { key: " ".into() }).is_err());
        assert_eq!(apply(&entry, KeyRequest::Status), Ok(true));
        assert_eq!(apply(&entry, KeyRequest::Remove), Ok(false));
        assert_eq!(apply(&entry, KeyRequest::Status), Ok(false));
    }
}
