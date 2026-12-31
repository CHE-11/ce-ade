//! Paseo-style access control, single-use invites, saved Ed25519 device sign-ins,
//! semantic permissions, host password rate-limiting, and daemon project registry in SQLite (`daemon.db`).
use super::config;
use super::crypto::{device_auth_transcript, random_token, sha256_hex, verify_ed25519_b64};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DB_FILE: &str = "daemon.db";
pub const DEFAULT_INVITE_TTL_MS: u64 = 24 * 60 * 60 * 1000;
pub const MAX_INVITE_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000;

pub const PERM_DAEMON_READ: &str = "daemon.read";
pub const PERM_DAEMON_MANAGE: &str = "daemon.manage";
pub const PERM_TUNNEL_MANAGE: &str = "tunnel.manage";
pub const PERM_ACCESS_MANAGE: &str = "access.manage";
pub const PERM_WORKSPACE_READ: &str = "workspace.read";
pub const PERM_WORKSPACE_WRITE: &str = "workspace.write";
pub const PERM_WORKSPACE_MANAGE: &str = "workspace.manage";
pub const PERM_AUTOMATION_MANAGE: &str = "automation.manage";

pub const ALL_PERMISSIONS: &[&str] = &[
    PERM_DAEMON_READ,
    PERM_DAEMON_MANAGE,
    PERM_TUNNEL_MANAGE,
    PERM_ACCESS_MANAGE,
    PERM_WORKSPACE_READ,
    PERM_WORKSPACE_WRITE,
    PERM_WORKSPACE_MANAGE,
    PERM_AUTOMATION_MANAGE,
];

pub const COLLABORATOR_PERMISSIONS: &[&str] = &[
    PERM_DAEMON_READ,
    PERM_WORKSPACE_READ,
    PERM_WORKSPACE_WRITE,
    PERM_WORKSPACE_MANAGE,
    PERM_AUTOMATION_MANAGE,
];

pub fn expand_role_preset(role: &str) -> Result<Vec<String>, String> {
    match role.trim().to_ascii_lowercase().as_str() {
        "owner" => Ok(ALL_PERMISSIONS.iter().map(|s| (*s).to_owned()).collect()),
        "collaborator" => Ok(COLLABORATOR_PERMISSIONS.iter().map(|s| (*s).to_owned()).collect()),
        other => Err(format!("Unsupported role preset \"{other}\". Choose owner or collaborator.")),
    }
}

pub fn parse_duration_ms(text: &str) -> Result<u64, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_INVITE_TTL_MS);
    }
    let split = trimmed
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(trimmed.len());
    let num: u64 = trimmed[..split]
        .parse()
        .map_err(|_| format!("Invalid duration \"{trimmed}\"."))?;
    let mult = match trimmed[split..].trim().to_ascii_lowercase().as_str() {
        "" | "s" | "sec" | "secs" => 1000,
        "m" | "min" | "mins" => 60 * 1000,
        "h" | "hr" | "hrs" => 60 * 60 * 1000,
        "d" | "day" | "days" => 24 * 60 * 60 * 1000,
        unit => return Err(format!("Unsupported duration unit \"{unit}\" (use s, m, h, or d).")),
    };
    let ms = num.saturating_mul(mult);
    if ms == 0 || ms > MAX_INVITE_TTL_MS {
        return Err("Invite expiration must be between 1 second and 30 days.".into());
    }
    Ok(ms)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn short_id(prefix: &str) -> Result<String, String> {
    let tok = random_token("")?;
    let hex = sha256_hex(tok.as_bytes());
    Ok(format!("{prefix}_{}", &hex[..16]))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticatedPrincipal {
    pub account_id: String,
    pub account_name: String,
    pub credential_id: Option<String>,
    pub device_name: String,
    pub permissions: BTreeSet<String>,
    pub via_password: bool,
}

impl AuthenticatedPrincipal {
    pub fn local_owner() -> Self {
        Self {
            account_id: "owner".into(),
            account_name: "Owner".into(),
            credential_id: None,
            device_name: "Local IPC".into(),
            permissions: ALL_PERMISSIONS.iter().map(|s| (*s).to_owned()).collect(),
            via_password: false,
        }
    }

    pub fn has(&self, permission: &str) -> bool {
        self.permissions.contains(permission)
    }

    pub fn require(&self, permission: &str) -> Result<(), String> {
        if self.has(permission) {
            Ok(())
        } else {
            Err(format!("Permission denied: missing {permission}."))
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub id: String,
    pub name: String,
    pub role: String,
    pub permissions: Vec<String>,
    pub created_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSummary {
    pub id: String,
    pub account_id: String,
    pub account_name: String,
    pub device_name: String,
    pub device_type: String,
    pub has_push: bool,
    pub created_at_ms: u64,
    pub last_seen_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteSummary {
    pub id: String,
    pub target_account_id: Option<String>,
    pub new_account_name: Option<String>,
    pub role: String,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedInvite {
    pub id: String,
    pub token: String,
    pub role: String,
    pub expires_at_ms: u64,
    pub target_account_id: Option<String>,
    pub new_account_name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessStatus {
    pub access_enabled: bool,
    pub require_relay_invites: bool,
    pub password_configured: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessListing {
    pub status: AccessStatus,
    pub accounts: Vec<AccountSummary>,
    pub credentials: Vec<CredentialSummary>,
    pub invites: Vec<InviteSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredProject {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at_ms: u64,
    pub last_opened_at_ms: u64,
}

#[derive(Clone, Debug, Default)]
pub struct RevokeOutcome {
    pub kind: &'static str,
    pub revoked_credential_ids: Vec<String>,
    pub revoked_account_id: Option<String>,
}

pub struct AccessDb {
    path: PathBuf,
    conn: Mutex<Connection>,
}

impl AccessDb {
    pub fn open(home: &Path) -> Result<Self, String> {
        config::ensure_private_dir(home)?;
        let path = home.join(DB_FILE);
        let conn = Connection::open(&path)
            .map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS access_settings (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 access_enabled INTEGER NOT NULL DEFAULT 1,
                 require_relay_invites INTEGER NOT NULL DEFAULT 1
             );
             INSERT OR IGNORE INTO access_settings (id, access_enabled, require_relay_invites)
             VALUES (1, 1, 1);

             CREATE TABLE IF NOT EXISTS accounts (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 role_preset TEXT NOT NULL,
                 permissions_json TEXT NOT NULL,
                 created_at_ms INTEGER NOT NULL,
                 removed INTEGER NOT NULL DEFAULT 0
             );

             CREATE TABLE IF NOT EXISTS credentials (
                 id TEXT PRIMARY KEY,
                 account_id TEXT NOT NULL,
                 device_name TEXT NOT NULL,
                 device_type TEXT NOT NULL,
                 ed25519_pk TEXT NOT NULL UNIQUE,
                 push_subscription_json TEXT,
                 created_at_ms INTEGER NOT NULL,
                 last_seen_at_ms INTEGER NOT NULL
             );

             CREATE TABLE IF NOT EXISTS invites (
                 id TEXT PRIMARY KEY,
                 token_sha256 TEXT NOT NULL UNIQUE,
                 account_id TEXT,
                 new_account_name TEXT,
                 role_preset TEXT NOT NULL,
                 permissions_json TEXT NOT NULL,
                 created_at_ms INTEGER NOT NULL,
                 expires_at_ms INTEGER NOT NULL,
                 redeemed_by TEXT
             );

             CREATE TABLE IF NOT EXISTS projects (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 path TEXT NOT NULL UNIQUE,
                 created_at_ms INTEGER NOT NULL,
                 last_opened_at_ms INTEGER NOT NULL
             );",
        )
        .map_err(|e| format!("Could not initialize daemon.db schema: {e}"))?;

        let owner_perms = serde_json::to_string(ALL_PERMISSIONS).unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO accounts (id, name, role_preset, permissions_json, created_at_ms, removed)
             VALUES ('owner', 'Owner', 'owner', ?1, ?2, 0)",
            params![owner_perms, now_ms() as i64],
        )
        .map_err(|e| e.to_string())?;

        Ok(Self {
            path,
            conn: Mutex::new(conn),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn status(&self, password_configured: bool) -> Result<AccessStatus, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let (access_enabled, require_relay_invites): (i64, i64) = conn
            .query_row(
                "SELECT access_enabled, require_relay_invites FROM access_settings WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        Ok(AccessStatus {
            access_enabled: access_enabled != 0,
            require_relay_invites: require_relay_invites != 0,
            password_configured,
        })
    }

    pub fn set_access_enabled(&self, enabled: bool) -> Result<(), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        if enabled {
            conn.execute(
                "UPDATE access_settings SET access_enabled = 1, require_relay_invites = 1 WHERE id = 1",
                [],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE access_settings SET access_enabled = 0 WHERE id = 1",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn require_relay_invites(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "UPDATE access_settings SET require_relay_invites = 1 WHERE id = 1",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn create_invite(
        &self,
        new_account_name: Option<&str>,
        add_device_account_id: Option<&str>,
        role: &str,
        ttl_ms: u64,
    ) -> Result<CreatedInvite, String> {
        if ttl_ms == 0 || ttl_ms > MAX_INVITE_TTL_MS {
            return Err("Invite TTL must be between 1 second and 30 days.".into());
        }
        if new_account_name.is_some() && add_device_account_id.is_some() {
            return Err("Specify either --account or --add-device, not both.".into());
        }
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let (target_acc, acct_name, role_norm, perms) = if let Some(acc_id) = add_device_account_id {
            let row: Option<(String, String)> = tx
                .query_row(
                    "SELECT role_preset, permissions_json FROM accounts WHERE id = ?1 AND removed = 0",
                    params![acc_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (existing_role, existing_perms_json) =
                row.ok_or_else(|| format!("Account \"{acc_id}\" does not exist or was removed."))?;
            let parsed: Vec<String> = serde_json::from_str(&existing_perms_json).unwrap_or_default();
            (Some(acc_id.to_owned()), None, existing_role, parsed)
        } else if let Some(name) = new_account_name.map(str::trim).filter(|s| !s.is_empty()) {
            let perms = expand_role_preset(role)?;
            (None, Some(name.chars().take(60).collect()), role.trim().to_ascii_lowercase(), perms)
        } else {
            // Default quick-pair (`daemon pair` or Desktop "Connect another device") adds a device to `owner`.
            let perms = expand_role_preset("owner")?;
            (Some("owner".to_owned()), None, "owner".to_owned(), perms)
        };

        let invite_id = short_id("inv")?;
        let token = random_token("ce_inv_")?;
        let token_hash = sha256_hex(token.as_bytes());
        let now = now_ms();
        let expires = now.saturating_add(ttl_ms);
        let perms_json = serde_json::to_string(&perms).map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT INTO invites (id, token_sha256, account_id, new_account_name, role_preset, permissions_json, created_at_ms, expires_at_ms, redeemed_by)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL)",
            params![
                invite_id,
                token_hash,
                target_acc,
                acct_name,
                role_norm,
                perms_json,
                now as i64,
                expires as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

        Ok(CreatedInvite {
            id: invite_id,
            token,
            role: role_norm,
            expires_at_ms: expires,
            target_account_id: target_acc,
            new_account_name: acct_name,
        })
    }

    pub fn redeem_invite(
        &self,
        invite_token: &str,
        device_name: &str,
        device_type: &str,
        device_ed25519_pk: &str,
        signature_b64: &str,
        channel_id: &str,
        host_id: &str,
        client_eph_pk: &str,
        host_eph_pk: &str,
    ) -> Result<AuthenticatedPrincipal, String> {
        let transcript = device_auth_transcript(channel_id, host_id, client_eph_pk, host_eph_pk);
        verify_ed25519_b64(device_ed25519_pk, transcript.as_bytes(), signature_b64)?;

        let token_hash = sha256_hex(invite_token.trim().as_bytes());
        let now = now_ms();
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let row: Option<(String, Option<String>, Option<String>, String, String, i64, Option<String>)> = tx
            .query_row(
                "SELECT id, account_id, new_account_name, role_preset, permissions_json, expires_at_ms, redeemed_by
                 FROM invites WHERE token_sha256 = ?1",
                params![token_hash],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let (inv_id, target_acc, new_acc_name, role_preset, perms_json, expires_ms, redeemed_by) =
            row.ok_or_else(|| "Invalid or unknown invite token.".to_owned())?;
        if redeemed_by.is_some() {
            return Err("This single-use invite has already been redeemed.".into());
        }
        if (expires_ms as u64) <= now {
            return Err("This invite has expired. Create a new invite on the host.".into());
        }

        let (account_id, account_name, final_perms_json) = if let Some(acc_id) = target_acc {
            let acc_row: Option<(String, String)> = tx
                .query_row(
                    "SELECT name, permissions_json FROM accounts WHERE id = ?1 AND removed = 0",
                    params![acc_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (name, pjson) = acc_row.ok_or("Target account for invite was removed.")?;
            (acc_id, name, pjson)
        } else {
            let acc_id = short_id("acc")?;
            let acc_name = new_acc_name.unwrap_or_else(|| "Collaborator".into());
            tx.execute(
                "INSERT INTO accounts (id, name, role_preset, permissions_json, created_at_ms, removed)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                params![acc_id, acc_name, role_preset, perms_json, now as i64],
            )
            .map_err(|e| e.to_string())?;
            (acc_id, acc_name, perms_json)
        };

        let clean_dev_name: String = device_name
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect();
        let clean_dev_name = if clean_dev_name.is_empty() {
            "Connected device".to_owned()
        } else {
            clean_dev_name
        };
        let clean_type = match device_type {
            "desktop" | "cli" | "mobile" => device_type,
            _ => "desktop",
        };

        // Replace any previous saved sign-in using the same device public key.
        tx.execute("DELETE FROM credentials WHERE ed25519_pk = ?1", params![device_ed25519_pk])
            .map_err(|e| e.to_string())?;
        let cred_id = short_id("cred")?;
        tx.execute(
            "INSERT INTO credentials (id, account_id, device_name, device_type, ed25519_pk, push_subscription_json, created_at_ms, last_seen_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)",
            params![cred_id, account_id, clean_dev_name, clean_type, device_ed25519_pk, now as i64],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "UPDATE invites SET redeemed_by = ?1 WHERE id = ?2",
            params![cred_id, inv_id],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;

        let perms_vec: Vec<String> = serde_json::from_str(&final_perms_json).unwrap_or_default();
        Ok(AuthenticatedPrincipal {
            account_id,
            account_name,
            credential_id: Some(cred_id),
            device_name: clean_dev_name,
            permissions: perms_vec.into_iter().collect(),
            via_password: false,
        })
    }

    pub fn authenticate_credential(
        &self,
        device_ed25519_pk: &str,
        device_name: Option<&str>,
        signature_b64: &str,
        channel_id: &str,
        host_id: &str,
        client_eph_pk: &str,
        host_eph_pk: &str,
    ) -> Result<AuthenticatedPrincipal, String> {
        let transcript = device_auth_transcript(channel_id, host_id, client_eph_pk, host_eph_pk);
        verify_ed25519_b64(device_ed25519_pk, transcript.as_bytes(), signature_b64)?;

        let now = now_ms();
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let row: Option<(String, String, String, String, String)> = conn
            .query_row(
                "SELECT c.id, c.account_id, c.device_name, a.name, a.permissions_json
                 FROM credentials c
                 JOIN accounts a ON a.id = c.account_id
                 WHERE c.ed25519_pk = ?1 AND a.removed = 0",
                params![device_ed25519_pk],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let (cred_id, account_id, saved_dev_name, account_name, perms_json) =
            row.ok_or_else(|| "Device is not signed in or access was revoked.".to_owned())?;

        let updated_name = device_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().filter(|c| !c.is_control()).take(60).collect::<String>())
            .unwrap_or(saved_dev_name);

        let _ = conn.execute(
            "UPDATE credentials SET last_seen_at_ms = ?1, device_name = ?2 WHERE id = ?3",
            params![now as i64, updated_name, cred_id],
        );

        let perms_vec: Vec<String> = serde_json::from_str(&perms_json).unwrap_or_default();
        Ok(AuthenticatedPrincipal {
            account_id,
            account_name,
            credential_id: Some(cred_id),
            device_name: updated_name,
            permissions: perms_vec.into_iter().collect(),
            via_password: false,
        })
    }

    pub fn bind_password_device(
        &self,
        device_name: &str,
        device_type: &str,
        device_ed25519_pk: &str,
        signature_b64: &str,
        channel_id: &str,
        host_id: &str,
        client_eph_pk: &str,
        host_eph_pk: &str,
    ) -> Result<AuthenticatedPrincipal, String> {
        let transcript = device_auth_transcript(channel_id, host_id, client_eph_pk, host_eph_pk);
        verify_ed25519_b64(device_ed25519_pk, transcript.as_bytes(), signature_b64)?;
        let now = now_ms();
        let clean_name: String = device_name
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect();
        let clean_name = if clean_name.is_empty() {
            "Owner device".to_owned()
        } else {
            clean_name
        };
        let clean_type = match device_type {
            "desktop" | "cli" | "mobile" => device_type,
            _ => "desktop",
        };
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM credentials WHERE ed25519_pk = ?1 AND account_id = 'owner'",
                params![device_ed25519_pk],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let cred_id = if let Some(id) = existing {
            let _ = conn.execute(
                "UPDATE credentials SET last_seen_at_ms = ?1, device_name = ?2 WHERE id = ?3",
                params![now as i64, clean_name, id],
            );
            id
        } else {
            let _ = conn.execute("DELETE FROM credentials WHERE ed25519_pk = ?1", params![device_ed25519_pk]);
            let id = short_id("cred")?;
            conn.execute(
                "INSERT INTO credentials (id, account_id, device_name, device_type, ed25519_pk, push_subscription_json, created_at_ms, last_seen_at_ms)
                 VALUES (?1, 'owner', ?2, ?3, ?4, NULL, ?5, ?5)",
                params![id, clean_name, clean_type, device_ed25519_pk, now as i64],
            )
            .map_err(|e| e.to_string())?;
            id
        };
        Ok(AuthenticatedPrincipal {
            account_id: "owner".into(),
            account_name: "Owner".into(),
            credential_id: Some(cred_id),
            device_name: clean_name,
            permissions: ALL_PERMISSIONS.iter().map(|s| (*s).to_owned()).collect(),
            via_password: true,
        })
    }

    pub fn save_push_subscription(&self, credential_id: &str, subscription_json: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "UPDATE credentials SET push_subscription_json = ?1 WHERE id = ?2",
            params![subscription_json, credential_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn push_subscriptions(&self) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.push_subscription_json
                 FROM credentials c
                 JOIN accounts a ON a.id = c.account_id
                 WHERE a.removed = 0 AND c.push_subscription_json IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn list(&self, password_configured: bool) -> Result<AccessListing, String> {
        let status = self.status(password_configured)?;
        let now = now_ms() as i64;
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());

        let mut acc_stmt = conn
            .prepare(
                "SELECT id, name, role_preset, permissions_json, created_at_ms
                 FROM accounts WHERE removed = 0 ORDER BY created_at_ms ASC",
            )
            .map_err(|e| e.to_string())?;
        let accounts = acc_stmt
            .query_map([], |r| {
                let pjson: String = r.get(3)?;
                let permissions: Vec<String> = serde_json::from_str(&pjson).unwrap_or_default();
                Ok(AccountSummary {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    role: r.get(2)?,
                    permissions,
                    created_at_ms: r.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        let mut cred_stmt = conn
            .prepare(
                "SELECT c.id, c.account_id, a.name, c.device_name, c.device_type,
                        c.push_subscription_json IS NOT NULL, c.created_at_ms, c.last_seen_at_ms
                 FROM credentials c
                 JOIN accounts a ON a.id = c.account_id
                 WHERE a.removed = 0
                 ORDER BY c.last_seen_at_ms DESC",
            )
            .map_err(|e| e.to_string())?;
        let credentials = cred_stmt
            .query_map([], |r| {
                Ok(CredentialSummary {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    account_name: r.get(2)?,
                    device_name: r.get(3)?,
                    device_type: r.get(4)?,
                    has_push: r.get(5)?,
                    created_at_ms: r.get::<_, i64>(6)? as u64,
                    last_seen_at_ms: r.get::<_, i64>(7)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        let mut inv_stmt = conn
            .prepare(
                "SELECT id, account_id, new_account_name, role_preset, created_at_ms, expires_at_ms
                 FROM invites
                 WHERE redeemed_by IS NULL AND expires_at_ms > ?1
                 ORDER BY created_at_ms DESC",
            )
            .map_err(|e| e.to_string())?;
        let invites = inv_stmt
            .query_map(params![now], |r| {
                Ok(InviteSummary {
                    id: r.get(0)?,
                    target_account_id: r.get(1)?,
                    new_account_name: r.get(2)?,
                    role: r.get(3)?,
                    created_at_ms: r.get::<_, i64>(4)? as u64,
                    expires_at_ms: r.get::<_, i64>(5)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        Ok(AccessListing {
            status,
            accounts,
            credentials,
            invites,
        })
    }

    pub fn revoke(&self, target_id: &str) -> Result<RevokeOutcome, String> {
        let id = target_id.trim();
        if id == "owner" {
            return Err("The built-in owner account cannot be removed.".into());
        }
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        if id == "all" {
            let mut stmt = tx.prepare("SELECT id FROM credentials").map_err(|e| e.to_string())?;
            let creds: Vec<String> = stmt
                .query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            drop(stmt);
            tx.execute("DELETE FROM credentials", []).map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM invites WHERE redeemed_by IS NULL", [])
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(RevokeOutcome {
                kind: "all",
                revoked_credential_ids: creds,
                revoked_account_id: None,
            });
        }

        if id.starts_with("cred_") {
            let n = tx
                .execute("DELETE FROM credentials WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("Unknown device credential: {id}"));
            }
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(RevokeOutcome {
                kind: "credential",
                revoked_credential_ids: vec![id.to_owned()],
                revoked_account_id: None,
            });
        }

        if id.starts_with("inv_") {
            let n = tx
                .execute(
                    "DELETE FROM invites WHERE id = ?1 AND redeemed_by IS NULL",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("Unknown or already redeemed invite: {id}"));
            }
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(RevokeOutcome {
                kind: "invite",
                revoked_credential_ids: Vec::new(),
                revoked_account_id: None,
            });
        }

        if id.starts_with("acc_") {
            let updated = tx
                .execute(
                    "UPDATE accounts SET removed = 1 WHERE id = ?1 AND removed = 0",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            if updated == 0 {
                return Err(format!("Unknown account: {id}"));
            }
            let mut stmt = tx
                .prepare("SELECT id FROM credentials WHERE account_id = ?1")
                .map_err(|e| e.to_string())?;
            let creds: Vec<String> = stmt
                .query_map(params![id], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            drop(stmt);
            tx.execute("DELETE FROM credentials WHERE account_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM invites WHERE account_id = ?1 AND redeemed_by IS NULL",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(RevokeOutcome {
                kind: "account",
                revoked_credential_ids: creds,
                revoked_account_id: Some(id.to_owned()),
            });
        }

        Err(format!(
            "Unrecognized ID \"{id}\". Pass a cred_..., inv_..., acc_..., or all."
        ))
    }

    // --- Daemon Registered Projects ---

    pub fn list_projects(&self) -> Result<Vec<RegisteredProject>, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare(
                "SELECT id, name, path, created_at_ms, last_opened_at_ms
                 FROM projects ORDER BY last_opened_at_ms DESC, name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RegisteredProject {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    path: r.get(2)?,
                    created_at_ms: r.get::<_, i64>(3)? as u64,
                    last_opened_at_ms: r.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        Ok(rows)
    }

    pub fn register_project(&self, dir_path: &Path, custom_name: Option<&str>) -> Result<RegisteredProject, String> {
        if !dir_path.is_dir() {
            return Err(format!("Directory does not exist: {}", dir_path.display()));
        }
        let canonical = crate::files::display_path(
            &dir_path
                .canonicalize()
                .map_err(|e| format!("Could not resolve {}: {e}", dir_path.display()))?,
        );
        let path_str = canonical.to_string_lossy().into_owned();
        let default_name = canonical
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| path_str.clone());
        let name = custom_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or(default_name);
        let now = now_ms();

        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing_id) = conn
            .query_row(
                "SELECT id FROM projects WHERE path = ?1",
                params![path_str],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            conn.execute(
                "UPDATE projects SET last_opened_at_ms = ?1 WHERE id = ?2",
                params![now as i64, existing_id],
            )
            .map_err(|e| e.to_string())?;
            return conn
                .query_row(
                    "SELECT id, name, path, created_at_ms, last_opened_at_ms FROM projects WHERE id = ?1",
                    params![existing_id],
                    |r| {
                        Ok(RegisteredProject {
                            id: r.get(0)?,
                            name: r.get(1)?,
                            path: r.get(2)?,
                            created_at_ms: r.get::<_, i64>(3)? as u64,
                            last_opened_at_ms: r.get::<_, i64>(4)? as u64,
                        })
                    },
                )
                .map_err(|e| e.to_string());
        }

        let id = short_id("prj")?;
        conn.execute(
            "INSERT INTO projects (id, name, path, created_at_ms, last_opened_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![id, name, path_str, now as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(RegisteredProject {
            id,
            name,
            path: path_str,
            created_at_ms: now,
            last_opened_at_ms: now,
        })
    }

    pub fn rename_project(&self, id: &str, new_name: Option<&str>) -> Result<RegisteredProject, String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let path_str: String = conn
            .query_row("SELECT path FROM projects WHERE id = ?1", params![id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown project: {id}"))?;
        let name = match new_name.map(str::trim).filter(|s| !s.is_empty()) {
            Some(custom) => custom.to_owned(),
            None => Path::new(&path_str)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| path_str.clone()),
        };
        conn.execute("UPDATE projects SET name = ?1 WHERE id = ?2", params![name, id])
            .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, name, path, created_at_ms, last_opened_at_ms FROM projects WHERE id = ?1",
            params![id],
            |r| {
                Ok(RegisteredProject {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    path: r.get(2)?,
                    created_at_ms: r.get::<_, i64>(3)? as u64,
                    last_opened_at_ms: r.get::<_, i64>(4)? as u64,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn remove_project(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let n = conn
            .execute("DELETE FROM projects WHERE id = ?1 OR path = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("Unknown project: {id}"));
        }
        Ok(())
    }
}

/// Paseo-spec host password verifier: 3 failed attempts without delay, then exponential
/// backoff from 500 ms up to 5 seconds, with a cap of 2 concurrent verifications and 16 queued attempts.
pub struct PasswordRateLimiter {
    state: Mutex<LimiterState>,
    active: tokio::sync::Semaphore,
    queued: std::sync::atomic::AtomicUsize,
}

#[derive(Default)]
struct LimiterState {
    failures: u32,
    next_allowed_at: Option<Instant>,
}

impl Default for PasswordRateLimiter {
    fn default() -> Self {
        Self {
            state: Mutex::new(LimiterState::default()),
            active: tokio::sync::Semaphore::new(2),
            queued: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl PasswordRateLimiter {
    pub async fn verify(&self, candidate: &str, expected_bcrypt_hash: &str) -> Result<bool, String> {
        let waiting = self.queued.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        struct Guard<'a>(&'a std::sync::atomic::AtomicUsize);
        impl Drop for Guard<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _guard = Guard(&self.queued);
        if waiting >= 16 {
            return Err("Too many concurrent password verification attempts. Try again shortly.".into());
        }

        let delay = {
            let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .next_allowed_at
                .and_then(|deadline| deadline.checked_duration_since(Instant::now()))
        };
        if let Some(wait) = delay {
            tokio::time::sleep(wait).await;
        }

        let _permit = self
            .active
            .acquire()
            .await
            .map_err(|_| "Password verifier unavailable.".to_owned())?;
        let candidate_owned = candidate.to_owned();
        let hash_owned = expected_bcrypt_hash.to_owned();
        let ok = tokio::task::spawn_blocking(move || config::verify_password(&candidate_owned, &hash_owned))
            .await
            .map_err(|e| e.to_string())?;

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if ok {
            guard.failures = 0;
            guard.next_allowed_at = None;
        } else {
            guard.failures = guard.failures.saturating_add(1);
            if guard.failures >= 3 {
                let exp = (guard.failures - 3).min(4);
                let backoff_ms = (500u64.saturating_mul(1u64 << exp)).min(5000);
                guard.next_allowed_at = Some(Instant::now() + Duration::from_millis(backoff_ms));
            }
        }
        Ok(ok)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::crypto::DeviceKeypair;

    #[test]
    fn invite_redemption_saved_signin_and_cascade_revocation() {
        let dir = tempfile::tempdir().unwrap();
        let db = AccessDb::open(dir.path()).unwrap();

        let invite = db
            .create_invite(Some("Alex"), None, "collaborator", 60_000)
            .unwrap();
        assert!(invite.token.starts_with("ce_inv_"));

        let dev = DeviceKeypair::generate().unwrap();
        let sig = dev
            .sign_device_auth("ch-1", "host-abc", "ceph", "heph")
            .unwrap();

        let principal = db
            .redeem_invite(
                &invite.token,
                "Alex Laptop",
                "desktop",
                &dev.ed25519_public_key,
                &sig,
                "ch-1",
                "host-abc",
                "ceph",
                "heph",
            )
            .unwrap();
        assert_eq!(principal.account_name, "Alex");
        assert!(principal.has(PERM_WORKSPACE_WRITE));
        assert!(!principal.has(PERM_ACCESS_MANAGE));

        // Single-use invite cannot be redeemed twice.
        assert!(
            db.redeem_invite(
                &invite.token,
                "Replay",
                "desktop",
                &dev.ed25519_public_key,
                &sig,
                "ch-1",
                "host-abc",
                "ceph",
                "heph"
            )
            .is_err()
        );

        // Subsequent sign-in uses saved Ed25519 credential.
        let sig2 = dev
            .sign_device_auth("ch-2", "host-abc", "ceph2", "heph2")
            .unwrap();
        let reconnected = db
            .authenticate_credential(
                &dev.ed25519_public_key,
                Some("Alex Laptop"),
                &sig2,
                "ch-2",
                "host-abc",
                "ceph2",
                "heph2",
            )
            .unwrap();
        assert_eq!(reconnected.credential_id, principal.credential_id);

        // Cascade account revocation removes credentials and blocks future reconnects.
        let outcome = db.revoke(&principal.account_id).unwrap();
        assert_eq!(outcome.revoked_credential_ids.len(), 1);
        assert!(
            db.authenticate_credential(
                &dev.ed25519_public_key,
                None,
                &sig2,
                "ch-2",
                "host-abc",
                "ceph2",
                "heph2"
            )
            .is_err()
        );
    }
}
