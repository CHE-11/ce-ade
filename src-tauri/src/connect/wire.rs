//! One computer's identity and the encrypted channel it opens through the relay.
//! `companion/src/lib/relay.ts` is the phone's side of the same protocol.
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use p256::ecdh::diffie_hellman;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::{PublicKey, SecretKey};
use ring::aead::{AES_128_GCM, AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

const BROKEN: &str = "This computer's identity is damaged. Remove connect/identity.json and pair your devices again.";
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

pub struct Identity {
    /// What the relay registers: the SHA-256 of the public signing key.
    pub id: String,
    public_key: String,
    /// The public encryption key. Paired devices know this computer by it.
    pub key: String,
    pub push_key: String,
    sign: SigningKey,
    secret: SecretKey,
}

impl Identity {
    /// Reads `identity.json`, creating it once. The format is the one ce-ade's first hosts used,
    /// so a computer that is already registered with its relay stays registered.
    pub fn load(directory: &Path) -> Result<Self, String> {
        let file = directory.join("identity.json");
        if !file.is_file() {
            let jwk = |key: &SecretKey| {
                let public = point(&key.public_key());
                json!({"kty": "EC", "crv": "P-256", "ext": true, "d": URL_SAFE_NO_PAD.encode(key.to_bytes()),
                    "x": URL_SAFE_NO_PAD.encode(&public[1..33]), "y": URL_SAFE_NO_PAD.encode(&public[33..])})
            };
            let (sign, secret) = (new_key(), new_key());
            super::write_private(&file, &json!({"sign": jwk(&sign), "box": jwk(&secret)}))?;
        }
        let saved: Value = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or(BROKEN)?;
        let read = |name: &str| {
            let bytes = saved[name]["d"].as_str().and_then(|text| URL_SAFE_NO_PAD.decode(text).ok())?;
            SecretKey::from_slice(&bytes).ok()
        };
        let (sign, secret) = (read("sign").ok_or(BROKEN)?, read("box").ok_or(BROKEN)?);
        let public = point(&sign.public_key());
        let der = [SPKI, &public].concat();
        Ok(Self {
            id: hex(&Sha256::digest(&der)),
            public_key: STANDARD.encode(der),
            key: STANDARD.encode(point(&secret.public_key())),
            push_key: URL_SAFE_NO_PAD.encode(public),
            sign: SigningKey::from(sign),
            secret,
        })
    }

    fn signature(&self, text: &str) -> Vec<u8> {
        let signature: Signature = self.sign.sign(text.as_bytes());
        signature.to_bytes().to_vec()
    }

    pub fn register(&self, sid: &str, credential: Option<&str>) -> Value {
        let signature = STANDARD.encode(self.signature(&format!("ce-ade-v3:{sid}:{}", self.key)));
        json!({"type": "register", "key": self.key, "publicKey": self.public_key, "signature": signature, "enrollment": credential})
    }

    /// Encrypts one alert for a browser's push service (RFC 8291) and signs it (RFC 8292).
    pub fn push(&self, endpoint: &str, auth: &str, p256dh: &str, origin: &str, payload: &Value) -> Result<Value, String> {
        const BAD: &str = "Invalid notification subscription.";
        let decode = |text: &str| URL_SAFE_NO_PAD.decode(text).map_err(|_| BAD);
        let audience = url::Url::parse(endpoint).map_err(|_| BAD)?.origin().ascii_serialization();
        let expires = std::time::UNIX_EPOCH.elapsed().map_or(0, |time| time.as_secs()) + 3600;
        let claims = [json!({"typ": "JWT", "alg": "ES256"}), json!({"aud": audience, "exp": expires, "sub": format!("{origin}/")})]
            .map(|part| URL_SAFE_NO_PAD.encode(part.to_string())).join(".");
        let signature = URL_SAFE_NO_PAD.encode(self.signature(&claims));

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

/// The relay's operator key never leaves this computer. Only this proof for one ID does.
pub fn credential(id: &str, relay_key: &str) -> String {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, relay_key.as_bytes());
    URL_SAFE_NO_PAD.encode(ring::hmac::sign(&key, format!("ce-ade-v3-host:{id}").as_bytes()))
}

/// The invitation in a QR code. It pins this computer's keys, so the relay cannot answer for it.
pub fn link(origin: &str, identity: &Identity, token: &str) -> String {
    let id: Vec<u8> = (0..32).filter_map(|at| u8::from_str_radix(&identity.id[at * 2..at * 2 + 2], 16).ok()).collect();
    let key = STANDARD.decode(&identity.key).unwrap_or_default();
    let token = URL_SAFE_NO_PAD.decode(token).unwrap_or_default();
    format!("{origin}/#host={}", URL_SAFE_NO_PAD.encode([id, key, token].concat()))
}

pub struct Pinned {
    pub origin: String,
    pub owner: String,
    pub key: String,
    pub token: String,
}

pub fn read_link(link: &str) -> Option<Pinned> {
    let (origin, code) = link.trim().split_once("/#host=")?;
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
    cipher: LessSafeKey,
    pub nonce: String,
    received: u64,
    sent: u64,
}

fn context(kind: &str, from: &str, to: &str) -> String {
    // The phone authenticates JavaScript's own spelling of this object.
    format!(r#"{{"type":"{kind}","from":"{from}","to":"{to}"}}"#)
}

impl Channel {
    pub fn new(identity: &Identity, local: &str, remote: &str, key: &str) -> Option<Self> {
        // IDs are part of the authenticated text above, so they must not contain anything else.
        if [local, remote].iter().any(|id| uuid::Uuid::parse_str(id).is_err()) {
            return None;
        }
        let public = PublicKey::from_sec1_bytes(&STANDARD.decode(key).ok()?).ok()?;
        let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &shared(&identity.secret, &public)).ok()?);
        Some(Self {
            local: local.to_owned(), remote: remote.to_owned(), key: key.to_owned(), cipher,
            nonce: uuid::Uuid::new_v4().to_string(), received: 0, sent: 0,
        })
    }

    pub fn started(&self) -> bool {
        self.received > 0
    }

    pub fn seal(&mut self, kind: &str, data: &Value) -> Result<Value, String> {
        self.sent += 1;
        let mut text = json!({"nonce": self.nonce, "n": self.sent, "data": data}).to_string().into_bytes();
        let iv = random::<NONCE_LEN>();
        let context = context(kind, &self.local, &self.remote);
        self.cipher.seal_in_place_append_tag(Nonce::assume_unique_for_key(iv), Aad::from(context), &mut text)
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
        let (kind, body) = (frame["type"].as_str()?, frame["body"].as_str()?);
        let iv = STANDARD.decode(body.get(..16)?).ok()?;
        let mut text = STANDARD.decode(body.get(16..)?).ok()?;
        let plain = self.cipher.open_in_place(Nonce::try_assume_unique_for_key(&iv).ok()?,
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
pub fn match_code(nonce: &str, reveal: &str) -> String {
    digest(&format!("{nonce}{reveal}"))[..8].to_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channels_agree_and_reject_replays_and_other_types() {
        let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (host, phone) = (Identity::load(one.path()).unwrap(), Identity::load(two.path()).unwrap());
        assert_eq!(host.id, Identity::load(one.path()).unwrap().id);
        let (a, b) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let mut server = Channel::new(&host, &a, &b, &phone.key).unwrap();
        let mut client = Channel::new(&phone, &b, &a, &host.key).unwrap();
        let proof = server.seal("proof", &Value::Null).unwrap();
        let (nonce, _) = client.open(&proof).unwrap();
        client.nonce = nonce + &client.nonce;
        let hello = client.seal("hello", &json!({"name": "Phone"})).unwrap();
        let (nonce, data) = server.open(&hello).unwrap();
        assert_eq!((nonce.len(), data["name"].as_str()), (72, Some("Phone")));
        server.nonce = nonce;
        assert!(server.open(&hello).is_none());
        let mut other = client.seal("command", &json!(1)).unwrap();
        other["type"] = json!("hello");
        assert!(server.open(&other).is_none());
        assert_eq!(server.open(&client.seal("command", &json!("Hi 👋")).unwrap()).unwrap().1, "Hi 👋");
        assert!(Channel::new(&host, "a\"", &b, &phone.key).is_none());
    }

    #[test]
    fn links_pin_the_host_and_credentials_match_the_relay() {
        let folder = tempfile::tempdir().unwrap();
        let host = Identity::load(folder.path()).unwrap();
        let token = secret();
        let pinned = read_link(&link("https://relay.example", &host, &token)).unwrap();
        assert_eq!((pinned.origin.as_str(), &pinned.owner, &pinned.key, &pinned.token),
            ("https://relay.example", &host.id, &host.key, &token));
        assert!(read_link("https://relay.example/#host=AAAA").is_none());
        // The same input as `issueEnrollment` in companion/tests/integration/enrollment.test.ts.
        assert_eq!(credential(&"a".repeat(64), &"k".repeat(32)).len(), 43);
    }
}
