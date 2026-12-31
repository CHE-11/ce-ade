//! Persistent Paseo-style daemon configuration (`$CE_ADE_HOME/config.json`) with foreground
//! environment overrides (`CE_ADE_*`) and runtime-safe hot-reload diffing.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

pub const CONFIG_FILE: &str = "config.json";
pub const DEFAULT_RELAY_ENDPOINT: &str = "";
pub const BCRYPT_COST: u32 = 12;
pub const MAX_PASSWORD_BYTES: usize = 72;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LaunchMode {
    /// Managed background daemon (`ce-ade daemon start` or Desktop). `config.json` is authoritative.
    Background,
    /// Attached deployment supervisor (`ce-ade daemon run`). `CE_ADE_*` env vars override `config.json`.
    Foreground,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RelayConfig {
    pub enabled: bool,
    pub endpoint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_tls: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthConfig {
    /// Bcrypt hash (cost 12) of the host password. Never returned unredacted by `config get`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DaemonSection {
    pub name: String,
    pub relay: RelayConfig,
    pub auth: AuthConfig,
}

impl Default for DaemonSection {
    fn default() -> Self {
        Self {
            name: default_host_name(),
            relay: RelayConfig::default(),
            auth: AuthConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigFile {
    pub daemon: DaemonSection,
}

#[derive(Clone, Debug, Default)]
pub struct EnvOverrides {
    pub relay_enabled: Option<bool>,
    pub relay_endpoint: Option<String>,
    pub relay_public_endpoint: Option<String>,
    pub relay_use_tls: Option<bool>,
    pub password_hash: Option<String>,
    pub locked_paths: BTreeSet<String>,
}

impl EnvOverrides {
    pub fn capture(mode: LaunchMode) -> Result<Self, String> {
        if mode == LaunchMode::Background {
            return Ok(Self::default());
        }
        let mut out = Self::default();
        if let Ok(raw) = std::env::var("CE_ADE_RELAY_ENABLED") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                out.relay_enabled = Some(parse_bool(trimmed, "CE_ADE_RELAY_ENABLED")?);
                out.locked_paths.insert("daemon.relay.enabled".into());
            }
        }
        if let Ok(raw) = std::env::var("CE_ADE_RELAY_ENDPOINT") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                validate_relay_endpoint(trimmed)?;
                out.relay_endpoint = Some(trimmed.to_owned());
                out.locked_paths.insert("daemon.relay.endpoint".into());
            }
        }
        if let Ok(raw) = std::env::var("CE_ADE_RELAY_PUBLIC_ENDPOINT") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                validate_relay_endpoint(trimmed)?;
                out.relay_public_endpoint = Some(trimmed.to_owned());
                out.locked_paths.insert("daemon.relay.publicEndpoint".into());
            }
        }
        if let Ok(raw) = std::env::var("CE_ADE_RELAY_USE_TLS") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                out.relay_use_tls = Some(parse_bool(trimmed, "CE_ADE_RELAY_USE_TLS")?);
                out.locked_paths.insert("daemon.relay.useTls".into());
            }
        }
        if let Ok(raw) = std::env::var("CE_ADE_PASSWORD")
            && !raw.is_empty()
        {
            out.password_hash = Some(hash_password(&raw)?);
            out.locked_paths.insert("daemon.auth.password".into());
        }
        Ok(out)
    }

    pub fn apply(&self, base: &ConfigFile) -> ConfigFile {
        let mut merged = base.clone();
        if let Some(enabled) = self.relay_enabled {
            merged.daemon.relay.enabled = enabled;
        }
        if let Some(endpoint) = &self.relay_endpoint {
            merged.daemon.relay.endpoint = endpoint.clone();
        }
        if let Some(pub_ep) = &self.relay_public_endpoint {
            merged.daemon.relay.public_endpoint = Some(pub_ep.clone());
        }
        if let Some(use_tls) = self.relay_use_tls {
            merged.daemon.relay.use_tls = Some(use_tls);
        }
        if let Some(pw) = &self.password_hash {
            merged.daemon.auth.password = Some(pw.clone());
        }
        merged
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReloadReport {
    pub applied_paths: Vec<String>,
    pub restart_required_paths: Vec<String>,
    pub override_controlled_paths: Vec<String>,
}

pub fn default_host_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(40).collect())
        .unwrap_or_else(|| "My computer".to_owned())
}

pub fn config_path(home: &Path) -> PathBuf {
    home.join(CONFIG_FILE)
}

pub fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(|e| format!("Could not write {}: {e}", path.display()))?
        };
        #[cfg(not(unix))]
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        use std::io::Write;
        file.write_all(bytes)
            .and_then(|()| file.sync_all())
            .map_err(|e| format!("Could not flush {}: {e}", path.display()))?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save {}: {e}", path.display())
    })
}

pub fn load(home: &Path) -> Result<ConfigFile, String> {
    let path = config_path(home);
    if !path.exists() {
        return Ok(ConfigFile::default());
    }
    let bytes = fs::read(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let mut cfg: ConfigFile =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid {}: {e}", path.display()))?;
    if cfg.daemon.name.trim().is_empty() {
        cfg.daemon.name = default_host_name();
    }
    Ok(cfg)
}

pub fn save(home: &Path, cfg: &ConfigFile) -> Result<(), String> {
    if !cfg.daemon.relay.endpoint.trim().is_empty() {
        validate_relay_endpoint(&cfg.daemon.relay.endpoint)?;
    }
    if let Some(public_ep) = &cfg.daemon.relay.public_endpoint
        && !public_ep.trim().is_empty()
    {
        validate_relay_endpoint(public_ep)?;
    }
    let mut out = serde_json::to_vec_pretty(cfg).map_err(|e| e.to_string())?;
    out.push(b'\n');
    write_private_file(&config_path(home), &out)
}

fn parse_bool(raw: &str, name: &str) -> Result<bool, String> {
    match raw.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(format!("Invalid boolean in {name}: expected true or false.")),
    }
}

/// Normalizes a relay endpoint (`wss://host`, `https://host`, `ws://127.0.0.1:3000`, or `host:port`)
/// into a canonical WebSocket `/ws` URL and public HTTP/HTTPS origin for pairing links.
pub fn resolve_relay_urls(relay: &RelayConfig) -> Result<Option<(String, String)>, String> {
    let raw = relay.endpoint.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let ws_url = to_ws_url(raw, relay.use_tls)?;
    let public_raw = relay
        .public_endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(raw);
    let public_tls = relay.use_tls.unwrap_or_else(|| implies_tls(public_raw, implies_tls(raw, true)));
    let public_origin = to_http_origin(public_raw, public_tls)?;
    Ok(Some((ws_url, public_origin)))
}

pub fn validate_relay_endpoint(raw: &str) -> Result<(), String> {
    let _ = to_ws_url(raw.trim(), None)?;
    Ok(())
}

fn implies_tls(raw: &str, default_tls: bool) -> bool {
    if raw.starts_with("wss://") || raw.starts_with("https://") {
        true
    } else if raw.starts_with("ws://") || raw.starts_with("http://") {
        false
    } else if raw.ends_with(":443") || !raw.contains(':') {
        true
    } else {
        default_tls
    }
}

pub fn to_ws_url(raw: &str, tls_override: Option<bool>) -> Result<String, String> {
    if raw.is_empty() {
        return Err("Relay endpoint cannot be empty.".into());
    }
    let with_scheme = if raw.contains("://") {
        raw.to_owned()
    } else {
        let tls = tls_override.unwrap_or_else(|| raw.ends_with(":443") || !raw.contains(':'));
        format!("{}://{raw}", if tls { "wss" } else { "ws" })
    };
    let parsed = url::Url::parse(&with_scheme)
        .map_err(|e| format!("Invalid relay address \"{raw}\": {e}"))?;
    if !matches!(parsed.scheme(), "ws" | "wss" | "http" | "https") {
        return Err("Relay endpoint must use wss://, https://, ws://, or http://.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Relay endpoint must not contain credentials, query parameters, or fragments.".into());
    }
    let path = parsed.path();
    if !matches!(path, "" | "/" | "/ws" | "/ws/") {
        return Err("Relay endpoint must point to the root of the relay host (it answers at /ws).".into());
    }
    let host = parsed.host_str().ok_or("Relay endpoint is missing a hostname.")?;
    let tls = tls_override.unwrap_or_else(|| matches!(parsed.scheme(), "wss" | "https"));
    let scheme = if tls { "wss" } else { "ws" };
    let host_fmt = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    match parsed.port() {
        Some(port) => Ok(format!("{scheme}://{host_fmt}:{port}/ws")),
        None => Ok(format!("{scheme}://{host_fmt}/ws")),
    }
}

pub fn to_http_origin(raw: &str, tls: bool) -> Result<String, String> {
    let ws = to_ws_url(raw, Some(tls))?;
    let parsed = url::Url::parse(&ws).map_err(|e| e.to_string())?;
    let host = parsed.host_str().ok_or("Invalid relay host.")?;
    let scheme = if tls { "https" } else { "http" };
    let host_fmt = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    match parsed.port() {
        Some(port) => Ok(format!("{scheme}://{host_fmt}:{port}")),
        None => Ok(format!("{scheme}://{host_fmt}")),
    }
}

pub fn hash_password(password: &str) -> Result<String, String> {
    if password.is_empty() {
        return Err("Host password cannot be empty.".into());
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(format!("Host password cannot exceed {MAX_PASSWORD_BYTES} UTF-8 bytes."));
    }
    bcrypt::hash(password, BCRYPT_COST).map_err(|e| format!("Could not hash host password: {e}"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    if password.is_empty() || password.len() > MAX_PASSWORD_BYTES {
        return false;
    }
    bcrypt::verify(password, hash).unwrap_or(false)
}

pub fn redacted_json(cfg: &ConfigFile) -> Value {
    let mut val = serde_json::to_value(cfg).unwrap_or_else(|_| json!({}));
    if val["daemon"]["auth"]["password"].is_string() {
        val["daemon"]["auth"]["password"] = json!("[REDACTED]");
    }
    val
}

pub fn get_path(cfg: &ConfigFile, dot_path: Option<&str>) -> Result<Value, String> {
    let root = redacted_json(cfg);
    let Some(path) = dot_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(root);
    };
    let mut cursor = &root;
    for part in path.split('.') {
        cursor = cursor
            .get(part)
            .ok_or_else(|| format!("Unknown configuration path: {path}"))?;
    }
    Ok(cursor.clone())
}

pub fn set_path(cfg: &mut ConfigFile, dot_path: &str, value: Value, locked: &BTreeSet<String>) -> Result<(), String> {
    let path = dot_path.trim();
    if locked.contains(path) {
        return Err(format!(
            "{path} is controlled by a launch environment variable on the running daemon. Update the environment and restart."
        ));
    }
    match path {
        "daemon.name" => {
            let s = value.as_str().ok_or("daemon.name must be a string.")?.trim();
            if s.is_empty() {
                return Err("daemon.name cannot be empty.".into());
            }
            cfg.daemon.name = s.chars().take(40).collect();
        }
        "daemon.relay.enabled" => {
            cfg.daemon.relay.enabled = value.as_bool().ok_or("daemon.relay.enabled must be true or false.")?;
        }
        "daemon.relay.endpoint" => {
            let s = value.as_str().ok_or("daemon.relay.endpoint must be a string.")?.trim();
            if !s.is_empty() {
                validate_relay_endpoint(s)?;
            }
            cfg.daemon.relay.endpoint = s.to_owned();
        }
        "daemon.relay.publicEndpoint" => {
            let s = value.as_str().ok_or("daemon.relay.publicEndpoint must be a string.")?.trim();
            if s.is_empty() {
                cfg.daemon.relay.public_endpoint = None;
            } else {
                validate_relay_endpoint(s)?;
                cfg.daemon.relay.public_endpoint = Some(s.to_owned());
            }
        }
        "daemon.relay.useTls" => {
            cfg.daemon.relay.use_tls = Some(value.as_bool().ok_or("daemon.relay.useTls must be true or false.")?);
        }
        "daemon.auth.password" => {
            return Err("Use `ce-ade daemon set-password` to set or remove the host password.".into());
        }
        _ => return Err(format!("Unsupported configuration key: {path}")),
    }
    Ok(())
}

pub fn unset_path(cfg: &mut ConfigFile, dot_path: &str, locked: &BTreeSet<String>) -> Result<(), String> {
    let path = dot_path.trim();
    if locked.contains(path) {
        return Err(format!(
            "{path} is controlled by a launch environment variable on the running daemon. Unset the environment variable and restart."
        ));
    }
    match path {
        "daemon.name" => cfg.daemon.name = default_host_name(),
        "daemon.relay.enabled" => cfg.daemon.relay.enabled = false,
        "daemon.relay.endpoint" => {
            if locked.contains("daemon.relay.publicEndpoint") || locked.contains("daemon.relay.useTls") {
                return Err("Relay publicEndpoint or useTls is controlled by an environment override.".into());
            }
            cfg.daemon.relay.endpoint.clear();
            cfg.daemon.relay.public_endpoint = None;
            cfg.daemon.relay.use_tls = None;
        }
        "daemon.relay.publicEndpoint" => cfg.daemon.relay.public_endpoint = None,
        "daemon.relay.useTls" => cfg.daemon.relay.use_tls = None,
        "daemon.auth.password" => {
            return Err("Use `ce-ade daemon set-password --remove` to clear the host password.".into());
        }
        _ => return Err(format!("Unsupported configuration key: {path}")),
    }
    Ok(())
}

pub fn diff_reload(previous: &ConfigFile, next_raw: &ConfigFile, overrides: &EnvOverrides) -> (ConfigFile, ReloadReport) {
    let next_effective = overrides.apply(next_raw);
    let mut report = ReloadReport::default();
    let checks = [
        ("daemon.name", previous.daemon.name != next_raw.daemon.name, previous.daemon.name != next_effective.daemon.name),
        (
            "daemon.relay.enabled",
            previous.daemon.relay.enabled != next_raw.daemon.relay.enabled,
            previous.daemon.relay.enabled != next_effective.daemon.relay.enabled,
        ),
        (
            "daemon.relay.endpoint",
            previous.daemon.relay.endpoint != next_raw.daemon.relay.endpoint,
            previous.daemon.relay.endpoint != next_effective.daemon.relay.endpoint,
        ),
        (
            "daemon.relay.publicEndpoint",
            previous.daemon.relay.public_endpoint != next_raw.daemon.relay.public_endpoint,
            previous.daemon.relay.public_endpoint != next_effective.daemon.relay.public_endpoint,
        ),
        (
            "daemon.relay.useTls",
            previous.daemon.relay.use_tls != next_raw.daemon.relay.use_tls,
            previous.daemon.relay.use_tls != next_effective.daemon.relay.use_tls,
        ),
        (
            "daemon.auth.password",
            previous.daemon.auth.password != next_raw.daemon.auth.password,
            previous.daemon.auth.password != next_effective.daemon.auth.password,
        ),
    ];
    for (key, raw_changed, eff_changed) in checks {
        if overrides.locked_paths.contains(key) && raw_changed {
            report.override_controlled_paths.push(key.to_owned());
        } else if eff_changed {
            report.applied_paths.push(key.to_owned());
        }
    }
    (next_effective, report)
}
