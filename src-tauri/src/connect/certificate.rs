//! Direct Wi-Fi certificates. Only the public trust anchor is exported.
//! The Windows issuer is scoped to this profile and IP. Each TLS key is ephemeral.
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair},
};
use rustls::{
    RootCertStore, ServerConfig,
    client::{WebPkiServerVerifier, danger::ServerCertVerifier},
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName, UnixTime},
};
use sha2::{Digest, Sha256};
use std::{
    net::Ipv4Addr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

const DAY: u64 = 86400;
const LIFETIME: u64 = 90 * DAY;
const FAILURE: &str = "Cannot issue a Wi-Fi certificate. Check the clock or use a PEM certificate.";
pub(super) const RENEW_AFTER: u64 = 60 * DAY;

#[derive(Clone)]
pub(super) struct Trust {
    pub path: PathBuf,
    pub root: CertificateDer<'static>,
    pub issued: u64,
}

impl Trust {
    pub fn view(&self) -> serde_json::Value {
        serde_json::json!({
            "path":self.path,
            "fingerprint":format!("{:X}",Sha256::digest(self.root.as_ref())),
            "expires":(self.issued+LIFETIME)*1000
        })
    }
}

struct Authority {
    created: u64,
    private: Vec<u8>,
    public: CertificateDer<'static>,
}

fn keypair(bytes: &[u8]) -> Result<EcdsaKeyPair, String> {
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, bytes, &SystemRandom::new())
        .map_err(|_| FAILURE.into())
}
fn generate() -> Result<Vec<u8>, String> {
    EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &SystemRandom::new())
        .map(|k| k.as_ref().to_vec())
        .map_err(|_| FAILURE.into())
}

// A fixed X.509 v3 profile. All values are generated here from a typed IPv4
// address, public keys and timestamps. WebPKI validates the chain before use.
fn der(tag: u8, bytes: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    match bytes.len() {
        n @ 0..=127 => out.push(n as u8),
        n @ 128..=255 => out.extend([0x81, n as u8]),
        n => {
            out.push(0x82);
            out.extend(
                u16::try_from(n)
                    .expect("bounded certificate field")
                    .to_be_bytes(),
            );
        }
    }
    out.extend(bytes);
    out
}
fn seq(items: &[Vec<u8>]) -> Vec<u8> {
    der(0x30, &items.concat())
}
fn bits(value: &[u8]) -> Vec<u8> {
    der(3, &[&[0][..], value].concat())
}
fn name(value: &str) -> Vec<u8> {
    seq(&[der(
        0x31,
        &seq(&[der(6, &[85, 4, 3]), der(12, value.as_bytes())]),
    )])
}
fn date(seconds: u64) -> Result<Vec<u8>, String> {
    let time = jiff::Timestamp::from_second(seconds as i64).map_err(|_| FAILURE)?;
    let (tag, format) = if seconds < 2524608000 {
        (23, "%y%m%d%H%M%SZ")
    } else {
        (24, "%Y%m%d%H%M%SZ")
    };
    Ok(der(tag, time.strftime(format).to_string().as_bytes()))
}
fn extension(id: u8, critical: bool, value: Vec<u8>) -> Vec<u8> {
    let mut items = vec![der(6, &[85, 29, id])];
    if critical {
        items.push(der(1, &[255]));
    }
    items.push(der(4, &value));
    seq(&items)
}
fn issue(
    ip: Ipv4Addr,
    issuer: &EcdsaKeyPair,
    subject: &EcdsaKeyPair,
    start: u64,
    ca: bool,
) -> Result<CertificateDer<'static>, String> {
    let public = subject.public_key().as_ref();
    let signer = issuer.public_key().as_ref();
    let authority = name(&format!("ce-ade Direct {ip}"));
    let alg = seq(&[der(6, &[42, 134, 72, 206, 61, 4, 3, 2])]); // ecdsa-with-SHA256
    let curve = seq(&[
        der(6, &[42, 134, 72, 206, 61, 2, 1]),
        der(6, &[42, 134, 72, 206, 61, 3, 1, 7]),
    ]);
    let mut ext = vec![
        extension(14, false, der(4, &Sha256::digest(public)[..20])),
        extension(35, false, seq(&[der(0x80, &Sha256::digest(signer)[..20])])),
        extension(37, false, seq(&[der(6, &[43, 6, 1, 5, 5, 7, 3, 1])])), // TLS server
    ];
    if ca {
        ext.push(extension(19, true, seq(&[der(1, &[255]), der(2, &[0])])));
        ext.push(extension(15, true, der(3, &[2, 4]))); // keyCertSign, path length zero
        let mut subnet = ip.octets().to_vec();
        subnet.extend([255; 4]);
        // Permit exactly one IPv4 address and exclude DNS names.
        ext.push(extension(
            30,
            true,
            seq(&[
                der(0xa0, &seq(&[der(0x87, &subnet)])),
                der(0xa1, &seq(&[der(0x82, &[])])),
            ]),
        ));
    } else {
        ext.push(extension(19, true, seq(&[])));
        ext.push(extension(15, true, der(3, &[7, 128])));
        ext.push(extension(17, false, seq(&[der(0x87, &ip.octets())])));
    }
    let mut serial = *uuid::Uuid::new_v4().as_bytes();
    serial[0] = (serial[0] & 0x7f) | 1;
    let tbs = seq(&[
        der(0xa0, &der(2, &[2])),
        der(2, &serial),
        alg.clone(),
        authority.clone(),
        seq(&[
            date(start.saturating_sub(300))?,
            date(start + if ca { 1825 * DAY } else { LIFETIME })?,
        ]),
        if ca { authority } else { name(&ip.to_string()) },
        seq(&[curve, bits(public)]),
        der(0xa3, &seq(&ext)),
    ]);
    let signature = issuer
        .sign(&SystemRandom::new(), &tbs)
        .map_err(|_| FAILURE)?;
    Ok(seq(&[tbs, alg, bits(signature.as_ref())]).into())
}

impl Authority {
    fn create(ip: Ipv4Addr, created: u64) -> Result<Self, String> {
        let private = generate()?;
        let key = keypair(&private)?;
        Ok(Self {
            created,
            private,
            public: issue(ip, &key, &key, created, true)?,
        })
    }

    fn pack(&self) -> Vec<u8> {
        let mut bytes = self.created.to_be_bytes().to_vec();
        bytes.extend((self.private.len() as u16).to_be_bytes());
        bytes.extend(&self.private);
        bytes.extend(self.public.as_ref());
        bytes
    }

    fn unpack(bytes: &[u8]) -> Result<Self, String> {
        let header = bytes.get(..10).ok_or(FAILURE)?;
        let created = u64::from_be_bytes(header[..8].try_into().unwrap());
        let size = u16::from_be_bytes(header[8..].try_into().unwrap()) as usize;
        let (key, root) = bytes[10..].split_at_checked(size).ok_or(FAILURE)?;
        if root.is_empty() || key.is_empty() {
            return Err(FAILURE.into());
        }
        Ok(Self {
            created,
            private: key.to_vec(),
            public: root.to_vec().into(),
        })
    }

    #[cfg(windows)]
    fn load(ip: Ipv4Addr, now: u64) -> Result<Self, String> {
        const VAULT: &str = "Cannot access the Direct Wi-Fi issuer in Windows Credential Manager.";
        let entry =
            keyring::Entry::new(crate::app_settings::PROFILE, &format!("connect-ca-v1-{ip}"))
                .map_err(|_| VAULT)?;
        match entry.get_secret() {
            Ok(bytes) => {
                let ca = Self::unpack(&bytes)?;
                if ca.created > now + 300 {
                    return Err(FAILURE.into());
                }
                if now + LIFETIME < ca.created + 1825 * DAY {
                    return Ok(ca);
                }
            }
            Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err(VAULT.into()),
        }
        let ca = Self::create(ip, now)?;
        let bytes = ca.pack();
        entry.set_secret(&bytes).map_err(|_| VAULT)?;
        Ok(ca)
    }

    fn server(&self, ip: Ipv4Addr, now: u64) -> Result<Arc<ServerConfig>, String> {
        let key = generate()?;
        let leaf = issue(ip, &keypair(&self.private)?, &keypair(&key)?, now, false)?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut roots = RootCertStore::empty();
        roots.add(self.public.clone()).map_err(|_| FAILURE)?;
        let verifier =
            WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider.clone())
                .build()
                .map_err(|_| FAILURE)?;
        verifier
            .verify_server_cert(
                &leaf,
                &[],
                &ServerName::IpAddress(ip.into()),
                &[],
                UnixTime::since_unix_epoch(Duration::from_secs(now)),
            )
            .map_err(|e| format!("Wi-Fi certificate validation failed: {e}"))?;
        let config = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|_| FAILURE)?
            .with_no_client_auth()
            .with_single_cert(vec![leaf], PrivatePkcs8KeyDer::from(key).into())
            .map_err(|_| FAILURE)?;
        Ok(Arc::new(config))
    }
}

#[cfg(windows)]
pub(super) fn provision(dir: &Path, ip: Ipv4Addr) -> Result<(Arc<ServerConfig>, Trust), String> {
    let issued = super::now() / 1000;
    let ca = Authority::load(ip, issued)?;
    let config = ca.server(ip, issued)?;
    let path = dir.join(format!("ce-ade-direct-{ip}.cer"));
    std::fs::create_dir_all(dir).map_err(|_| "Cannot create the Connect folder.")?;
    crate::fs_edit::atomic_write(&path, ca.public.as_ref())?;
    Ok((
        config,
        Trust {
            path,
            root: ca.public,
            issued,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::{ClientConfig, ClientConnection, ServerConnection};
    fn handshake(
        root: CertificateDer<'static>,
        server: Arc<ServerConfig>,
        ip: Ipv4Addr,
    ) -> Result<(), rustls::Error> {
        let mut roots = RootCertStore::empty();
        roots.add(root)?;
        let client =
            ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()?
                .with_root_certificates(roots)
                .with_no_client_auth();
        let mut client = ClientConnection::new(Arc::new(client), ServerName::IpAddress(ip.into()))?;
        let mut server = ServerConnection::new(server)?;
        for _ in 0..8 {
            let mut out = vec![];
            client.write_tls(&mut out).unwrap();
            server.read_tls(&mut out.as_slice()).unwrap();
            server.process_new_packets()?;
            let mut incoming = vec![];
            server.write_tls(&mut incoming).unwrap();
            client.read_tls(&mut incoming.as_slice()).unwrap();
            client.process_new_packets()?;
            if !client.is_handshaking() && !server.is_handshaking() {
                return Ok(());
            }
        }
        panic!("TLS negotiation stalled")
    }

    #[test]
    fn serves_the_installable_site_over_tls() {
        use crate::connect::{Records, Shared, lan, server};
        use std::{
            io::{Read, Write},
            net::{TcpListener, TcpStream},
        };
        let ip = Ipv4Addr::new(192, 168, 1, 7);
        let now = super::super::now() / 1000;
        let ca = Authority::create(ip, now).unwrap();
        let tls = ca.server(ip, now).unwrap();
        let mut roots = RootCertStore::empty();
        roots.add(ca.public.clone()).unwrap();
        let client = Arc::new(
            ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(roots)
                .with_no_client_auth(),
        );
        let state = Shared::default();
        {
            let mut s = state.lock().unwrap();
            s.run = "test".into();
            s.records = Some(Records {
                version: 1,
                origin: format!("https://{ip}:7451"),
                port: 7451,
                devices: vec![],
            });
        }
        let upstream = TcpListener::bind("127.0.0.1:0").unwrap();
        upstream.set_nonblocking(true).unwrap();
        let port = upstream.local_addr().unwrap().port();
        server::serve(upstream, "test".into(), state.clone());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        for (path, expected) in [
            ("/ready", "X-Ce-Instance: test"),
            ("/", "apple-touch-icon"),
            ("/manifest.webmanifest", "standalone"),
            ("/icons/192.png", "Content-Type: image/png"),
        ] {
            let tcp = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let (peer, _) = listener.accept().unwrap();
            peer.set_nonblocking(true).unwrap();
            let config = tls.clone();
            let shared = state.clone();
            let worker =
                std::thread::spawn(move || lan::tunnel(peer, port, config, shared, "test".into()));
            let conn =
                ClientConnection::new(client.clone(), ServerName::IpAddress(ip.into())).unwrap();
            let mut stream = rustls::StreamOwned::new(conn, tcp);
            write!(stream, "GET {path} HTTP/1.1\r\nHost: {ip}:7451\r\n\r\n").unwrap();
            let mut bytes = Vec::new();
            stream.read_to_end(&mut bytes).unwrap();
            worker.join().unwrap().unwrap();
            let response = String::from_utf8_lossy(&bytes);
            assert!(
                response.starts_with("HTTP/1.1 20") && response.contains(expected),
                "{path}: {:?}",
                response.lines().take(7).collect::<Vec<_>>()
            );
            assert!(response.contains("Cache-Control: no-store"));
        }
        state.lock().unwrap().stop();
    }

    #[test]
    fn ephemeral_authority_validates_ip_and_renews() {
        let ip = Ipv4Addr::new(192, 168, 1, 42);
        let now = super::super::now() / 1000;
        let authority = Authority::create(ip, now - RENEW_AFTER).unwrap();
        let original = authority.server(ip, now - RENEW_AFTER).unwrap();
        let restored = Authority::unpack(&authority.pack()).unwrap();
        let renewed = restored.server(ip, now).unwrap();
        handshake(authority.public.clone(), original, ip).unwrap();
        handshake(authority.public.clone(), renewed.clone(), ip).unwrap();
        let wrong = Ipv4Addr::new(192, 168, 1, 43);
        assert!(handshake(authority.public.clone(), renewed.clone(), wrong).is_err());
        assert!(authority.server(wrong, now).is_err());
        assert!(handshake(Authority::create(ip, now).unwrap().public, renewed, ip).is_err());
        assert!(authority.pack().len() <= 1024);
        assert!(Authority::unpack(&[0; 10]).is_err());
    }
}
