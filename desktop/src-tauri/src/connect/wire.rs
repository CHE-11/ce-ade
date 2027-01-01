//! One computer's identity and the encrypted channel it opens through the relay.
//! `companion/src/lib/relay.ts` is the phone's side of the same protocol.
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use p256::ecdh::diffie_hellman;
mod hybrid;
mod storage;
use p256::{PublicKey, SecretKey};
use ring::aead::{AES_128_GCM, AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

const BROKEN: &str = "Could not verify the Connect identity. Check the original OS account and connect/identity.json.";
/// DER header of an uncompressed P-256 public key.
const SPKI: &[u8] = &[
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
    0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn digest(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).expect("the system has no random numbers");
    bytes
}

pub fn secret() -> String {
    URL_SAFE_NO_PAD.encode(random::<32>())
}

fn new_key() -> SecretKey {
    // Only zero and values above the curve order fail, which is practically never.
    loop {
        if let Ok(key) = SecretKey::from_slice(&random::<32>()) {
            return key;
        }
    }
}

fn point(key: &PublicKey) -> Vec<u8> {
    key.to_sec1_bytes().to_vec()
}

fn shared(secret: &SecretKey, public: &PublicKey) -> [u8; 32] {
    let secret = diffie_hellman(secret.to_nonzero_scalar(), public.as_affine());
    let mut bytes = [0; 32];
    bytes.copy_from_slice(secret.raw_secret_bytes());
    bytes
}

fn pq_public(key: &ml_dsa::SigningKey<ml_dsa::MlDsa65>) -> String {
    use ml_dsa::Keypair;
    STANDARD.encode(key.verifying_key().encode())
}

fn computer_id(public: &str, pq: &str) -> String {
    digest(&format!("ce-ade-v5:id:{public}:{pq}"))
}

pub struct Identity {
    /// What the relay registers: a fingerprint of both public signing keys.
    pub id: String,
    public_key: String,
    /// The public encryption key. Paired devices know this computer by it.
    pub key: String,
    pub push_key: String,
    pq: storage::PqSigningKey,
    pq_public: String,
    sign: storage::Key,
    secret: storage::Key,
}

impl Identity {
    pub fn load(directory: &Path) -> Result<Self, String> {
        let (sign, secret, pq) = storage::load(directory)?;
        let public = point(&sign.public_key());
        let public_key = STANDARD.encode([SPKI, &public].concat());
        let pq_public = pq_public(&pq);
        Ok(Self {
            id: computer_id(&public_key, &pq_public),
            public_key, pq_public, pq,
            key: STANDARD.encode(point(&secret.public_key())),
            push_key: URL_SAFE_NO_PAD.encode(public),
            sign,
            secret,
        })
    }

    fn pq_sign(&self, message: &str) -> String {
        use ml_dsa::Signer;
        let signature: ml_dsa::Signature<ml_dsa::MlDsa65> = self.pq.sign(message.as_bytes());
        STANDARD.encode(signature.encode())
    }

    pub fn register(&self, sid: &str) -> Result<Value, String> {
        let challenge = format!("ce-ade-v5:register:{sid}:{}:{}", self.id, self.key);
        let signature = STANDARD.encode(self.sign.sign(challenge.as_bytes())?);
        Ok(json!({"type": "register", "key": self.key, "publicKey": self.public_key, "signature": signature,
            "pq": self.pq_public, "pqSignature": self.pq_sign(&challenge)}))
    }

    /// Encrypts one alert for a browser's push service (RFC 8291) and signs it (RFC 8292).
    pub fn push(&self, endpoint: &str, auth: &str, p256dh: &str, origin: &str, payload: &Value) -> Result<Value, String> {
        const BAD: &str = "Invalid notification subscription.";
        let decode = |text: &str| URL_SAFE_NO_PAD.decode(text).map_err(|_| BAD);
        let audience = url::Url::parse(endpoint).map_err(|_| BAD)?.origin().ascii_serialization();
        let expires = std::time::UNIX_EPOCH.elapsed().map_or(0, |time| time.as_secs()) + 3600;
        let claims = [json!({"typ": "JWT", "alg": "ES256"}), json!({"aud": audience, "exp": expires, "sub": format!("{origin}/")})]
            .map(|part| URL_SAFE_NO_PAD.encode(part.to_string())).join(".");
        let signature = URL_SAFE_NO_PAD.encode(self.sign.sign(claims.as_bytes())?);

        let receiver = decode(p256dh)?;
        let public = PublicKey::from_sec1_bytes(&receiver).map_err(|_| BAD)?;
        let sender = new_key();
        let own = point(&sender.public_key());
        let info = [b"WebPush: info\0".as_slice(), &receiver, &own].concat();
        let derive = |salt: &[u8], secret: &[u8], info: &[u8], length: usize| {
            struct Length(usize);
            impl ring::hkdf::KeyType for Length {
                fn len(&self) -> usize { self.0 }
            }
            let mut out = vec![0; length];
            ring::hkdf::Salt::new(ring::hkdf::HKDF_SHA256, salt).extract(secret)
                .expand(&[info], Length(length)).and_then(|okm| okm.fill(&mut out)).map(|()| out).map_err(|_| BAD)
        };
        let input = derive(&decode(auth)?, &shared(&sender, &public), &info, 32)?;
        let salt = random::<16>();
        let key = derive(&salt, &input, b"Content-Encoding: aes128gcm\0", 16)?;
        let nonce = derive(&salt, &input, b"Content-Encoding: nonce\0", 12)?;
        let key = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &key).map_err(|_| BAD)?);
        let mut text = [payload.to_string().as_bytes(), b"\x02"].concat();
        key.seal_in_place_append_tag(Nonce::try_assume_unique_for_key(&nonce).map_err(|_| BAD)?, Aad::empty(), &mut text)
            .map_err(|_| BAD)?;
        let body = [&salt[..], &[0, 0, 16, 0, own.len() as u8], &own, &text].concat();
        Ok(json!({"type": "push", "endpoint": endpoint, "body": URL_SAFE_NO_PAD.encode(body),
            "authorization": format!("vapid t={claims}.{signature}, k={}", self.push_key)}))
    }
}

/// The invitation in a QR code. It pins this computer's keys, so the relay cannot answer for it.
pub fn link(origin: &str, identity: &Identity, token: &str) -> String {
    if origin.is_empty() { return String::new(); }
    let id: Vec<u8> = (0..32).filter_map(|at| u8::from_str_radix(&identity.id[at * 2..at * 2 + 2], 16).ok()).collect();
    let key = STANDARD.decode(&identity.key).unwrap_or_default();
    let token = URL_SAFE_NO_PAD.decode(token).unwrap_or_default();
    format!("{origin}/#v5={}", URL_SAFE_NO_PAD.encode([id, key, token].concat()))
}

pub struct Pinned {
    pub origin: String,
    pub owner: String,
    pub key: String,
    pub token: String,
}

pub fn read_link(link: &str) -> Option<Pinned> {
    let (origin, code) = link.trim().split_once("/#v5=")?;
    let bytes = URL_SAFE_NO_PAD.decode(code).ok().filter(|bytes| bytes.len() == 129)?;
    PublicKey::from_sec1_bytes(&bytes[32..97]).ok()?;
    Some(Pinned {
        origin: origin.to_owned(), owner: hex(&bytes[..32]), key: STANDARD.encode(&bytes[32..97]),
        token: URL_SAFE_NO_PAD.encode(&bytes[97..]),
    })
}

/// One end of an encrypted conversation. The relay sees only the frame's type and addresses.
pub struct Channel {
    pub local: String,
    pub remote: String,
    pub key: String,
    own: String,
    outgoing: LessSafeKey,
    incoming: LessSafeKey,
    offer: Option<hybrid::Offer>,
    transcript: Option<String>,
    pub controller_pin: Option<String>,
    pub nonce: String,
    received: u64,
    sent: u64,
}

fn context(kind: &str, from: &str, to: &str) -> String {
    // The phone authenticates JavaScript's own spelling of this object.
    format!(r#"{{"type":"{kind}","from":"{from}","to":"{to}"}}"#)
}

// Both the phone and the desktop bind the traffic keys to the protocol,
// the phase and the ordered pair of device identities.
fn traffic_key(shared: &[u8], phase: &str, from: &str, to: &str) -> Option<LessSafeKey> {
    let salt = ring::hkdf::Salt::new(ring::hkdf::HKDF_SHA256, phase.as_bytes());
    let info = format!("ce-ade-v5:{from}:{to}");
    let mut key = [0u8; 32];
    salt.extract(shared).expand(&[info.as_bytes()], &AES_256_GCM).ok()?.fill(&mut key).ok()?;
    Some(LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).ok()?))
}

pub fn valid_sid(id: &str) -> bool {
    id.len() == 36 && uuid::Uuid::parse_str(id).is_ok()
}

impl Channel {
    pub fn new(identity: &Identity, local: &str, remote: &str, key: &str) -> Option<Self> {
        // IDs are part of the authenticated text above, so they must not contain anything else.
        if !valid_sid(local) || !valid_sid(remote) || local == remote || key.len() != 88 || key == identity.key {
            return None;
        }
        let public = PublicKey::from_sec1_bytes(&STANDARD.decode(key).ok()?).ok()?;
        if STANDARD.encode(point(&public)) != key { return None; }
        let handshake = identity.secret.agree(&public).ok()?;
        Some(Self {
            local: local.to_owned(), remote: remote.to_owned(), key: key.to_owned(), own: identity.key.clone(),
            outgoing: traffic_key(&handshake, "handshake", &identity.key, key)?,
            incoming: traffic_key(&handshake, "handshake", key, &identity.key)?,
            offer: None, transcript: None, controller_pin: None,
            nonce: uuid::Uuid::new_v4().to_string(), received: 0, sent: 0,
        })
    }

    pub fn established(&self) -> bool {
        self.transcript.is_some()
    }

    pub fn started(&self) -> bool {
        self.received > 0
    }

    pub fn seal(&mut self, kind: &str, data: &Value) -> Result<Value, String> {
        if !self.established() && (self.sent != 0 || !matches!(kind, "proof" | "hello")) {
            return Err("Complete the hybrid handshake first.".into());
        }
        self.sent += 1;
        let mut text = json!({"nonce": self.nonce, "n": self.sent, "data": data}).to_string().into_bytes();
        let iv = random::<NONCE_LEN>();
        let context = context(kind, &self.local, &self.remote);
        self.outgoing.seal_in_place_append_tag(Nonce::assume_unique_for_key(iv), Aad::from(context), &mut text)
            .map_err(|_| "Could not encrypt the message.")?;
        let body = STANDARD.encode(iv) + &STANDARD.encode(text);
        if body.len() > 2_000_000 {
            return Err("This response is too large. Narrow the request.".into());
        }
        let id = || uuid::Uuid::new_v4().to_string();
        Ok(json!({"type": kind, "from": self.local, "to": self.remote, "thread": id(), "id": id(), "body": body}))
    }

    /// Returns the sender's nonce and message. A repeated or reordered message is `None`.
    pub fn open(&mut self, frame: &Value) -> Option<(String, Value)> {
        if frame["from"] != self.remote || frame["to"] != self.local { return None; }
        let (kind, body) = (frame["type"].as_str()?, frame["body"].as_str()?);
        if !self.established() && (self.started() || body.len() > 16_384 || !matches!(kind, "proof" | "hello")) { return None; }
        let iv = STANDARD.decode(body.get(..16)?).ok()?;
        let mut text = STANDARD.decode(body.get(16..)?).ok()?;
        let plain = self.incoming.open_in_place(Nonce::try_assume_unique_for_key(&iv).ok()?,
            Aad::from(context(kind, &self.remote, &self.local)), &mut text).ok()?;
        let mut message: Value = serde_json::from_slice(plain).ok()?;
        let number = message["n"].as_u64().filter(|number| *number > self.received)?;
        let nonce = message["nonce"].as_str()?.to_owned();
        // The handshake extends the nonce once. Every later message has to repeat it.
        let expected = if self.started() { nonce == self.nonce } else { nonce.starts_with(&self.nonce) || nonce.len() == 36 };
        if !expected {
            return None;
        }
        self.received = number;
        Some((nonce, message["data"].take()))
    }
}

/// What both screens show while someone compares them. The host commits to `reveal` before it
/// learns the other nonce, so a dishonest relay gets a single guess instead of a search.
pub fn match_code(channel: &Channel, reveal: &str, agent: bool) -> String {
    let (host, controller) = if agent { (&channel.own, &channel.key) } else { (&channel.key, &channel.own) };
    digest(&format!("ce-ade-v5:match:{host}:{controller}:{}:{reveal}", channel.transcript.as_deref().unwrap_or_default()))[..8].to_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy(key: &SecretKey) -> Value {
        let public = point(&key.public_key());
        json!({"kty": "EC", "crv": "P-256", "ext": true, "d": URL_SAFE_NO_PAD.encode(key.to_bytes()),
            "x": URL_SAFE_NO_PAD.encode(&public[1..33]), "y": URL_SAFE_NO_PAD.encode(&public[33..])})
    }

    #[test]
    fn protection_preserves_both_keys_and_registration_across_restarts() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("identity.json");
        let (sign, agreement) = (new_key(), new_key());
        let old = json!({"sign": legacy(&sign), "box": legacy(&agreement)});
        std::fs::write(&file, old.to_string()).unwrap();
        let previous_id = hex(&Sha256::digest([SPKI, &point(&sign.public_key())].concat()));
        let first = Identity::load(folder.path()).unwrap();
        let protected = std::fs::read_to_string(&file).unwrap();
        for name in ["sign", "box"] {
            assert!(!protected.contains(old[name]["d"].as_str().unwrap()));
            let saved: Value = serde_json::from_str(&protected).unwrap();
            assert!(saved[name].get("d").is_none());
            #[cfg(windows)]
            assert_eq!(saved[name]["provider"], "dpapi");
        }
        let second = Identity::load(folder.path()).unwrap();
        assert_ne!(first.id, previous_id);
        assert_eq!(first.id, second.id);
        assert_eq!(first.public_key, STANDARD.encode([SPKI, &point(&sign.public_key())].concat()));
        assert_eq!(second.key, STANDARD.encode(point(&agreement.public_key())));
        let peer = new_key();
        assert_eq!(second.secret.agree(&peer.public_key()).unwrap(), shared(&peer, &agreement.public_key()));
        let frame = second.register("challenge").unwrap();
        assert!(frame["pqSignature"].is_string() && frame["signature"].is_string());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), protected);
        let mut damaged: Value = serde_json::from_str(&protected).unwrap();
        damaged["sign"]["public"] = damaged["box"]["public"].clone();
        std::fs::write(&file, damaged.to_string()).unwrap();
        assert!(Identity::load(folder.path()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), damaged.to_string());
        #[cfg(windows)]
        {
            damaged = serde_json::from_str(&protected).unwrap();
            damaged["box"]["ciphertext"] = json!("AAAA");
            std::fs::write(&file, damaged.to_string()).unwrap();
            assert!(Identity::load(folder.path()).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), damaged.to_string());
        }
    }

    #[test]
    fn v4_protected_keys_get_one_new_id_and_a_missing_post_quantum_key_fails_closed() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("identity.json");
        let load = || Identity::load(folder.path());
        let original = load().unwrap();
        let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        saved["version"] = json!(1);
        saved.as_object_mut().unwrap().remove("pq");
        std::fs::write(&file, saved.to_string()).unwrap();
        let upgraded = load().unwrap();
        assert_eq!(original.public_key, upgraded.public_key);
        assert_eq!(original.key, upgraded.key);
        assert_ne!(original.id, upgraded.id);
        assert_eq!(load().unwrap().id, upgraded.id);
        saved["version"] = json!(2);
        std::fs::write(&file, saved.to_string()).unwrap();
        assert!(load().is_err());
        assert_eq!(std::fs::read_to_string(file).unwrap(), saved.to_string());
    }

    #[test]
    fn migration_rejects_a_damaged_key_without_replacing_the_original_file() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("identity.json");
        let mut damaged = json!({"sign": legacy(&new_key()), "box": legacy(&new_key())});
        damaged["box"]["x"] = json!("bad");
        std::fs::write(&file, damaged.to_string()).unwrap();
        assert!(Identity::load(folder.path()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), damaged.to_string());
    }

    #[test]
    fn channels_agree_and_reject_replays_and_other_types() {
        let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (host, phone) = (Identity::load(one.path()).unwrap(), Identity::load(two.path()).unwrap());
        assert_eq!(host.id, Identity::load(one.path()).unwrap().id);
        let (a, b) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let mut server = Channel::new(&host, &a, &b, &phone.key).unwrap();
        let mut client = Channel::new(&phone, &b, &a, &host.key).unwrap();
        let proof = server.offer(&host, &digest("secret")).unwrap();
        let proof = server.seal("proof", &proof).unwrap();
        let (nonce, offer) = client.open(&proof).unwrap();
        let mut invalid = offer.clone();
        invalid["pqSignature"] = json!(STANDARD.encode([0; 3309]));
        assert!(client.answer(&phone, &host.id, &nonce, &invalid).is_none());
        invalid = offer.clone();
        invalid["kem"] = json!("");
        assert!(client.answer(&phone, &host.id, &nonce, &invalid).is_none());
        assert!(client.seal("finish", &json!({})).is_err());
        let hello = client.answer(&phone, &host.id, &nonce, &offer).unwrap();
        let (nonce, data) = server.open(&hello).unwrap();
        assert!(data.get("token").is_none());
        server.accept(nonce, &data).unwrap();
        assert_eq!(server.controller_pin, Some(digest(&phone.pq_public)));
        let finish = client.seal("finish", &json!({"name": "Phone"})).unwrap();
        assert_eq!(server.open(&finish).unwrap().1["name"], "Phone");
        assert_eq!(match_code(&server, "secret", true), match_code(&client, "secret", false));
        assert_ne!(match_code(&server, "secret", true), match_code(&client, "secret", true));
        assert!(server.open(&hello).is_none());
        let mut other = client.seal("command", &json!(1)).unwrap();
        other["type"] = json!("hello");
        assert!(server.open(&other).is_none());
        let message = client.seal("command", &json!("Hi 👋")).unwrap();
        let mut fresh = Channel::new(&host, &a, &b, &phone.key).unwrap();
        fresh.nonce = server.nonce[..36].to_owned();
        assert!(fresh.open(&message).is_none());
        fresh.offer(&host, &digest("secret")).unwrap();
        assert!(fresh.accept(server.nonce.clone(), &data).is_none());
        assert!(fresh.open(&message).is_none());
        assert_eq!(server.open(&message).unwrap().1, "Hi 👋");
        assert!(server.open(&message).is_none());
        assert!(Channel::new(&host, "a\"", &b, &phone.key).is_none());
    }

    #[test]
    fn links_pin_the_host() {
        let folder = tempfile::tempdir().unwrap();
        let host = Identity::load(folder.path()).unwrap();
        let token = secret();
        let pinned = read_link(&link("https://relay.example", &host, &token)).unwrap();
        assert_eq!((pinned.origin.as_str(), &pinned.owner, &pinned.key, &pinned.token),
            ("https://relay.example", &host.id, &host.key, &token));
        assert!(read_link("https://relay.example/#v5=AAAA").is_none());
    }
}
