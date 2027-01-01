//! v5. The static P-256 channel carries only the signed offer and answer.
//! A Controller proves possession of both fresh secrets with its encrypted finish.
//! No invitation, name, grant or application message is sent before the key change.
use super::{Channel, Identity, STANDARD, computer_id, digest, new_key, point, shared, traffic_key, valid_sid};
use base64::Engine;
use ml_dsa::{MlDsa65, Signature, Verifier, VerifyingKey};
use ml_kem::{Decapsulate, Encapsulate, Kem, KeyExport, MlKem768, ml_kem_768};
use p256::{PublicKey, SecretKey};
use serde_json::{Value, json};
use zeroize::{Zeroize, Zeroizing};

pub(super) struct Offer {
    ec: SecretKey,
    kem: Box<ml_kem_768::DecapsulationKey>,
    hash: String,
}

fn decode(text: &str, size: usize) -> Option<Vec<u8>> {
    if text.len() != size.div_ceil(3) * 4 { return None; }
    let bytes = STANDARD.decode(text).ok()?;
    (bytes.len() == size && STANDARD.encode(&bytes) == text).then_some(bytes)
}

fn verify(public: &str, signature: &Value, message: &str) -> Option<()> {
    let bytes = decode(public, 1952)?;
    let key = VerifyingKey::<MlDsa65>::decode(bytes.as_slice().try_into().ok()?);
    let bytes = decode(signature.as_str()?, 3309)?;
    let signature = Signature::<MlDsa65>::try_from(bytes.as_slice()).ok()?;
    key.verify(message.as_bytes(), &signature).ok()
}

fn ec_point(encoded: &str) -> Option<PublicKey> {
    PublicKey::from_sec1_bytes(&decode(encoded, 65)?).ok()
}

impl Channel {
    pub fn offer(&mut self, identity: &Identity, commit: &str) -> Option<Value> {
        if self.offer.is_some() || self.started() { return None; }
        let ec = new_key();
        let ephemeral = STANDARD.encode(point(&ec.public_key()));
        let (private, public) = MlKem768::generate_keypair();
        let kem = STANDARD.encode(public.to_bytes());
        let text = format!("ce-ade-v5:offer:{}:{}:{}:{}:{}:{}:{commit}:{ephemeral}:{kem}",
            identity.id, self.own, self.key, self.local, self.remote, self.nonce);
        let signature = STANDARD.encode(identity.sign.sign(text.as_bytes()).ok()?);
        self.offer = Some(Offer { ec, kem: Box::new(private), hash: digest(&text) });
        Some(json!({"owner": identity.id, "publicKey": identity.public_key, "pq": identity.pq_public,
            "signature": signature, "pqSignature": identity.pq_sign(&text), "ephemeral": ephemeral, "kem": kem, "commit": commit}))
    }

    /// Controller. Check the Agent's public identity and signed offer before encapsulation.
    pub fn answer(&mut self, identity: &Identity, owner: &str, nonce: &str, data: &Value) -> Option<Value> {
        if self.offer.is_some() || self.transcript.is_some() || !valid_sid(nonce) || data["owner"] != owner { return None; }
        let public = data["publicKey"].as_str()?;
        let pq = data["pq"].as_str()?;
        if computer_id(public, pq) != owner { return None; }
        let commit = data["commit"].as_str()?;
        if commit.len() != 64 || !commit.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
        let ephemeral = data["ephemeral"].as_str()?;
        let kem = data["kem"].as_str()?;
        let text = format!("ce-ade-v5:offer:{owner}:{}:{}:{}:{}:{nonce}:{commit}:{ephemeral}:{kem}",
            self.key, self.own, self.remote, self.local);
        let der = decode(public, 91)?;
        let raw = der.strip_prefix(super::SPKI)?;
        let signing = p256::ecdsa::VerifyingKey::from_sec1_bytes(raw).ok()?;
        let signature = p256::ecdsa::Signature::from_slice(&decode(data["signature"].as_str()?, 64)?).ok()?;
        p256::ecdsa::signature::Verifier::verify(&signing, text.as_bytes(), &signature).ok()?;
        verify(pq, &data["pqSignature"], &text)?;
        let remote = ec_point(ephemeral)?;
        let kem = decode(kem, 1184)?;
        let public = ml_kem_768::EncapsulationKey::new(kem.as_slice().try_into().ok()?).ok()?;
        let (ciphertext, secret) = public.encapsulate();
        let ec = new_key();
        let ephemeral = STANDARD.encode(point(&ec.public_key()));
        let ciphertext = STANDARD.encode(ciphertext);
        self.nonce.insert_str(0, nonce);
        let answer = format!("ce-ade-v5:answer:{}:{}:{ephemeral}:{ciphertext}:{}", digest(&text), self.nonce, identity.pq_public);
        let hello = self.seal("hello", &json!({"ephemeral": ephemeral, "ciphertext": ciphertext,
            "pq": identity.pq_public, "pqSignature": identity.pq_sign(&answer)})).ok()?;
        self.install(&ec, &remote, secret, &answer)?;
        Some(hello)
    }

    /// Agent. Consume the one-use KEM key and pin the Controller's signer.
    pub fn accept(&mut self, nonce: String, data: &Value) -> Option<()> {
        let offer = self.offer.take()?;
        if !nonce.strip_prefix(&self.nonce).is_some_and(valid_sid) { return None; }
        let ephemeral = data["ephemeral"].as_str()?;
        let ciphertext = data["ciphertext"].as_str()?;
        let pq = data["pq"].as_str()?;
        let answer = format!("ce-ade-v5:answer:{}:{nonce}:{ephemeral}:{ciphertext}:{pq}", offer.hash);
        verify(pq, &data["pqSignature"], &answer)?;
        let ct = decode(ciphertext, 1088)?;
        let secret = offer.kem.decapsulate(ct.as_slice().try_into().ok()?);
        self.nonce = nonce;
        self.install(&offer.ec, &ec_point(ephemeral)?, secret, &answer)?;
        self.controller_pin = Some(digest(pq));
        Some(())
    }

    fn install(&mut self, ec: &SecretKey, remote: &PublicKey, mut pq: ml_kem::SharedKey, answer: &str) -> Option<()> {
        // Fixed-width P-256 || ML-KEM-768, transcript hash as HKDF salt.
        let mut input = Zeroizing::new([0u8; 64]);
        input[..32].copy_from_slice(&shared(ec, remote));
        input[32..].copy_from_slice(&pq);
        pq.zeroize();
        let transcript = digest(answer);
        self.outgoing = traffic_key(&*input, &transcript, &self.own, &self.key)?;
        self.incoming = traffic_key(&*input, &transcript, &self.key, &self.own)?;
        self.transcript = Some(transcript);
        Some(())
    }
}
