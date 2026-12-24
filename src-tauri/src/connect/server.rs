use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    io::{self, Read, Write},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

const HTML: &str = include_str!(concat!(env!("OUT_DIR"), "/direct/index.html"));
const JS: &str = include_str!(concat!(env!("OUT_DIR"), "/direct/mobile.js"));
const CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/direct/mobile.css"));

pub(super) fn serve(listener: TcpListener, run: String, state: Shared) {
    thread::spawn(move || {
        let count = Arc::new(AtomicUsize::new(0));
        while state.lock().unwrap().run == run {
            match listener.accept() {
                Ok((socket, _)) => {
                    if count.load(Ordering::Relaxed) >= 48 {
                        continue;
                    }
                    let (state, run, count) = (state.clone(), run.clone(), count.clone());
                    count.fetch_add(1, Ordering::Relaxed);
                    thread::spawn(move || {
                        let _ = handle(socket, state, &run);
                        count.fetch_sub(1, Ordering::Relaxed);
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(30))
                }
                Err(_) => {
                    let mut s = state.lock().unwrap();
                    if s.run == run {
                        s.stop()
                    }
                    break;
                }
            }
        }
    });
}
fn reply(
    mut socket: TcpStream,
    status: &str,
    mime: &str,
    body: impl AsRef<[u8]>,
    cookie: &str,
) -> io::Result<()> {
    let body = body.as_ref();
    let set = if cookie.is_empty() {
        String::new()
    } else {
        format!(
            "Set-Cookie: __Host-ce-device={cookie}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict\r\n"
        )
    };
    write!(
        socket,
        "HTTP/1.1 {status}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nContent-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss:\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n{set}\r\n",
        body.len()
    )?;
    socket.write_all(body)
}
fn handle(mut socket: TcpStream, state: Shared, run: &str) -> io::Result<()> {
    // The parent listener polls for shutdown. Accepted Windows sockets inherit
    // that mode, but the HTTP reader must wait for a complete request.
    socket.set_nonblocking(false)?;
    let timeout = Some(Duration::from_secs(8));
    socket.set_read_timeout(timeout)?;
    socket.set_write_timeout(timeout)?;
    let mut buf = [0; 16384];
    let mut size = 0;
    let offset = loop {
        let n = socket.read(&mut buf[size..])?;
        if n == 0 {
            return Ok(());
        }
        size += n;
        if let Some(i) = buf[..size].windows(4).position(|v| v == b"\r\n\r\n") {
            break i + 4;
        }
    };
    let mut headers = [httparse::EMPTY_HEADER; 48];
    let mut req = httparse::Request::new(&mut headers);
    if !matches!(req.parse(&buf[..offset]), Ok(httparse::Status::Complete(_))) {
        return Ok(());
    }
    let header = |name: &str| {
        req.headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(name))
            .and_then(|h| std::str::from_utf8(h.value).ok())
            .unwrap_or("")
    };
    let origin = {
        let s = state.lock().unwrap();
        if s.run != run {
            return Ok(());
        }
        s.records().origin.clone()
    };
    let deny = |socket| {
        reply(
            socket,
            "403 Forbidden",
            "text/plain",
            "Check your HTTPS address, proxy and pairing.",
            "",
        )
    };
    if !header("Host").eq_ignore_ascii_case(&origin[8..]) || !header("Transfer-Encoding").is_empty()
    {
        return deny(socket);
    }
    let path = req.path.unwrap_or("");
    if req.method == Some("GET") {
        match path {
            "/ready" => {
                return write!(
                    socket,
                    "HTTP/1.1 204 No Content\r\nConnection: close\r\nCache-Control: no-store\r\nX-Ce-Instance: {run}\r\n\r\n"
                );
            }
            "/" => return reply(socket, "200 OK", "text/html; charset=utf-8", HTML, ""),
            "/mobile.js" => return reply(socket, "200 OK", "text/javascript", JS, ""),
            "/mobile.css" => return reply(socket, "200 OK", "text/css", CSS, ""),
            "/manifest.webmanifest" => {
                return reply(
                    socket,
                    "200 OK",
                    "application/manifest+json",
                    include_bytes!("../../../companion/public/manifest.webmanifest"),
                    "",
                );
            }
            "/icons/apple.png" => {
                return reply(
                    socket,
                    "200 OK",
                    "image/png",
                    include_bytes!("../../../companion/public/icons/apple.png"),
                    "",
                );
            }
            "/icons/192.png" => {
                return reply(
                    socket,
                    "200 OK",
                    "image/png",
                    include_bytes!("../../../companion/public/icons/192.png"),
                    "",
                );
            }
            "/icons/512.png" => {
                return reply(
                    socket,
                    "200 OK",
                    "image/png",
                    include_bytes!("../../../companion/public/icons/512.png"),
                    "",
                );
            }
            _ => {}
        }
    }
    if header("Origin") != origin {
        return deny(socket);
    }
    let token = header("Cookie")
        .split(';')
        .find_map(|s| s.trim().strip_prefix("__Host-ce-device="))
        .unwrap_or("");
    if req.method == Some("GET")
        && path == "/socket"
        && header("Upgrade").eq_ignore_ascii_case("websocket")
        && header("Sec-WebSocket-Version") == "13"
        && size == offset
    {
        let key = header("Sec-WebSocket-Key");
        if !STANDARD.decode(key).is_ok_and(|v| v.len() == 16) {
            return deny(socket);
        }
        return websocket(socket, state, run, key, token);
    }
    if req.method != Some("POST") || header("Content-Type") != "application/json" {
        return deny(socket);
    }
    let Ok(len) = header("Content-Length").parse::<usize>() else {
        return deny(socket);
    };
    if len > 1024 || size - offset > len {
        return deny(socket);
    }
    let mut bytes = buf[offset..size].to_vec();
    bytes.resize(len, 0);
    socket.read_exact(&mut bytes[size - offset..])?;
    let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
        return deny(socket);
    };
    let mut s = state.lock().unwrap();
    if s.run != run {
        return Ok(());
    }
    let mut cookie = String::new();
    let result = match path {
        "/pair" => {
            let value = body["code"].as_str().unwrap_or("");
            let name = body["name"].as_str().unwrap_or("");
            if let Some(p) = s.offer.as_mut().and_then(|o| o.redeem(value, name)) {
                let result = json!({"ticket":p.ticket,"match":&p.id[..6]});
                s.pending = Some(p);
                s.offer = None;
                Some(result)
            } else {
                None
            }
        }
        "/claim" => {
            match s
                .pending
                .as_ref()
                .filter(|p| body["ticket"] == p.ticket && p.expires > now())
            {
                Some(p) if !p.approved => Some(json!({"waiting":true})),
                Some(p) => {
                    let mut next = s.records().clone();
                    cookie = format!("{}{}", id(), id());
                    next.devices.push(Device {
                        id: p.id.clone(),
                        name: p.name.clone(),
                        last_seen: now(),
                        verifier: devices::digest(&cookie),
                    });
                    s.pending = None;
                    s.commit(next).ok().map(|_| json!({"ok":true}))
                }
                None => None,
            }
        }
        "/session" => Some(json!({"paired":s.records().identify(token).is_some()})),
        "/forget" => {
            let device = s.records().identify(token).map(|d| d.id.clone());
            device
                .and_then(|id| s.act("revoke", &json!({"id":id})).ok())
                .map(|_| json!({"ok":true}))
        }
        _ => None,
    };
    drop(s);
    match result {
        Some(data) => reply(
            socket,
            "200 OK",
            "application/json",
            &data.to_string(),
            &cookie,
        ),
        None => deny(socket),
    }
}

// Browser clients send small commands. Only text messages and control frames are accepted.
fn read_frame(stream: &mut TcpStream) -> io::Result<(u8, Vec<u8>)> {
    let mut head = [0; 2];
    stream.read_exact(&mut head)?;
    let mut len = (head[1] & 127) as usize;
    let opcode = head[0] & 15;
    if head[0] & 0xf0 != 0x80
        || head[1] & 128 == 0
        || !matches!(opcode, 1 | 8 | 9 | 10)
        || (opcode >= 8 && len > 125)
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if len == 126 {
        let mut n = [0; 2];
        stream.read_exact(&mut n)?;
        len = u16::from_be_bytes(n) as usize
    } else if len == 127 {
        let mut n = [0; 8];
        stream.read_exact(&mut n)?;
        len = usize::try_from(u64::from_be_bytes(n)).unwrap_or(usize::MAX)
    }
    if len > 256_000 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut mask = [0; 4];
    stream.read_exact(&mut mask)?;
    let mut bytes = vec![0; len];
    stream.read_exact(&mut bytes)?;
    for (i, b) in bytes.iter_mut().enumerate() {
        *b ^= mask[i % 4]
    }
    Ok((opcode, bytes))
}
fn frame(stream: &mut TcpStream, op: u8, bytes: &[u8]) -> io::Result<()> {
    stream.write_all(&[128 | op])?;
    match bytes.len() {
        n @ 0..=125 => stream.write_all(&[n as u8])?,
        n @ 126..=65535 => {
            stream.write_all(&[126])?;
            stream.write_all(&(n as u16).to_be_bytes())?
        }
        n => {
            stream.write_all(&[127])?;
            stream.write_all(&(n as u64).to_be_bytes())?
        }
    }
    stream.write_all(bytes)
}
fn websocket(
    mut socket: TcpStream,
    state: Shared,
    run: &str,
    key: &str,
    token: &str,
) -> io::Result<()> {
    use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, digest};
    let (send, rx) = mpsc::sync_channel::<String>(4);
    let session = id();
    let device = {
        let mut s = state.lock().unwrap();
        if s.run != run {
            return Ok(());
        }
        let mut next = s.records().clone();
        let Some(device) = next.identify(token).map(|d| d.id.clone()) else {
            drop(s);
            return reply(socket, "401 Unauthorized", "text/plain", "Pair again.", "");
        };
        next.devices
            .iter_mut()
            .find(|d| d.id == device)
            .unwrap()
            .last_seen = now();
        s.commit(next).map_err(io::Error::other)?;
        s.disconnect(&device);
        s.peers.insert(
            session.clone(),
            Peer {
                device: device.clone(),
                socket: socket.try_clone()?,
                send,
            },
        );
        device
    };
    let result = (|| -> io::Result<()> {
        let input = format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
        let accept = STANDARD.encode(digest(&SHA1_FOR_LEGACY_USE_ONLY, input.as_bytes()));
        write!(
            socket,
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        )?;
        frame(
            &mut socket,
            1,
            json!({"type":"ready","device":device})
                .to_string()
                .as_bytes(),
        )?;
        socket.set_read_timeout(Some(Duration::from_secs(1)))?;
        let writer = Arc::new(Mutex::new(socket.try_clone()?));
        let output = writer.clone();
        thread::spawn(move || {
            loop {
                let result = match rx.recv_timeout(Duration::from_secs(12)) {
                    Ok(msg) if msg == r#"{"type":"pause"}"# => {
                        let mut stream = output.lock().unwrap();
                        let _ = frame(&mut stream, 1, msg.as_bytes());
                        let _ = stream.shutdown(Shutdown::Both);
                        break;
                    }
                    Ok(msg) => frame(&mut output.lock().unwrap(), 1, msg.as_bytes()),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        frame(&mut output.lock().unwrap(), 9, b"")
                    }
                    Err(_) => break,
                };
                if result.is_err() {
                    let _ = output.lock().unwrap().shutdown(Shutdown::Both);
                    break;
                }
            }
        });
        // On Windows, shutdown on a cloned handle can leave an outstanding
        // receive pending. Check ownership before reading the next frame.
        let mut last_input = std::time::Instant::now();
        loop {
            match socket.peek(&mut [0]) {
                Ok(0) => break,
                Ok(_) => last_input = std::time::Instant::now(),
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                    ) =>
                {
                    if last_input.elapsed() > Duration::from_secs(45)
                        || !state.lock().unwrap().peers.contains_key(&session)
                    {
                        break;
                    }
                    continue;
                }
                Err(e) => return Err(e),
            }
            socket.set_read_timeout(Some(Duration::from_secs(8)))?;
            let (op, bytes) = read_frame(&mut socket)?;
            socket.set_read_timeout(Some(Duration::from_secs(1)))?;
            match op {
                8 => {
                    frame(&mut writer.lock().unwrap(), 8, b"")?;
                    break;
                }
                9 => frame(&mut writer.lock().unwrap(), 10, &bytes)?,
                10 => {}
                _ => {
                    let Ok(mut data) = serde_json::from_slice::<Value>(&bytes) else {
                        break;
                    };
                    if data["type"] != "command"
                        || !["id", "thread"].iter().all(|k| {
                            data[*k]
                                .as_str()
                                .is_some_and(|v| uuid::Uuid::parse_str(v).is_ok())
                        })
                    {
                        break;
                    }
                    let mut s = state.lock().unwrap();
                    if !s.peers.contains_key(&session) || s.commands.len() >= 32 {
                        break;
                    }
                    s.commands.push_back(json!({"session":session,"id":data["id"],"thread":data["thread"],"value":data["value"].take()}));
                }
            }
        }
        Ok(())
    })();
    state.lock().unwrap().peers.remove(&session);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn post(state: &Shared, origin: &str, path: &str, data: Value) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (socket, _) = listener.accept().unwrap();
        let body = data.to_string();
        write!(client,"POST /{path} HTTP/1.1\r\nHost: phone.test\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        handle(socket, state.clone(), "test").unwrap();
        let mut reply = String::new();
        client.read_to_string(&mut reply).unwrap();
        reply
    }
    #[test]
    fn websocket_round_trip_and_revocation() {
        use std::io::{BufRead, BufReader};
        let dir = tempfile::tempdir().unwrap();
        let state = Shared::default();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let (socket, _) = listener.accept().unwrap();
        let mut data = Records::load(&dir.path().join("devices.json")).unwrap();
        data.origin = "https://phone.test".into();
        data.devices.push(Device {
            id: "phone".into(),
            name: "Fixture".into(),
            last_seen: 0,
            verifier: devices::digest("fixture"),
        });
        {
            let mut s = state.lock().unwrap();
            s.path = dir.path().join("devices.json");
            s.records = Some(data);
            s.run = "test".into();
        }
        let shared = state.clone();
        let server = thread::spawn(move || handle(socket, shared, "test"));
        write!(client,"GET /socket HTTP/1.1\r\nHost: phone.test\r\nOrigin: https://phone.test\r\nCookie: __Host-ce-device=fixture\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").unwrap();
        let mut input = BufReader::new(client.try_clone().unwrap());
        let headers = (&mut input)
            .lines()
            .map(Result::unwrap)
            .take_while(|line| !line.is_empty())
            .collect::<Vec<_>>();
        assert!(headers[0].contains("101"));
        assert!(
            headers
                .iter()
                .any(|line| line.ends_with("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="))
        );
        fn receive(input: &mut impl Read) -> Value {
            let mut head = [0; 2];
            input.read_exact(&mut head).unwrap();
            assert_eq!(head[0], 129);
            let mut bytes = vec![0; head[1] as usize];
            input.read_exact(&mut bytes).unwrap();
            serde_json::from_slice(&bytes).unwrap()
        }
        assert_eq!(receive(&mut input)["type"], "ready");
        let command = json!({"type":"command","id":id(),"thread":id(),"value":"hello"}).to_string();
        let mut bytes = vec![129, 254];
        bytes.extend((command.len() as u16).to_be_bytes());
        bytes.extend([7; 4]);
        bytes.extend(command.bytes().map(|b| b ^ 7));
        client.write_all(&bytes).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        let request = loop {
            let batch = state
                .lock()
                .unwrap()
                .act("poll", &json!({"run":"test"}))
                .unwrap();
            if let Some(item) = batch["commands"].get(0) {
                break item.clone();
            }
            assert!(std::time::Instant::now() < deadline);
            thread::yield_now();
        };
        assert_eq!(request["value"], "hello");
        state
            .lock()
            .unwrap()
            .act(
                "send",
                &json!({"run":"test","id":request["session"],"message":{"type":"ack"}}),
            )
            .unwrap();
        assert_eq!(receive(&mut input)["type"], "ack");
        state
            .lock()
            .unwrap()
            .act("revoke", &json!({"id":"phone"}))
            .unwrap();
        match input.read(&mut [0]) {
            Ok(0) => {}
            Err(e) if e.kind() == io::ErrorKind::ConnectionReset => {}
            other => panic!("revoked connection still open: {other:?}"),
        }
        let _ = server.join().unwrap();
        assert!(state.lock().unwrap().peers.is_empty());
    }
    #[test]
    fn origin_approval_claim_and_replay() {
        let dir = tempfile::tempdir().unwrap();
        let origin = "https://phone.test";
        let state = Shared::default();
        let offer = {
            let mut s = state.lock().unwrap();
            s.path = dir.path().join("devices.json");
            let mut data = Records::load(&s.path).unwrap();
            data.origin = origin.into();
            s.records = Some(data);
            s.run = "test".into();
            s.act("invite", &json!({"run":"test"})).unwrap()
        };
        let data = json!({"code":offer["offer"]["code"],"name":"Fixture"});
        assert!(post(&state, "https://other.test", "pair", data.clone()).contains("403 Forbidden"));
        let response = post(&state, origin, "pair", data.clone());
        assert!(!response.contains("Set-Cookie"));
        let claim: Value =
            serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert!(post(&state, origin, "pair", data).contains("403 Forbidden"));
        assert!(post(&state, origin, "claim", claim.clone()).contains("waiting"));
        {
            let mut s = state.lock().unwrap();
            let id = s.view()["pending"]["id"].clone();
            assert!(
                s.act("approve", &json!({"run":"test","id":"wrong"}))
                    .is_err()
            );
            s.act("approve", &json!({"run":"test","id":id})).unwrap();
        }
        assert!(
            post(&state, origin, "claim", claim.clone())
                .contains("HttpOnly; Secure; SameSite=Strict")
        );
        assert!(post(&state, origin, "claim", claim).contains("403 Forbidden"));
        assert_eq!(state.lock().unwrap().records().devices.len(), 1);
    }
}
