use super::{BROKEN, Key, Location, PublicKey, STANDARD, SecretKey, Uuid, Zeroizing, point};
use base64::Engine;
use sha2::{Digest, Sha256};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::*;
use zeroize::Zeroize;

const DPAPI: &str = "Windows could not protect or unlock this Connect identity. Sign in with the original Windows account.";
const TPM: &str = "Windows could not use the Connect key in this computer’s TPM.";

// No LOCAL_MACHINE flag. DPAPI binds each blob to the current Windows user.
fn crypt(input: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>, String> {
    let data = CRYPT_INTEGER_BLOB { cbData: input.len().try_into().map_err(|_| DPAPI)?, pbData: input.as_ptr().cast_mut() };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI reads data for this call and allocates the output with LocalAlloc.
    unsafe {
        let ok = if protect {
            CryptProtectData(&data, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&data, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 || out.pbData.is_null() { return Err(DPAPI.into()); }
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let value = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(out.pbData.cast());
        Ok(value)
    }
}

pub(super) fn protect(bytes: &[u8]) -> Result<Location, String> {
    Ok(Location::Dpapi { ciphertext: STANDARD.encode(&*crypt(bytes, true)?) })
}

pub(super) fn unprotect(location: &Location) -> Result<Zeroizing<Vec<u8>>, String> {
    let Location::Dpapi { ciphertext } = location else { return Err(BROKEN.into()) };
    crypt(&STANDARD.decode(ciphertext).map_err(|_| BROKEN)?, false)
}

pub(super) fn open(location: &Location) -> Result<Key, String> {
    match location {
        Location::Dpapi { .. } => {
            let bytes = unprotect(location)?;
            SecretKey::from_slice(&bytes).map(Key::Software).map_err(|_| BROKEN.into())
        }
        Location::Tpm { id } => {
            let provider = Handle::provider()?;
            let key = provider.lookup(*id)?;
            let mut policy = [0u8; 4];
            let mut size = 0;
            // SAFETY: CNG returns the export/archival policy as a DWORD.
            check(unsafe { NCryptGetProperty(key.0, NCRYPT_EXPORT_POLICY_PROPERTY, policy.as_mut_ptr(), 4, &mut size, 0) })?;
            if size != 4 || u32::from_le_bytes(policy) != 0 { return Err(TPM.into()); }
            let mut blob = [0u8; 72];
            let mut len = 0;
            // SAFETY: the 8-byte CNG header and two 32-byte coordinates fit exactly.
            check(unsafe { NCryptExportKey(key.0, 0, BCRYPT_ECCPUBLIC_BLOB, null(), blob.as_mut_ptr(), 72, &mut len, NCRYPT_SILENT_FLAG) })?;
            if len != 72 { return Err(BROKEN.into()); }
            // Replace the last header byte with the SEC1 uncompressed-point prefix.
            blob[7] = 4;
            let public = PublicKey::from_sec1_bytes(&blob[7..]).map_err(|_| BROKEN)?;
            Ok(Key::Hardware(Native { key, provider, public }))
        }
    }
}

fn check(status: i32) -> Result<(), String> {
    if status == 0 { Ok(()) } else { Err(format!("{TPM} (0x{status:08x})")) }
}

fn name(id: Uuid) -> Vec<u16> {
    format!("ce-ade-connect-{id}").encode_utf16().chain([0]).collect()
}

#[derive(Default)]
struct Handle(NCRYPT_HANDLE);

impl Handle {
    fn provider() -> Result<Self, String> {
        let mut provider = Self::default();
        // SAFETY: valid output pointer and static, null-terminated provider name.
        check(unsafe { NCryptOpenStorageProvider(&mut provider.0, MS_PLATFORM_CRYPTO_PROVIDER, 0) })?;
        Ok(provider)
    }

    fn lookup(&self, id: Uuid) -> Result<Self, String> {
        let mut key = Self::default();
        // SAFETY: provider and the UTF-16 name live for the entire call.
        check(unsafe { NCryptOpenKey(self.0, &mut key.0, name(id).as_ptr(), 0, NCRYPT_SILENT_FLAG) })?;
        Ok(key)
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if self.0 != 0 {
            // SAFETY: this object uniquely owns the acquired CNG handle.
            unsafe { NCryptFreeObject(self.0); }
        }
    }
}

pub(super) fn generate(id: Uuid, signing: bool) -> Result<Location, String> {
    let provider = Handle::provider()?;
    let mut key = Handle::default();
    let algorithm = if signing { NCRYPT_ECDSA_P256_ALGORITHM } else { NCRYPT_ECDH_P256_ALGORITHM };
    // SAFETY: create a new user key with no overwrite and no export permissions.
    unsafe {
        check(NCryptCreatePersistedKey(provider.0, &mut key.0, algorithm, name(id).as_ptr(), 0, 0))?;
        check(NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG))?;
    }
    Ok(Location::Tpm { id })
}

pub(super) fn discard(location: &Location) {
    if let Location::Tpm { id } = location {
        if let Ok(provider) = Handle::provider() {
            if let Ok(mut key) = provider.lookup(*id) {
                // SAFETY: only uncommitted keys. Delete consumes the handle on success.
                if unsafe { NCryptDeleteKey(key.0, NCRYPT_SILENT_FLAG) } == 0 { key.0 = 0; }
            }
        }
    }
}

pub(crate) struct Native {
    key: Handle,
    provider: Handle,
    pub(super) public: PublicKey,
}

impl Native {
    pub(super) fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        let hash = Sha256::digest(message);
        let mut signature = vec![0; 64];
        let mut len = 0;
        // SAFETY: fixed-size SHA-256 digest and P-256 r || s output.
        check(unsafe { NCryptSignHash(self.key.0, null(), hash.as_ptr(), 32, signature.as_mut_ptr(), 64, &mut len, NCRYPT_SILENT_FLAG) })?;
        if len != 64 { return Err(TPM.into()); }
        Ok(signature)
    }

    pub(super) fn agree(&self, peer: &PublicKey) -> Result<[u8; 32], String> {
        let mut blob = Vec::with_capacity(72);
        blob.extend(BCRYPT_ECDH_PUBLIC_P256_MAGIC.to_le_bytes());
        blob.extend(32u32.to_le_bytes());
        blob.extend(&point(peer)[1..]);
        let mut remote = Handle::default();
        let mut secret = Handle::default();
        let mut bytes = [0; 32];
        let mut len = 0;
        // SAFETY: input is a validated P-256 point. All handles stay live until derivation completes.
        unsafe {
            check(NCryptImportKey(self.provider.0, 0, BCRYPT_ECCPUBLIC_BLOB, null(), &mut remote.0,
                blob.as_ptr(), blob.len() as u32, NCRYPT_SILENT_FLAG))?;
            check(NCryptSecretAgreement(self.key.0, remote.0, &mut secret.0, NCRYPT_SILENT_FLAG))?;
            check(NCryptDeriveKey(secret.0, BCRYPT_KDF_RAW_SECRET, null(), bytes.as_mut_ptr(), 32, &mut len, 0))?;
        }
        if len != 32 { return Err(TPM.into()); }
        bytes.reverse(); // CNG's raw secret is little-endian. Web Crypto uses big-endian.
        Ok(bytes)
    }
}
