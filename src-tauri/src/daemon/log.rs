//! Numbered events. A window that was away continues from the last number it saw.
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// The most that is kept per chat. The saved chat has the rest.
const KEEP_BYTES: usize = 32 * 1024 * 1024;
/// A window this far behind is disconnected. It reconnects and continues where it stopped.
const BEHIND_BYTES: usize = 64 * 1024 * 1024;

/// Lines waiting to be written to one connection.
#[derive(Clone)]
pub struct Outbox {
    lines: Sender<Arc<str>>,
    waiting: Arc<AtomicUsize>,
    closed: Arc<AtomicBool>,
}

impl Outbox {
    pub fn new() -> (Self, Receiver<Arc<str>>) {
        let (lines, receiver) = channel();
        (Self { lines, waiting: Arc::default(), closed: Arc::default() }, receiver)
    }

    pub fn send(&self, line: Arc<str>) -> bool {
        self.waiting.fetch_add(line.len(), Ordering::Relaxed);
        !self.closed() && self.lines.send(line).is_ok()
    }

    pub fn written(&self, bytes: usize) {
        self.waiting.fetch_sub(bytes, Ordering::Relaxed);
    }

    pub fn same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.waiting, &other.waiting)
    }

    /// Set when the reader fell too far behind, so the writer hangs up.
    pub fn closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }
}

struct Entry {
    seq: u64,
    line: Arc<str>,
}

#[derive(Default)]
struct Kept {
    entries: VecDeque<Entry>,
    bytes: usize,
    /// The newest event that is gone.
    dropped: u64,
    finished: Option<Instant>,
}

impl Kept {
    fn drop_oldest(&mut self) {
        if let Some(entry) = self.entries.pop_front() {
            self.bytes -= entry.line.len();
            self.dropped = entry.seq;
        }
    }
}

#[derive(Default)]
struct State {
    activity: super::keep_awake::Activity,
    last: u64,
    chats: HashMap<String, Kept>,
    readers: Vec<Outbox>,
}

#[derive(Default)]
pub struct Log(Mutex<State>);

impl Log {
    pub fn activity<T>(&self, f: impl FnOnce(&mut super::keep_awake::Activity) -> T) -> T {
        f(&mut self.state().activity)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Forgets the chat's earlier turns. They are saved.
    pub fn begin(&self, chat: &str) {
        let mut state = self.state();
        let kept = state.chats.entry(chat.to_owned()).or_default();
        while !kept.entries.is_empty() {
            kept.drop_oldest();
        }
        kept.finished = None;
    }

    pub fn finish(&self, chat: &str) {
        if let Some(kept) = self.state().chats.get_mut(chat) {
            kept.finished = Some(Instant::now());
        }
    }

    pub fn publish(&self, chat: &str, turn: &str, kind: &str, data: Value) {
        let mut state = self.state();
        state.activity.event(chat, kind, Instant::now());
        state.last += 1;
        let seq = state.last;
        let line: Arc<str> = json!({"seq": seq, "chat": chat, "turn": turn, "event": kind, "data": data}).to_string().into();
        // Numbering, keeping and sending happen under one lock. Two events cannot swap places.
        state.readers.retain(|reader| {
            if reader.waiting.load(Ordering::Relaxed) > BEHIND_BYTES {
                reader.closed.store(true, Ordering::Relaxed);
            }
            reader.send(line.clone())
        });
        let kept = state.chats.entry(chat.to_owned()).or_default();
        kept.bytes += line.len();
        kept.entries.push_back(Entry { seq, line });
        while kept.bytes > KEEP_BYTES && kept.entries.len() > 1 {
            kept.drop_oldest();
        }
    }

    /// Sends `reply`, then everything after `after`, then every new event, with nothing in between.
    /// The reply lists the chats whose events are no longer complete. The window reloads those.
    pub fn subscribe(&self, reader: &Outbox, after: u64, reply: impl FnOnce(u64, Vec<&str>) -> Value) {
        let mut state = self.state();
        let mut reset: Vec<&str> = state.chats.iter().filter(|(_, kept)| kept.dropped > after).map(|(chat, _)| chat.as_str()).collect();
        reset.sort_unstable();
        reader.send(reply(state.last, reset).to_string().into());
        let mut missed: Vec<&Entry> = state.chats.values().flat_map(|kept| &kept.entries).filter(|entry| entry.seq > after).collect();
        missed.sort_unstable_by_key(|entry| entry.seq);
        for entry in missed {
            reader.send(entry.line.clone());
        }
        state.readers.retain(|known| !known.same(reader));
        state.readers.push(reader.clone());
    }

    pub fn unsubscribe(&self, reader: &Outbox) {
        self.state().readers.retain(|known| !known.same(reader));
    }

    /// Frees the events of turns that ended a while ago.
    pub fn trim(&self, age: Duration) {
        for kept in self.state().chats.values_mut().filter(|kept| kept.finished.is_some_and(|at| at.elapsed() > age)) {
            while !kept.entries.is_empty() {
                kept.drop_oldest();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(lines: &Receiver<Arc<str>>) -> Vec<Value> {
        lines.try_iter().map(|line| serde_json::from_str(&line).unwrap()).collect()
    }
    fn numbers(events: &[Value]) -> Vec<u64> {
        events.iter().filter_map(|event| event["seq"].as_u64()).collect()
    }

    #[test]
    fn a_returning_reader_sees_every_event_once_and_in_order() {
        let log = Arc::new(Log::default());
        let writers: Vec<_> = (0..4).map(|chat| {
            let log = log.clone();
            std::thread::spawn(move || for n in 0..500 {
                log.publish(&format!("chat-{chat}"), "t", "update", json!(n));
            })
        }).collect();
        // Reconnects over and over while four chats write.
        let mut seen = Vec::new();
        let mut running = true;
        while running {
            running = writers.iter().any(|writer| !writer.is_finished());
            let (outbox, lines) = Outbox::new();
            log.subscribe(&outbox, seen.last().copied().unwrap_or(0), |last, reset| json!({"last": last, "reset": reset}));
            std::thread::yield_now();
            log.unsubscribe(&outbox);
            seen.extend(numbers(&read(&lines)));
        }
        assert_eq!(seen, (1..=2000).collect::<Vec<u64>>());
    }

    #[test]
    fn a_reader_learns_which_chats_it_must_reload() {
        let log = Log::default();
        log.publish("a", "1", "update", json!(1));
        log.publish("b", "1", "update", json!(2));
        log.begin("a");
        log.publish("a", "2", "update", json!(3));
        let missing = |after: u64| {
            let (outbox, lines) = Outbox::new();
            log.subscribe(&outbox, after, |_, reset| json!({"reset": reset}));
            let events = read(&lines);
            (events[0]["reset"].clone(), numbers(&events))
        };
        assert_eq!(missing(0), (json!(["a"]), vec![2, 3]));
        assert_eq!(missing(1), (json!([]), vec![2, 3]));
        assert_eq!(missing(3), (json!([]), vec![]));
        log.finish("b");
        log.trim(Duration::ZERO);
        assert_eq!(missing(1), (json!(["b"]), vec![3]));
    }

    #[test]
    fn a_stuck_reader_is_dropped_without_blocking_the_turn() {
        let log = Log::default();
        let (outbox, _lines) = Outbox::new();
        log.subscribe(&outbox, 0, |_, _| json!({}));
        let text = "x".repeat(8 * 1024 * 1024);
        for _ in 0..12 {
            log.publish("a", "1", "update", json!(text));
        }
        assert!(outbox.closed());
        assert!(log.state().readers.is_empty());
        assert!(log.state().chats["a"].bytes <= KEEP_BYTES);
    }
}
