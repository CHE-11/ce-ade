//! Persist opaque platform references or user-bound ciphertext, never private JWKs.
//! A provisioned key must reopen and perform its wire operation before we commit.
use super::{BROKEN, STANDARD, URL_SAFE_NO_PAD, new_key, point, shared};
use base64::Engine;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::{PublicKey, SecretKey};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;
use zeroize::Zeroizing;

#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "secret_service.rs"]
mod platform;

#[derive(Serialize, Deserialize)]
struct Record {
    version: u8,
    sign: Stored,
    #[serde(rename = "box")]
    agreement: Stored,
    #[serde(default)]
    pq: Option<Stored>,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    public: String,
    #[serde(flatten)]
    location: Location,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "kebab-case")]
enum Location {
    #[cfg(windows)]
    Tpm { id: Uuid },
    #[cfg(windows)]
    Dpapi { ciphertext: String },
    #[cfg(target_os = "macos")]
    SecureEnclave { id: Uuid },
    #[cfg(target_os = "macos")]
    Keychain { id: Uuid },
    #[cfg(not(any(windows, target_os = "macos")))]
    SecretService { id: Uuid },
}

pub(super) enum Key {
    Software(SecretKey),
    #[cfg(any(windows, target_os = "macos"))]
    Hardware(platform::Native),
}

impl Key {
    pub(super) fn public_key(&self) -> PublicKey {
        match self {
            Self::Software(key) => key.public_key(),
            #[cfg(any(windows, target_os = "macos"))]
            Self::Hardware(key) => key.public,
        }
    }

    pub(super) fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        match self {
            Self::Software(key) => {
                let signature: Signature = SigningKey::from(key).sign(message);
                Ok(signature.to_bytes().to_vec())
            }
            #[cfg(any(windows, target_os = "macos"))]
            Self::Hardware(key) => key.sign(message),
        }
    }

    pub(super) fn agree(&self, peer: &PublicKey) -> Result<[u8; 32], String> {
        match self {
            Self::Software(key) => Ok(shared(key, peer)),
            #[cfg(any(windows, target_os = "macos"))]
            Self::Hardware(key) => key.agree(peer),
        }
    }

    fn check(&self, signing: bool) -> Result<(), String> {
        if signing {
            let challenge = super::random::<32>();
            let signature = Signature::from_slice(&self.sign(&challenge)?).map_err(|_| BROKEN)?;
            VerifyingKey::from(self.public_key()).verify(&challenge, &signature).map_err(|_| BROKEN)?;
        } else {
            let peer = new_key();
            if self.agree(&peer.public_key())? != shared(&peer, &self.public_key()) {
                return Err(BROKEN.into());
            }
        }
        Ok(())
    }
}

impl Stored {
    fn open(&self) -> Result<Key, String> {
        let key = platform::open(&self.location)?;
        if self.public != STANDARD.encode(point(&key.public_key())) {
            return Err(BROKEN.into());
        }
        Ok(key)
    }

    #[cfg(any(windows, target_os = "macos"))]
    fn hardware(signing: bool) -> Result<(Self, Key), String> {
        let location = platform::generate(Uuid::new_v4(), signing)?;
        let key = platform::open(&location)
            .and_then(|key| key.check(signing).map(|()| key))
            .inspect_err(|_| platform::discard(&location))?;
        let public = STANDARD.encode(point(&key.public_key()));
        Ok((Self { public, location }, key))
    }

    fn provision(original: Option<SecretKey>, signing: bool) -> Result<(Self, Key), String> {
        // A new hardware key would change both registration and device pins on migration.
        #[cfg(any(windows, target_os = "macos"))]
        if original.is_none() && !cfg!(test) &&
            !(cfg!(debug_assertions) && std::env::var_os("CE_ADE_REMOTE_TEST").is_some()) {
            if let Ok(pair) = Self::hardware(signing) {
                return Ok(pair);
            }
        }
        let key = original.unwrap_or_else(new_key);
        let public = STANDARD.encode(point(&key.public_key()));
        let bytes = Zeroizing::new(key.to_bytes());
        let location = platform::protect(bytes.as_ref())?;
        let saved = Self { public, location };
        match saved.open().and_then(|key| key.check(signing).map(|()| key)) {
            Ok(key) => Ok((saved, key)),
            Err(error) => {
                platform::discard(&saved.location);
                Err(error)
            }
        }
    }
}

#[cfg(all(test, any(windows, target_os = "macos")))]
#[test]
fn check_available_hardware_with_disposable_keys() {
    use std::io::Write;
    for (operation, signing) in [("ECDSA", true), ("ECDH", false)] {
        match Stored::hardware(signing) {
            Ok((stored, key)) => {
                drop(key);
                let result = stored.open().and_then(|restored| restored.check(signing));
                platform::discard(&stored.location);
                result.unwrap();
                writeln!(std::io::stdout(), "Connect {operation} hardware round trip passed").unwrap();
            }
            Err(error) => {
                writeln!(std::io::stdout(), "Connect {operation} hardware unavailable: {error}").unwrap();
                let (stored, key) = Stored::provision(None, signing).unwrap();
                let result = key.check(signing);
                platform::discard(&stored.location);
                result.unwrap();
            }
        }
    }
}

// Borrow legacy private fields from the wipe-on-drop file buffer.
#[derive(Deserialize)]
struct Legacy<'a> {
    #[serde(borrow)]
    sign: Jwk<'a>,
    #[serde(borrow, rename = "box")]
    agreement: Jwk<'a>,
}

#[derive(Deserialize)]
struct Jwk<'a> {
    kty: &'a str,
    crv: &'a str,
    d: &'a str,
    x: &'a str,
    y: &'a str,
}

impl Jwk<'_> {
    fn read(&self) -> Result<SecretKey, String> {
        let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(self.d).map_err(|_| BROKEN)?);
        let key = SecretKey::from_slice(&bytes).map_err(|_| BROKEN)?;
        let public = point(&key.public_key());
        if self.kty != "EC" || self.crv != "P-256" || bytes.len() != 32 ||
            self.x != URL_SAFE_NO_PAD.encode(&public[1..33]) || self.y != URL_SAFE_NO_PAD.encode(&public[33..]) {
            return Err(BROKEN.into());
        }
        Ok(key)
    }
}

pub(super) type PqSigningKey = Box<ml_dsa::SigningKey<ml_dsa::MlDsa65>>;

fn open_pq(stored: &Stored) -> Result<PqSigningKey, String> {
    let bytes = platform::unprotect(&stored.location)?;
    let seed = <&ml_dsa::Seed>::try_from(bytes.as_slice()).map_err(|_| BROKEN)?;
    let key = Box::new(ml_dsa::SigningKey::from_seed(seed));
    if stored.public != super::pq_public(&key) { return Err(BROKEN.into()); }
    Ok(key)
}

// ML-DSA is independent of the existing P-256 keys. Never export a TPM/Enclave
// key to derive it. Store only an OS-protected random seed and its public pin.
fn upgrade(file: &Path, mut record: Record, fresh_keys: bool) -> Result<PqSigningKey, String> {
    let seed = Zeroizing::new(super::random::<32>());
    let key = ml_dsa::SigningKey::from_seed((&*seed).into());
    let rollback = || {
        if fresh_keys {
            platform::discard(&record.sign.location);
            platform::discard(&record.agreement.location);
        }
    };
    let location = platform::protect(&*seed).inspect_err(|_| rollback())?;
    let stored = Stored { public: super::pq_public(&key), location };
    let restored = open_pq(&stored).inspect_err(|_| {
        platform::discard(&stored.location);
        rollback();
    })?;
    record.pq = Some(stored);
    record.version = 2;
    let value = serde_json::to_value(&record).map_err(|_| BROKEN)?;
    if let Err(error) = super::super::write_private(file, &value) {
        // A permissions error can occur after atomic replacement. Never remove a live key.
        let unchanged = match std::fs::read(file) {
            Ok(bytes) => serde_json::from_slice::<Record>(&Zeroizing::new(bytes)).map_or(true, |old| old.version == 1),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        };
        if unchanged {
            if let Some(pq) = &record.pq { platform::discard(&pq.location); }
            rollback();
        }
        return Err(error);
    }
    Ok(restored)
}

pub(super) fn load(directory: &Path) -> Result<(Key, Key, PqSigningKey), String> {
    let file = directory.join("identity.json");
    let (sign, agreement) = match std::fs::read(&file) {
        Ok(bytes) => {
            let bytes = Zeroizing::new(bytes);
            #[derive(Deserialize)]
            struct Header { version: Option<u8> }
            let header: Header = serde_json::from_slice(&bytes).map_err(|_| BROKEN)?;
            if let Some(version) = header.version {
                let record: Record = serde_json::from_slice(&bytes).map_err(|_| BROKEN)?;
                let (sign, agreement) = (record.sign.open()?, record.agreement.open()?);
                let pq = match (version, &record.pq) {
                    (1, None) => upgrade(&file, record, false)?,
                    (2, Some(stored)) => open_pq(stored)?,
                    _ => return Err(BROKEN.into()),
                };
                return Ok((sign, agreement, pq));
            }
            let legacy: Legacy = serde_json::from_slice(&bytes).map_err(|_| BROKEN)?;
            (Some(legacy.sign.read()?), Some(legacy.agreement.read()?))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (None, None),
        Err(error) => return Err(format!("Could not read Connect identity: {error}")),
    };
    let (sign, signing_key) = Stored::provision(sign, true)?;
    let (agreement, agreement_key) = Stored::provision(agreement, false).inspect_err(|_| {
        platform::discard(&sign.location);
    })?;
    let record = Record { version: 1, sign, agreement, pq: None };
    Ok((signing_key, agreement_key, upgrade(&file, record, true)?))
}
