use super::*;
use rustls::{
    ServerConfig, ServerConnection,
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, pem::PemObject},
};
use std::{
    io::{self, Read, Write},
    net::Ipv4Addr,
    path::Path,
    thread,
    time::Duration,
};

fn eligible(ip: Ipv4Addr) -> bool {
    ip.is_private() && std::net::UdpSocket::bind((ip, 0)).is_ok()
}

pub(super) fn addresses() -> Vec<String> {
    #[cfg(windows)]
    let output = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "Get-NetAdapter -Physical | Where-Object Status -eq Up | ForEach-Object { Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -AddressState Preferred } | Select-Object -ExpandProperty IPAddress"])
            .creation_flags(0x08000000).output()
    };
    #[cfg(not(windows))]
    let output = std::process::Command::new("ifconfig").arg("-a").output();
    let Ok(data) = output else { return vec![] };
    let text = String::from_utf8_lossy(&data.stdout);
    let mut found = vec![];
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else { continue };
        let address = if first == "inet" {
            parts.next().unwrap_or("")
        } else {
            first
        };
        if let Ok(ip) = address.parse::<Ipv4Addr>() {
            if eligible(ip) && !found.contains(&ip.to_string()) {
                found.push(ip.to_string());
            }
        }
    }
    found
}

fn certificate(dir: &Path, ip: Ipv4Addr) -> Result<Arc<ServerConfig>, String> {
    let chain = CertificateDer::pem_file_iter(dir.join("connect.crt"))
        .map_err(|_| "Place connect.crt and connect.key in the Connect folder.")?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid PEM chain.")?;
    let leaf = chain.first().ok_or("Missing certificate.")?;
    webpki::EndEntityCert::try_from(leaf).map_err(|_| "Invalid server certificate.")?
        .verify_is_valid_for_subject_name(&ServerName::IpAddress(ip.into()))
        .map_err(|_| "The certificate must include the selected IP address as a subject alternative name.")?;
    let key = PrivateKeyDer::from_pem_file(dir.join("connect.key"))
        .map_err(|_| "Cannot load connect.key.")?;
    let provider = rustls::crypto::ring::default_provider();
    ServerConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .map_err(|_| "TLS unavailable.")?
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .map(Arc::new)
        .map_err(|_| "Certificate and key do not match.".into())
}

pub(super) struct Lan {
    listener: TcpListener,
    config: Arc<ServerConfig>,
    ip: Ipv4Addr,
    pub trust: Option<certificate::Trust>,
}
impl Lan {
    pub fn bind(
        dir: &Path,
        address: &str,
        port: u16,
        origin: &str,
        managed: bool,
    ) -> Result<Self, String> {
        let ip = address
            .parse::<Ipv4Addr>()
            .map_err(|_| "Choose a local IPv4 address.")?;
        if !eligible(ip) || origin != format!("https://{ip}:{port}") {
            return Err("Choose an active private interface and matching HTTPS address.".into());
        }
        let listener = TcpListener::bind((ip, port))
            .map_err(|_| "LAN port unavailable. Choose another port.")?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let (config, trust) = if managed {
            #[cfg(windows)]
            {
                let (tls, root) = certificate::provision(dir, ip)?;
                (tls, Some(root))
            }
            #[cfg(not(windows))]
            return Err("Use an existing PEM certificate on this platform.".into());
        } else {
            (certificate(dir, ip)?, None)
        };
        Ok(Self {
            listener,
            config,
            ip,
            trust,
        })
    }

    pub fn serve(mut self, port: u16, run: String, state: Shared) {
        thread::spawn(move || {
            let count = Arc::new(());
            let mut check = std::time::Instant::now();
            while state.lock().unwrap().run == run {
                if check.elapsed() >= Duration::from_secs(2) {
                    if !eligible(self.ip) {
                        break;
                    }
                    #[cfg(windows)]
                    if let Some(trust) = &self.trust
                        && now() / 1000 >= trust.issued + certificate::RENEW_AFTER
                    {
                        let Some(dir) = trust.path.parent() else {
                            break;
                        };
                        let Ok((config, next)) = certificate::provision(dir, self.ip) else {
                            break;
                        };
                        let mut current = state.lock().unwrap();
                        if current.run != run {
                            return;
                        }
                        // Never keep advertising an invitation for a changed trust anchor.
                        if next.root != trust.root {
                            current.offer = None;
                            current.pending = None;
                        }
                        current.trust = Some(next.clone());
                        self.trust = Some(next);
                        self.config = config;
                    }
                    check = std::time::Instant::now();
                }
                match self.listener.accept() {
                    Ok((socket, _)) => {
                        if Arc::strong_count(&count) >= 49 {
                            continue;
                        }
                        let (tls, guard, state, run) = (
                            self.config.clone(),
                            count.clone(),
                            state.clone(),
                            run.clone(),
                        );
                        thread::spawn(move || {
                            let _guard = guard;
                            let _ = tunnel(socket, port, tls, state, run);
                        });
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(40))
                    }
                    Err(_) => break,
                }
            }
            let mut s = state.lock().unwrap();
            if s.run == run {
                s.stop();
            }
        });
    }
}

// The existing HTTP/WebSocket handler uses cloned TCP streams. Only the loopback leg is plaintext.
pub(super) fn tunnel(
    mut socket: TcpStream,
    port: u16,
    tls: Arc<ServerConfig>,
    state: Shared,
    run: String,
) -> io::Result<()> {
    // Winsock can inherit nonblocking mode from the polling listener.
    socket.set_nonblocking(false)?;
    let mut session = ServerConnection::new(tls).map_err(io::Error::other)?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    session.complete_io(&mut socket)?;
    let mut local = TcpStream::connect(("127.0.0.1", port))?;
    local.set_write_timeout(Some(Duration::from_secs(5)))?;
    for stream in [&socket, &local] {
        stream.set_read_timeout(Some(Duration::from_millis(25)))?;
    }
    let mut buf = [0u8; 16384];
    let idle = |e: &io::Error| {
        matches!(
            e.kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        )
    };
    while state.lock().unwrap().run == run {
        while let Ok(n) = session.reader().read(&mut buf) {
            if n == 0 {
                return Ok(());
            }
            local.write_all(&buf[..n])?;
        }
        match session.read_tls(&mut socket) {
            Ok(0) => break,
            Ok(_) => {
                session.process_new_packets().map_err(io::Error::other)?;
            }
            Err(e) if idle(&e) => {}
            Err(e) => return Err(e),
        }
        match local.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                session.writer().write_all(&buf[..n])?;
            }
            Err(e) if idle(&e) => {}
            Err(e) => return Err(e),
        }
        while session.wants_write() {
            session.write_tls(&mut socket)?;
        }
    }
    session.send_close_notify();
    session.write_tls(&mut socket)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fail_closed_before_loading_identity() {
        for ip in ["0.0.0.0", "127.0.0.1", "203.0.113.1", "::"] {
            assert!(
                Lan::bind(
                    Path::new("."),
                    ip,
                    7451,
                    &format!("https://{ip}:7451"),
                    false
                )
                .is_err()
            );
        }
    }
}
