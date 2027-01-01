//! One outbound WebSocket to the relay. It carries frames and reconnects, and knows nothing about
//! who is allowed to do what.
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};

const FRAME: usize = 2_100_000;
const BACKLOG: usize = 4 * FRAME;
/// The relay disconnects a socket that sends more than 100 frames within a second.
const FRAMES_PER_SECOND: u32 = 80;
/// The relay sends a heartbeat every ten seconds.
const SILENCE: Duration = Duration::from_secs(35);

/// Why a connection ended, by the relay's close codes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum End {
    /// The network, the relay or the other computer went away. Try again.
    Lost,
    HostOffline,
    Unregistered,
    Refused,
    Paused,
    Duplicate,
}

impl End {
    fn from(code: u16) -> Self {
        match code {
            4004 => Self::HostOffline,
            4401 => Self::Unregistered,
            4403 | 1008 => Self::Refused,
            4408 => Self::Paused,
            4409 => Self::Duplicate,
            _ => Self::Lost,
        }
    }
}

/// Sends frames on one connection. A clone outlives the connection harmlessly.
#[derive(Clone)]
pub struct Sender {
    frames: mpsc::UnboundedSender<Option<String>>,
    waiting: Arc<AtomicUsize>,
}

impl Sender {
    pub fn send(&self, frame: &Value) -> Result<(), String> {
        const BUSY: &str = "Connection busy. Retry in a moment.";
        let text = frame.to_string();
        let size = text.len();
        if size > FRAME || self.waiting.fetch_add(size, Ordering::SeqCst) > BACKLOG {
            self.close();
            return Err(BUSY.into());
        }
        self.frames.send(Some(text)).map_err(|_| BUSY.into())
    }

    pub fn close(&self) {
        let _ = self.frames.send(None);
    }
}

pub trait Session: Send + Sync + 'static {
    fn frame(&self, sender: &Sender, frame: Value);
    /// The connection is gone. Returns false when it must not be opened again.
    fn ended(&self, end: End, attempt: u32) -> bool;
}

/// Stops the connection when it is dropped.
pub struct Handle(watch::Sender<bool>);

impl Handle {
    pub fn stop(&self) {
        let _ = self.0.send(true);
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A dedicated origin over TLS. Debug builds may also use a relay on this computer.
pub fn origin(text: &str) -> Result<String, String> {
    let text = text.trim().trim_end_matches('/');
    let local = cfg!(debug_assertions) && text.starts_with("http://127.0.0.1:");
    url::Url::parse(text).ok()
        .filter(|url| (url.scheme() == "https" || local) && url.origin().ascii_serialization() == text)
        .map(|_| text.to_owned())
        .ok_or_else(|| "Enter your relay's HTTPS address, such as https://relay.example.com.".into())
}

pub fn open(origin: &str, session: Arc<dyn Session>) -> Handle {
    let (stop, mut stopped) = watch::channel(false);
    let address = origin.replacen("http", "ws", 1) + "/api/v3/relay";
    super::runtime().spawn(async move {
        let mut attempt = 0;
        while !*stopped.borrow() {
            let started = Instant::now();
            let end = tokio::select! {
                end = connect(&address, &session) => end,
                _ = stopped.changed() => return,
            };
            // A connection that held for a while starts a new series of attempts.
            attempt = if started.elapsed() > Duration::from_secs(20) { 0 } else { attempt + 1 };
            if !session.ended(end, attempt) {
                return;
            }
            let wait = Duration::from_millis(500 * (1 << attempt.min(5))).min(Duration::from_secs(15));
            tokio::select! {
                () = tokio::time::sleep(wait) => {}
                _ = stopped.changed() => return,
            }
        }
    });
    Handle(stop)
}

async fn connect(address: &str, session: &Arc<dyn Session>) -> End {
    let config = WebSocketConfig::default().max_message_size(Some(FRAME)).max_frame_size(Some(FRAME));
    let dial = tokio_tungstenite::connect_async_with_config(address, Some(config), true);
    let Ok(Ok((socket, _))) = tokio::time::timeout(Duration::from_secs(20), dial).await else { return End::Lost };
    let (mut output, mut input) = socket.split();
    let (frames, mut queue) = mpsc::unbounded_channel::<Option<String>>();
    let waiting = Arc::new(AtomicUsize::new(0));
    let sender = Sender { frames, waiting: waiting.clone() };
    let write = async {
        let (mut second, mut sent) = (Instant::now(), 0);
        while let Some(Some(text)) = queue.recv().await {
            if second.elapsed() >= Duration::from_millis(1100) {
                (second, sent) = (Instant::now(), 0);
            } else if sent >= FRAMES_PER_SECOND {
                tokio::time::sleep(Duration::from_millis(1100) - second.elapsed().min(Duration::from_millis(1100))).await;
                (second, sent) = (Instant::now(), 0);
            }
            sent += 1;
            let size = text.len();
            if output.send(Message::text(text)).await.is_err() {
                break;
            }
            waiting.fetch_sub(size, Ordering::SeqCst);
        }
        let _ = output.close().await;
        End::Lost
    };
    let read = async {
        loop {
            let Ok(Some(Ok(message))) = tokio::time::timeout(SILENCE, input.next()).await else { return End::Lost };
            match message {
                Message::Text(text) => match serde_json::from_str(&text) {
                    Ok(frame) => session.frame(&sender, frame),
                    Err(_) => return End::Lost,
                },
                Message::Close(Some(CloseFrame { code, .. })) => return End::from(code.into()),
                Message::Close(None) | Message::Binary(_) => return End::Lost,
                _ => {}
            }
        }
    };
    tokio::select! { end = write => end, end = read => end }
}

/// Tells the other side why it was disconnected.
pub fn close_peer(sender: &Sender, kind: &str, sid: &str) {
    let _ = sender.send(&json!({"type": kind, "to": sid}));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_are_dedicated_https_hosts() {
        assert_eq!(origin(" https://relay.example/ ").unwrap(), "https://relay.example");
        for bad in ["http://relay.example", "https://relay.example/path", "https://user@relay.example", "relay.example", ""] {
            assert!(origin(bad).is_err(), "{bad}");
        }
    }
}
