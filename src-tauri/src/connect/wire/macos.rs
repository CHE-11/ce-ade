use super::{BROKEN, Key, Location, PublicKey, SecretKey, Signature, Uuid, Zeroizing, point};
use std::ffi::CString;

const KEYCHAIN: &str = "Unlock the original login Keychain to use this Connect identity.";
const ENCLAVE: &str = "This Mac could not use the Connect key in its Secure Enclave.";

fn entry(id: Uuid) -> Result<keyring::Entry, String> {
    keyring::Entry::new("ce-ade.connect", &id.to_string()).map_err(|_| KEYCHAIN.into())
}

pub(super) fn protect(bytes: &[u8]) -> Result<Location, String> {
    let id = Uuid::new_v4();
    entry(id)?.set_secret(bytes).map_err(|_| KEYCHAIN)?;
    Ok(Location::Keychain { id })
}

fn tag(id: Uuid) -> CString {
    CString::new(format!("ce-ade.connect.{id}")).expect("UUID contains no null byte")
}

pub(super) fn unprotect(location: &Location) -> Result<Zeroizing<Vec<u8>>, String> {
    let Location::Keychain { id } = location else { return Err(BROKEN.into()) };
    Ok(Zeroizing::new(entry(*id)?.get_secret().map_err(|_| KEYCHAIN)?))
}

pub(super) fn open(location: &Location) -> Result<Key, String> {
    match location {
        Location::Keychain { .. } => {
            let bytes = unprotect(location)?;
            SecretKey::from_slice(&bytes).map(Key::Software).map_err(|_| BROKEN.into())
        }
        Location::SecureEnclave { id } => {
            let tag = tag(*id);
            let mut bytes = [0; 65];
            // SAFETY: the bridge copies exactly one uncompressed public point on success.
            if unsafe { ce_public(tag.as_ptr(), bytes.as_mut_ptr()) } == 0 { return Err(ENCLAVE.into()); }
            let public = PublicKey::from_sec1_bytes(&bytes).map_err(|_| BROKEN)?;
            Ok(Key::Hardware(Native { public, tag }))
        }
    }
}

pub(super) fn generate(id: Uuid, _: bool) -> Result<Location, String> {
    // SAFETY: the null-terminated tag is copied during this call.
    if unsafe { ce_generate(tag(id).as_ptr()) } == 0 { return Err(ENCLAVE.into()); }
    Ok(Location::SecureEnclave { id })
}

pub(super) fn discard(location: &Location) {
    match location {
        Location::Keychain { id } => {
            if let Ok(entry) = entry(*id) { let _ = entry.delete_credential(); }
        }
        // SAFETY: only uncommitted, randomly tagged keys reach this function.
        Location::SecureEnclave { id } => unsafe { ce_discard(tag(*id).as_ptr()); },
    }
}

pub(crate) struct Native {
    pub(super) public: PublicKey,
    tag: CString,
}

impl Native {
    pub(super) fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        let mut der = [0; 72];
        // SAFETY: message remains live during the call, output capped at 72 bytes by the bridge.
        let len = unsafe { ce_sign(self.tag.as_ptr(), message.as_ptr(), message.len(), der.as_mut_ptr()) };
        let signature = Signature::from_der(&der[..len]).map_err(|_| ENCLAVE)?;
        Ok(signature.to_bytes().to_vec())
    }

    pub(super) fn agree(&self, peer: &PublicKey) -> Result<[u8; 32], String> {
        let mut result = [0; 32];
        // SAFETY: SEC1 uncompressed input is 65 bytes and the bridge checks the 32-byte output.
        if unsafe { ce_agree(self.tag.as_ptr(), point(peer).as_ptr(), result.as_mut_ptr()) } == 0 {
            return Err(ENCLAVE.into());
        }
        Ok(result)
    }
}

unsafe extern "C" {
    fn ce_generate(tag: *const i8) -> i32;
    fn ce_discard(tag: *const i8);
    fn ce_public(tag: *const i8, out: *mut u8) -> i32;
    fn ce_sign(tag: *const i8, data: *const u8, len: usize, out: *mut u8) -> usize;
    fn ce_agree(tag: *const i8, peer: *const u8, out: *mut u8) -> i32;
}
