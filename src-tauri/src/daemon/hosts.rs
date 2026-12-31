//! Machine-local connected host registrations (`hosts.json`, mode `0600`) and Paseo-style
//! shareable pairing links (`https://<relay>/#pair=<base64url>`).
//!
//! `hosts.json` stays strictly machine-local (never synced inside App Config / MEGA) because
//! each device holds its own revocable Ed25519 keypair (`DeviceKeypair`) and `cred_...` sign-in.
use super::config::{self, to_http_origin, to_ws_url};
use super::crypto::{DeviceKeypair, b64u_decode, b64u_encode, random_token, sha256_hex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const HOSTS_FILE: &str = "hosts.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingOfferPayload {
    pub v: u32,
    pub relay: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_origin: Option<String>,
    pub host_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_x25519_pk: Option<String>,
    pub host_name: String,
    pub token: String,
}

pub fn build_pairing_link(
    public_origin: &str,
    ws_url: &str,
    host_id: &str,
    host_x25519_pk: &str,
    host_name: &str,
    invite_token: &str,
) -> Result<String, String> {
    let payload = PairingOfferPayload {
        v: 1,
        relay: ws_url.to_owned(),
        public_origin: Some(public_origin.to_owned()),
        host_id: host_id.to_owned(),
        host_x25519_pk: Some(host_x25519_pk.to_owned()),
        host_name: host_name.to_owned(),
        token: invite_token.to_owned(),
    };
    let encoded = b64u_encode(&serde_json::to_vec(&payload).map_err(|e| e.to_string())?);
    Ok(format!("{}/#pair={encoded}", public_origin.trim_end_matches('/')))
}

pub fn parse_pairing_link(input: &str) -> Result<PairingOfferPayload, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Paste a pairing link from the host computer.".into());
    }
    let encoded = if let Some(idx) = trimmed.find("#pair=") {
        &trimmed[idx + 6..]
    } else if let Some(rest) = trimmed.strip_prefix("ce-ade://pair/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("ce-ade://pair?token=") {
        rest
    } else {
        trimmed
    };
    let clean = encoded.split('&').next().unwrap_or(encoded).trim();
    let bytes = b64u_decode(clean).map_err(|_| "Invalid pairing link encoding.".to_owned())?;
    let mut offer: PairingOfferPayload =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid pairing link payload.".to_owned())?;
    if offer.v != 1 {
        return Err(format!("Unsupported pairing link version ({}). Update ce-ade.", offer.v));
    }
    if offer.host_id.len() != 64 || !offer.host_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Pairing link has an invalid host identity fingerprint.".into());
    }
    offer.host_id = offer.host_id.to_ascii_lowercase();
    offer.relay = to_ws_url(&offer.relay, None)?;
    if !offer.token.starts_with("ce_inv_") || offer.token.len() < 20 {
        return Err("Pairing link is missing a valid invite token.".into());
    }
    if offer.host_name.trim().is_empty() {
        offer.host_name = "Remote host".into();
    }
    Ok(offer)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRegistration {
    pub registration_id: String,
    pub label: String,
    pub relay_ws_url: String,
    pub relay_public_origin: String,
    pub host_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_x25519_pk: Option<String>,
    #[serde(default)]
    pub host_os: String,
    pub enabled: bool,
    pub device_keypair: DeviceKeypair,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_invite: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub meta: BTreeMap<String, String>,
    pub added_at_ms: u64,
    #[serde(default)]
    pub last_connected_at_ms: u64,
}

/// Safe public projection of a host registration (never includes private keys, tokens, or passwords).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPublicInfo {
    pub registration_id: String,
    pub label: String,
    pub relay_ws_url: String,
    pub relay_public_origin: String,
    pub host_id: String,
    pub host_os: String,
    pub enabled: bool,
    pub credential_id: Option<String>,
    pub has_pending_invite: bool,
    pub has_password: bool,
    pub permissions: Vec<String>,
    pub meta: BTreeMap<String, String>,
    pub added_at_ms: u64,
    pub last_connected_at_ms: u64,
    pub connected: bool,
    pub state: String,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

impl HostRegistration {
    pub fn to_public(
        &self,
        connected: bool,
        state: String,
        latency_ms: Option<u64>,
        error: Option<String>,
    ) -> HostPublicInfo {
        HostPublicInfo {
            registration_id: self.registration_id.clone(),
            label: self.label.clone(),
            relay_ws_url: self.relay_ws_url.clone(),
            relay_public_origin: self.relay_public_origin.clone(),
            host_id: self.host_id.clone(),
            host_os: self.host_os.clone(),
            enabled: self.enabled,
            credential_id: self.credential_id.clone(),
            has_pending_invite: self.pending_invite.is_some(),
            has_password: self.password.is_some(),
            permissions: self.permissions.clone(),
            meta: self.meta.clone(),
            added_at_ms: self.added_at_ms,
            last_connected_at_ms: self.last_connected_at_ms,
            connected,
            state,
            latency_ms,
            error,
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct HostsFile {
    hosts: Vec<HostRegistration>,
}

pub fn hosts_path(home: &Path) -> PathBuf {
    home.join(HOSTS_FILE)
}

pub fn load_hosts(home: &Path) -> Result<Vec<HostRegistration>, String> {
    let path = hosts_path(home);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let file: HostsFile =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid {}: {e}", path.display()))?;
    Ok(file.hosts)
}

pub fn save_hosts(home: &Path, hosts: &[HostRegistration]) -> Result<(), String> {
    let file = HostsFile {
        hosts: hosts.to_vec(),
    };
    let mut json = serde_json::to_vec_pretty(&file).map_err(|e| e.to_string())?;
    json.push(b'\n');
    config::write_private_file(&hosts_path(home), &json)
}

fn new_registration_id() -> Result<String, String> {
    let tok = random_token("")?;
    Ok(format!("hst_{}", &sha256_hex(tok.as_bytes())[..16]))
}

pub fn upsert_from_pairing_link(
    home: &Path,
    pairing_link: &str,
    custom_label: Option<&str>,
    password: Option<String>,
    meta: BTreeMap<String, String>,
) -> Result<HostRegistration, String> {
    let offer = parse_pairing_link(pairing_link)?;
    let tls = offer.relay.starts_with("wss://");
    let public_origin = match &offer.public_origin {
        Some(origin) if !origin.trim().is_empty() => origin.trim().to_owned(),
        _ => to_http_origin(&offer.relay, tls)?,
    };
    let mut hosts = load_hosts(home)?;
    let now = super::access_db::now_ms();
    let label = custom_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&offer.host_name)
        .chars()
        .take(60)
        .collect::<String>();

    if let Some(existing) = hosts.iter_mut().find(|h| h.host_id == offer.host_id) {
        existing.relay_ws_url = offer.relay;
        existing.relay_public_origin = public_origin;
        existing.host_x25519_pk = offer.host_x25519_pk;
        if custom_label.is_some() {
            existing.label = label;
        }
        // Re-pairing generates a fresh device keypair and redeems the new invite.
        existing.device_keypair = DeviceKeypair::generate()?;
        existing.credential_id = None;
        existing.pending_invite = Some(offer.token);
        if password.is_some() {
            existing.password = password;
        }
        existing.enabled = true;
        for (k, v) in meta {
            existing.meta.insert(k, v);
        }
        let updated = existing.clone();
        save_hosts(home, &hosts)?;
        return Ok(updated);
    }

    let reg = HostRegistration {
        registration_id: new_registration_id()?,
        label,
        relay_ws_url: offer.relay,
        relay_public_origin: public_origin,
        host_id: offer.host_id,
        host_x25519_pk: offer.host_x25519_pk,
        host_os: String::new(),
        enabled: true,
        device_keypair: DeviceKeypair::generate()?,
        credential_id: None,
        pending_invite: Some(offer.token),
        password,
        permissions: Vec::new(),
        meta,
        added_at_ms: now,
        last_connected_at_ms: 0,
    };
    hosts.push(reg.clone());
    save_hosts(home, &hosts)?;
    Ok(reg)
}

pub fn upsert_direct_password_host(
    home: &Path,
    relay_endpoint: &str,
    host_id: &str,
    label: Option<&str>,
    password: String,
    meta: BTreeMap<String, String>,
) -> Result<HostRegistration, String> {
    let clean_host_id = host_id.trim().to_ascii_lowercase();
    if clean_host_id.len() != 64 || !clean_host_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Host ID must be a 64-character hex fingerprint.".into());
    }
    let ws_url = to_ws_url(relay_endpoint, None)?;
    let tls = ws_url.starts_with("wss://");
    let public_origin = to_http_origin(&ws_url, tls)?;
    let mut hosts = load_hosts(home)?;
    let now = super::access_db::now_ms();
    let clean_label = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Remote host")
        .chars()
        .take(60)
        .collect::<String>();

    if let Some(existing) = hosts.iter_mut().find(|h| h.host_id == clean_host_id) {
        existing.relay_ws_url = ws_url;
        existing.relay_public_origin = public_origin;
        if label.is_some() {
            existing.label = clean_label;
        }
        existing.password = Some(password);
        existing.enabled = true;
        for (k, v) in meta {
            existing.meta.insert(k, v);
        }
        let updated = existing.clone();
        save_hosts(home, &hosts)?;
        return Ok(updated);
    }

    let reg = HostRegistration {
        registration_id: new_registration_id()?,
        label: clean_label,
        relay_ws_url: ws_url,
        relay_public_origin: public_origin,
        host_id: clean_host_id,
        host_x25519_pk: None,
        host_os: String::new(),
        enabled: true,
        device_keypair: DeviceKeypair::generate()?,
        credential_id: None,
        pending_invite: None,
        password: Some(password),
        permissions: Vec::new(),
        meta,
        added_at_ms: now,
        last_connected_at_ms: 0,
    };
    hosts.push(reg.clone());
    save_hosts(home, &hosts)?;
    Ok(reg)
}
