use super::*;
use std::fs;
static UPDATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(super) fn cached(root: &std::path::Path) -> Option<fido_mds::mds::FidoMds> {
    fs::read_to_string(root.join("companion-mds.jwt"))
        .ok()?
        .trim()
        .parse()
        .ok()
}
pub(super) async fn refresh(root: PathBuf) -> Result<Value, String> {
    let _guard = UPDATE.lock().await;
    let mut response = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?
        .get("https://mds.fidoalliance.org/")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|e| e.to_string())? {
        if data.len() + bytes.len() > 16 * 1024 * 1024 {
            return Err("Metadata too large".into());
        }
        data.extend_from_slice(&bytes);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let blob = std::str::from_utf8(&data).map_err(|_| "Invalid metadata")?;
        let raw: fido_mds::mds::FidoMds = blob.trim().parse().map_err(|error| {
            format!(
                "FIDO metadata verification failed ({error:?}, {} bytes)",
                data.len()
            )
        })?;
        let trust = allowed_devices(blob).ok_or("Expired or unsupported security key metadata")?;
        if !current_sequence(cached(&root).map(|old| old.no), raw.no) {
            return Err("Older metadata rejected".to_owned());
        }
        let tmp = root.join(format!(".metadata-{}", uid()));
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        fs::write(&tmp, data).map_err(|e| e.to_string())?;
        fs::rename(tmp, root.join("companion-mds.jwt")).map_err(|e| e.to_string())?;
        if let Some(shared) = LIVE.lock().unwrap().as_ref() {
            let mut s = shared.lock().unwrap();
            if s.keys
                .iter()
                .any(|key| key.verify_attestation(&trust).is_err())
            {
                s.reset();
                if let Some(push) = s.push.as_mut() {
                    let _ = push.clear();
                }
            }
            s.registration = None;
            s.trust = Some(trust);
            s.expiry = Some(raw.next_update.clone());
        }
        Ok(json!({"expiry":raw.next_update,"sequence":raw.no}))
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(super) fn allowed_devices(blob: &str) -> Option<AttestationCaList> {
    let raw: fido_mds::mds::FidoMds = blob.trim().parse().ok()?;
    let expiry = raw.next_update.parse::<jiff::civil::Date>().ok()?;
    if !fresh(expiry) {
        return None;
    }
    let metadata = fido_mds::FidoMds::from(raw);
    let mut devices =
        metadata.fido2_query(&fido_mds::query::Query::exclude_compromised_devices())?;
    devices.retain(|d| {
        !d.inconsistent_data
            && matches!(
                d.description.as_str(),
                "YubiKey 5 Series with NFC"
                    | "YubiKey 5 Series"
                    | "YubiKey 5 Series (Consumer Profile)"
                    | "YubiKey 5 Series with NFC (Consumer Profile)"
                    | "YubiKey 5 Series with NFC - Enhanced PIN"
                    | "YubiKey 5 Series with NFC Enhanced PIN (Consumer Profile)"
                    | "YubiKey 5 Series with Lightning"
                    | "YubiKey 5 Series with Lightning (Consumer Profile)"
                    | "YubiKey 5Ci"
                    | "YubiKey 5C NFC"
                    | "YubiKey 5 NFC"
                    | "YubiKey 5C"
            )
    });
    if devices.is_empty() {
        return None;
    }
    fido_mds::FidoMds::fido2_to_attestation_ca_list(&devices)
}

fn current_sequence(previous: Option<u32>, next: u32) -> bool {
    previous.is_none_or(|old| next >= old)
}

#[test]
fn rejects_superseded_metadata() {
    assert!(!current_sequence(Some(10), 9));
    assert!(current_sequence(Some(10), 10));
    assert!(current_sequence(None, 1));
}

#[test]
#[ignore = "requires the official FIDO metadata service"]
fn live_metadata() {
    let root = std::env::temp_dir().join(uid());
    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(refresh(root.clone()))
        .unwrap();
    assert!(cached(&root).is_some());
    println!("Verified metadata {result}");
    fs::remove_dir_all(root).unwrap();
}

fn fresh(expiry: jiff::civil::Date) -> bool {
    expiry
        > jiff::Timestamp::now()
            .to_zoned(jiff::tz::TimeZone::UTC)
            .date()
}
#[test]
fn rejects_expired_and_due_today() {
    assert!(!fresh(
        jiff::Timestamp::now()
            .to_zoned(jiff::tz::TimeZone::UTC)
            .date()
    ));
    assert!(!fresh("2000-01-01".parse().unwrap()));
    assert!(fresh("2999-01-01".parse().unwrap()));
}
