use super::command::git;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{path::Path, process::Command};

#[cfg(windows)]
fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(crate::app_settings::profile(), "github-sync-token")
        .map_err(|_| "Cannot open the GitHub sync credential.".to_owned())
}

// Only the Windows native keyring is enabled in this build.
#[cfg(not(windows))]
static SESSION: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub(super) fn read() -> Result<Option<String>, String> {
    #[cfg(windows)]
    match entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Cannot read the GitHub sync token. Check Git & GitHub settings.".into()),
    }
    #[cfg(not(windows))]
    SESSION
        .lock()
        .map(|value| value.clone())
        .map_err(|_| "Token unavailable".into())
}

#[derive(serde::Serialize)]
pub(crate) struct SyncAuth {
    enabled: bool,
    persistent: bool,
}

#[tauri::command]
pub(crate) fn github_sync_auth() -> Result<SyncAuth, String> {
    Ok(SyncAuth {
        enabled: read()?.is_some(),
        persistent: cfg!(windows),
    })
}

fn valid(token: &str) -> bool {
    token.starts_with("github_pat_")
        && (24..=255).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

#[tauri::command]
pub(crate) fn set_github_sync_token(token: Option<String>) -> Result<SyncAuth, String> {
    let value = token.as_deref().map(str::trim);
    if value.is_some_and(|s| !valid(s)) {
        return Err("Enter a fine-grained GitHub token beginning with github_pat_.".into());
    }
    #[cfg(windows)]
    {
        let entry = entry()?;
        match value {
            Some(s) => entry.set_password(s),
            None => match entry.delete_credential() {
                Err(keyring::Error::NoEntry) => Ok(()),
                result => result,
            },
        }
        .map_err(|_| "Could not update the GitHub sync token in Windows Credential Manager.")?;
    }
    #[cfg(not(windows))]
    {
        *SESSION.lock().map_err(|_| "Token unavailable")? = value.map(str::to_owned);
    }
    github_sync_auth()
}

fn github_https(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower
        .strip_prefix("https://github.com/")
        .is_some_and(|path| {
            let mut parts = path.trim_end_matches('/').split('/');
            let valid_part = |part: &str| {
                !part.is_empty()
                    && part != "."
                    && part != ".."
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            };
            parts.next().is_some_and(valid_part)
                && parts.next().is_some_and(valid_part)
                && parts.next().is_none()
        })
}

pub(super) fn configure(
    command: &mut Command,
    dir: &Path,
    remote: &str,
    push: bool,
    token: &str,
) -> Result<(), String> {
    let urls = if push {
        git(dir, &["remote", "get-url", "--push", "--all", "--", remote])?
    } else {
        git(dir, &["remote", "get-url", "--", remote])?
    };
    if !github_https(urls.trim_end()) {
        return Err("Token sync requires a single https://github.com/OWNER/REPO remote without embedded credentials. Check Git & GitHub settings.".into());
    }
    // Keep the header out of URLs, argv and persistent Git configuration.
    let basic = STANDARD.encode(format!("x-access-token:{token}"));
    command
        .env(
            "CE_ADE_SYNC_HEADER",
            format!("Authorization: Basic {basic}"),
        )
        .env("GIT_ASKPASS", "false")
        .env("GIT_ALLOW_PROTOCOL", "https")
        .args([
            "-c",
            "credential.helper=",
            "-c",
            "credential.interactive=false",
            "-c",
            "http.extraHeader=",
            "-c",
            "http.https://github.com/.extraHeader=",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.sslVerify=true",
            "--config-env=http.https://github.com/.extraHeader=CE_ADE_SYNC_HEADER",
        ]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restrict_sync_destination() {
        assert!(github_https("https://github.com/org/repo.git"));
        for url in [
            "git@github.com:org/repo",
            "https://github.com.example/org/repo",
            "https://user@github.com/org/repo",
            "https://github.com/org/repo\nhttps://github.com/org/other",
        ] {
            assert!(!github_https(url));
        }
    }

    #[test]
    fn reject_invalid_input() {
        assert!(valid("github_pat_1234567890_example"));
        assert!(!valid("github_pat_1234567890_example\nother"));
        assert!(!valid(""));
    }
}
