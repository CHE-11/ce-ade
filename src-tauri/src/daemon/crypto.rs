//! Paseo-style relay & device cryptography backed by `ring`:
//! - Persistent `daemon-keypair.json` (mode `0600`): Ed25519 identity (`hostId = sha256(ed25519_pk)`) + static X25519 public key.
//! - Persistent Ed25519 device credentials (`hosts.json` mode `0600` on clients) signing `ce-ade-device-auth/1:...`.
//! - E2E ephemeral X25519 ECDH signed by static Ed25519 (`ce-ade-e2e/1:...`) -> HKDF-SHA256 -> directional AES-256-GCM
//!   with independent monotonic 64-bit sequence numbers for `ctrl` (`0x01`) and `bulk` (`0x02`) lanes.
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::agreement::{EphemeralPrivateKey, UnparsedPublicKey as AgreementPublicKey, X25519, agree_ephemeral};
use ring::hkdf::{HKDF_SHA256, KeyType, Salt};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey as VerifyPublicKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

pub const KEYPAIR_FILE: &str = "daemon-keypair.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    Ctrl,
    Bulk,
}

impl Lane {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ctrl => "ctrl",
            Self::Bulk => "bulk",
        }
    }

    pub fn prefix_byte(self) -> u8 {
        match self {
            Self::Ctrl => 0x01,
            Self::Bulk => 0x02,
        }
    }
}

pub fn b64u_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64u_decode(text: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(text.trim())
        .map_err(|_| "Invalid base64url encoding.".to_owned())
}

pub fn b64u_decode_fixed<const N: usize>(text: &str) -> Result<[u8; N], String> {
    let vec = b64u_decode(text)?;
    vec.try_into()
        .map_err(|_| format!("Expected {N} bytes in base64url field."))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn random_token(prefix: &str) -> Result<String, String> {
    let rng = SystemRandom::new();
    let mut raw = [0u8; 32];
    rng.fill(&mut raw).map_err(|_| "RNG unavailable.".to_owned())?;
    Ok(format!("{prefix}{}", b64u_encode(&raw)))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDaemonKeypair {
    ed25519_seed: String,
    ed25519_public_key: String,
    x25519_public_key: String,
}

pub struct DaemonIdentity {
    pub host_id: String,
    pub ed25519_pk_b64: String,
    pub x25519_pk_b64: String,
    ed25519_seed: [u8; 32],
}

impl Clone for DaemonIdentity {
    fn clone(&self) -> Self {
        Self {
            host_id: self.host_id.clone(),
            ed25519_pk_b64: self.ed25519_pk_b64.clone(),
            x25519_pk_b64: self.x25519_pk_b64.clone(),
            ed25519_seed: self.ed25519_seed,
        }
    }
}

impl DaemonIdentity {
    pub fn load_or_create(home: &Path) -> Result<Self, String> {
        let path = home.join(KEYPAIR_FILE);
        if path.exists() {
            let bytes = fs::read(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
            let stored: StoredDaemonKeypair =
                serde_json::from_slice(&bytes).map_err(|e| format!("Invalid {}: {e}", path.display()))?;
            let seed = b64u_decode_fixed::<32>(&stored.ed25519_seed)?;
            let kp = Ed25519KeyPair::from_seed_unchecked(&seed)
                .map_err(|_| "Corrupted Ed25519 seed in daemon-keypair.json.".to_owned())?;
            let ed_pk = kp.public_key().as_ref();
            let ed_b64 = b64u_encode(ed_pk);
            if ed_b64 != stored.ed25519_public_key {
                return Err("Mismatched Ed25519 public key in daemon-keypair.json.".into());
            }
            let _ = b64u_decode_fixed::<32>(&stored.x25519_public_key)?;
            return Ok(Self {
                host_id: sha256_hex(ed_pk),
                ed25519_pk_b64: ed_b64,
                x25519_pk_b64: stored.x25519_public_key,
                ed25519_seed: seed,
            });
        }

        let rng = SystemRandom::new();
        let mut seed = [0u8; 32];
        rng.fill(&mut seed).map_err(|_| "Failed to generate daemon Ed25519 key.".to_owned())?;
        let kp = Ed25519KeyPair::from_seed_unchecked(&seed)
            .map_err(|_| "Failed to initialize daemon Ed25519 keypair.".to_owned())?;
        let ed_pk = kp.public_key().as_ref();
        let x_priv = EphemeralPrivateKey::generate(&X25519, &rng)
            .map_err(|_| "Failed to generate daemon X25519 key.".to_owned())?;
        let x_pub = x_priv
            .compute_public_key()
            .map_err(|_| "Failed to compute daemon X25519 public key.".to_owned())?;

        let ed_b64 = b64u_encode(ed_pk);
        let x_b64 = b64u_encode(x_pub.as_ref());
        let stored = StoredDaemonKeypair {
            ed25519_seed: b64u_encode(&seed),
            ed25519_public_key: ed_b64.clone(),
            x25519_public_key: x_b64.clone(),
        };
        let mut json = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
        json.push(b'\n');
        super::config::write_private_file(&path, &json)?;
        Ok(Self {
            host_id: sha256_hex(ed_pk),
            ed25519_pk_b64: ed_b64,
            x25519_pk_b64: x_b64,
            ed25519_seed: seed,
        })
    }

    pub fn sign(&self, message: &[u8]) -> Result<String, String> {
        let kp = Ed25519KeyPair::from_seed_unchecked(&self.ed25519_seed)
            .map_err(|_| "Invalid Ed25519 keypair.".to_owned())?;
        Ok(b64u_encode(kp.sign(message).as_ref()))
    }

    pub fn sign_relay_challenge(&self, sid: &str, nonce: &str) -> Result<String, String> {
        let transcript = format!("ce-ade-relay-host/1:{sid}:{nonce}:{}", self.x25519_pk_b64);
        self.sign(transcript.as_bytes())
    }

    pub fn sign_e2e_handshake(&self, channel_id: &str, client_eph_pk: &str, host_eph_pk: &str) -> Result<String, String> {
        let transcript = format!("ce-ade-e2e/1:{channel_id}:{client_eph_pk}:{host_eph_pk}");
        self.sign(transcript.as_bytes())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceKeypair {
    pub ed25519_seed: String,
    pub ed25519_public_key: String,
}

impl DeviceKeypair {
    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let mut seed = [0u8; 32];
        rng.fill(&mut seed).map_err(|_| "Failed to generate device Ed25519 key.".to_owned())?;
        let kp = Ed25519KeyPair::from_seed_unchecked(&seed)
            .map_err(|_| "Failed to initialize device Ed25519 keypair.".to_owned())?;
        Ok(Self {
            ed25519_seed: b64u_encode(&seed),
            ed25519_public_key: b64u_encode(kp.public_key().as_ref()),
        })
    }

    pub fn sign_device_auth(
        &self,
        channel_id: &str,
        host_id: &str,
        client_eph_pk: &str,
        host_eph_pk: &str,
    ) -> Result<String, String> {
        let seed = b64u_decode_fixed::<32>(&self.ed25519_seed)?;
        let kp = Ed25519KeyPair::from_seed_unchecked(&seed)
            .map_err(|_| "Invalid device Ed25519 seed.".to_owned())?;
        let transcript = device_auth_transcript(channel_id, host_id, client_eph_pk, host_eph_pk);
        Ok(b64u_encode(kp.sign(transcript.as_bytes()).as_ref()))
    }
}

pub fn device_auth_transcript(
    channel_id: &str,
    host_id: &str,
    client_eph_pk: &str,
    host_eph_pk: &str,
) -> String {
    format!("ce-ade-device-auth/1:{channel_id}:{host_id}:{client_eph_pk}:{host_eph_pk}")
}

pub fn verify_ed25519_b64(public_key_b64: &str, message: &[u8], signature_b64: &str) -> Result<(), String> {
    let pk = b64u_decode_fixed::<32>(public_key_b64)?;
    let sig = b64u_decode_fixed::<64>(signature_b64)?;
    VerifyPublicKey::new(&ED25519, &pk)
        .verify(message, &sig)
        .map_err(|_| "Ed25519 signature verification failed.".to_owned())
}

pub struct EphemeralX25519 {
    private: EphemeralPrivateKey,
    pub public_b64: String,
}

impl EphemeralX25519 {
    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let private = EphemeralPrivateKey::generate(&X25519, &rng)
            .map_err(|_| "Failed to generate ephemeral X25519 key.".to_owned())?;
        let public = private
            .compute_public_key()
            .map_err(|_| "Failed to compute ephemeral X25519 public key.".to_owned())?;
        Ok(Self {
            private,
            public_b64: b64u_encode(public.as_ref()),
        })
    }
}

struct KeyLen32;
impl KeyType for KeyLen32 {
    fn len(&self) -> usize {
        32
    }
}

fn make_nonce(lane: Lane, seq: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[0] = lane.prefix_byte();
    n[4..12].copy_from_slice(&seq.to_be_bytes());
    n
}

fn make_aad(channel_id: &str, lane: Lane) -> String {
    format!("{channel_id}:{}", lane.as_str())
}

pub struct SessionCipher {
    channel_id: String,
    send_key: LessSafeKey,
    recv_key: LessSafeKey,
    send_ctrl_seq: AtomicU64,
    send_bulk_seq: AtomicU64,
    recv_ctrl_seq: Mutex<u64>,
    recv_bulk_seq: Mutex<u64>,
    pub client_eph_pk: String,
    pub host_eph_pk: String,
    pub host_id: String,
}

impl SessionCipher {
    pub fn establish_host(
        identity: &DaemonIdentity,
        channel_id: &str,
        client_eph_pk_b64: &str,
    ) -> Result<(Self, String), String> {
        let host_eph = EphemeralX25519::generate()?;
        let sig = identity.sign_e2e_handshake(channel_id, client_eph_pk_b64, &host_eph.public_b64)?;
        let handshake_payload = b64u_encode(
            serde_json::to_vec(&serde_json::json!({
                "eph": host_eph.public_b64,
                "sig": sig,
            }))
            .map_err(|e| e.to_string())?
            .as_slice(),
        );
        let cipher = Self::derive(
            host_eph,
            client_eph_pk_b64,
            channel_id,
            &identity.host_id,
            client_eph_pk_b64,
            true,
        )?;
        Ok((cipher, handshake_payload))
    }

    pub fn establish_client(
        client_eph: EphemeralX25519,
        channel_id: &str,
        expected_host_id: &str,
        host_ed25519_pk_b64: &str,
        handshake_payload_b64: &str,
    ) -> Result<Self, String> {
        let ed_raw = b64u_decode_fixed::<32>(host_ed25519_pk_b64)?;
        if sha256_hex(&ed_raw) != expected_host_id {
            return Err("Host identity mismatch (possible relay MITM).".into());
        }
        let raw_json = b64u_decode(handshake_payload_b64)?;
        let msg: serde_json::Value =
            serde_json::from_slice(&raw_json).map_err(|_| "Invalid E2E handshake JSON.".to_owned())?;
        let host_eph_pk = msg["eph"].as_str().ok_or("Missing host ephemeral public key.")?;
        let sig = msg["sig"].as_str().ok_or("Missing host handshake signature.")?;
        let transcript = format!("ce-ade-e2e/1:{channel_id}:{}:{host_eph_pk}", client_eph.public_b64);
        verify_ed25519_b64(host_ed25519_pk_b64, transcript.as_bytes(), sig)?;
        let client_pub = client_eph.public_b64.clone();
        Self::derive(client_eph, host_eph_pk, channel_id, expected_host_id, &client_pub, false)
    }

    fn derive(
        my_eph: EphemeralX25519,
        peer_eph_pk_b64: &str,
        channel_id: &str,
        host_id: &str,
        client_eph_pk: &str,
        is_host: bool,
    ) -> Result<Self, String> {
        let peer_raw = b64u_decode_fixed::<32>(peer_eph_pk_b64)?;
        let host_eph_pk = if is_host {
            my_eph.public_b64.clone()
        } else {
            peer_eph_pk_b64.to_owned()
        };
        let peer_key = AgreementPublicKey::new(&X25519, peer_raw);
        let (c2h_raw, h2c_raw) = agree_ephemeral(my_eph.private, &peer_key, |shared| {
            let salt_input = format!(
                "ce-ade-e2e-salt/1:{channel_id}:{host_id}:{client_eph_pk}:{host_eph_pk}"
            );
            let salt_hash = Sha256::digest(salt_input.as_bytes());
            let salt = Salt::new(HKDF_SHA256, &salt_hash);
            let prk = salt.extract(shared);
            let mut c2h = [0u8; 32];
            let mut h2c = [0u8; 32];
            prk.expand(&[b"c2h-key"], KeyLen32)
                .and_then(|okm| okm.fill(&mut c2h))
                .map_err(|_| "HKDF expand c2h failed")?;
            prk.expand(&[b"h2c-key"], KeyLen32)
                .and_then(|okm| okm.fill(&mut h2c))
                .map_err(|_| "HKDF expand h2c failed")?;
            Ok::<_, &'static str>((c2h, h2c))
        })
        .map_err(|_| "X25519 key agreement failed.".to_owned())?
        .map_err(str::to_owned)?;

        let (send_bytes, recv_bytes) = if is_host {
            (h2c_raw, c2h_raw)
        } else {
            (c2h_raw, h2c_raw)
        };
        let send_key = LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &send_bytes).map_err(|_| "Invalid send AES key.".to_owned())?,
        );
        let recv_key = LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &recv_bytes).map_err(|_| "Invalid recv AES key.".to_owned())?,
        );
        Ok(Self {
            channel_id: channel_id.to_owned(),
            send_key,
            recv_key,
            send_ctrl_seq: AtomicU64::new(1),
            send_bulk_seq: AtomicU64::new(1),
            recv_ctrl_seq: Mutex::new(0),
            recv_bulk_seq: Mutex::new(0),
            client_eph_pk: client_eph_pk.to_owned(),
            host_eph_pk,
            host_id: host_id.to_owned(),
        })
    }

    pub fn seal_json(&self, lane: Lane, value: &serde_json::Value) -> Result<String, String> {
        let plain = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        self.seal_bytes(lane, &plain)
    }

    pub fn seal_bytes(&self, lane: Lane, plaintext: &[u8]) -> Result<String, String> {
        let seq = match lane {
            Lane::Ctrl => self.send_ctrl_seq.fetch_add(1, Ordering::Relaxed),
            Lane::Bulk => self.send_bulk_seq.fetch_add(1, Ordering::Relaxed),
        };
        let nonce_bytes = make_nonce(lane, seq);
        let aad = make_aad(&self.channel_id, lane);
        let mut out = Vec::with_capacity(12 + plaintext.len() + 16);
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(plaintext);
        self.send_key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce_bytes),
                Aad::from(aad.as_bytes()),
                &mut out[12..],
            )
            .map_err(|_| "AEAD seal failed.".to_owned())?;
        Ok(b64u_encode(&out))
    }

    pub fn open_json(&self, lane: Lane, payload_b64: &str) -> Result<serde_json::Value, String> {
        let plain = self.open_bytes(lane, payload_b64)?;
        serde_json::from_slice(&plain).map_err(|_| "Invalid encrypted JSON payload.".to_owned())
    }

    pub fn open_bytes(&self, lane: Lane, payload_b64: &str) -> Result<Vec<u8>, String> {
        let mut buf = b64u_decode(payload_b64)?;
        if buf.len() < 12 + 16 {
            return Err("Encrypted frame too short.".into());
        }
        let nonce_bytes: [u8; 12] = buf[..12].try_into().unwrap();
        if nonce_bytes[0] != lane.prefix_byte() || nonce_bytes[1..4] != [0, 0, 0] {
            return Err("Invalid AEAD lane nonce.".into());
        }
        let seq = u64::from_be_bytes(nonce_bytes[4..12].try_into().unwrap());
        let aad = make_aad(&self.channel_id, lane);
        let plain_len = {
            let plain = self
                .recv_key
                .open_in_place(
                    Nonce::assume_unique_for_key(nonce_bytes),
                    Aad::from(aad.as_bytes()),
                    &mut buf[12..],
                )
                .map_err(|_| "AEAD authentication failed.".to_owned())?;
            plain.len()
        };
        let guard_mutex = match lane {
            Lane::Ctrl => &self.recv_ctrl_seq,
            Lane::Bulk => &self.recv_bulk_seq,
        };
        let mut last = guard_mutex.lock().unwrap_or_else(|e| e.into_inner());
        if seq <= *last {
            return Err("Replayed or out-of-order AEAD frame rejected.".into());
        }
        *last = seq;
        drop(last);
        Ok(buf[12..12 + plain_len].to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn e2e_handshake_and_two_lane_aead_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let host_id = DaemonIdentity::load_or_create(dir.path()).unwrap();
        let reloaded = DaemonIdentity::load_or_create(dir.path()).unwrap();
        assert_eq!(host_id.host_id, reloaded.host_id);

        let client_eph = EphemeralX25519::generate().unwrap();
        let client_pub = client_eph.public_b64.clone();
        let channel = "chan-123";

        let (host_cipher, handshake) =
            SessionCipher::establish_host(&host_id, channel, &client_pub).unwrap();
        let client_cipher = SessionCipher::establish_client(
            client_eph,
            channel,
            &host_id.host_id,
            &host_id.ed25519_pk_b64,
            &handshake,
        )
        .unwrap();

        // Interleave bulk and ctrl frames out of order across lanes.
        let bulk1 = client_cipher.seal_json(Lane::Bulk, &json!({"chunk": 1})).unwrap();
        let ctrl1 = client_cipher.seal_json(Lane::Ctrl, &json!({"op": "save"})).unwrap();
        assert_eq!(host_cipher.open_json(Lane::Ctrl, &ctrl1).unwrap(), json!({"op": "save"}));
        assert_eq!(host_cipher.open_json(Lane::Bulk, &bulk1).unwrap(), json!({"chunk": 1}));
        // Replay rejected.
        assert!(host_cipher.open_json(Lane::Ctrl, &ctrl1).is_err());

        // Device auth signature check.
        let device = DeviceKeypair::generate().unwrap();
        let sig = device
            .sign_device_auth(
                channel,
                &client_cipher.host_id,
                &client_cipher.client_eph_pk,
                &client_cipher.host_eph_pk,
            )
            .unwrap();
        let transcript = device_auth_transcript(
            channel,
            &host_cipher.host_id,
            &host_cipher.client_eph_pk,
            &host_cipher.host_eph_pk,
        );
        verify_ed25519_b64(&device.ed25519_public_key, transcript.as_bytes(), &sig).unwrap();
    }
}
