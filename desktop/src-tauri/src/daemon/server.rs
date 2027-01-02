//! The daemon's side: connections, chats and its own lifetime.
use super::driver::*;
use super::log::{Log, Outbox};
use super::process::Group;
use super::transport::{Listener, Stream, address};
use super::turn::{Control, Finished, Status, Turn, failed};
use super::{Hello, PROTOCOL, read_frame};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufReader, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// A prompt can carry several images.
const CONTROL_FRAME: u64 = 256 * 1024 * 1024;
const TOOL_FRAME: u64 = 1024 * 1024;
const ANSWER_WAIT: Duration = Duration::from_secs(20);
const EVENTS_KEPT: Duration = Duration::from_secs(60 * 60);
/// How long a temporary turn goes on without a window. Only a window can use its result.
const TEMPORARY_ALONE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
pub struct Limits {
    /// How long an unused provider process stays open.
    pub idle_agent: Duration,
    /// How long the daemon stays after the last window left and the last turn ended.
    pub idle_daemon: Duration,
}

struct Active {
    turn: String,
    provider: String,
    cwd: String,
    temporary: bool,
    control: Sender<Control>,
}

struct Idle {
    driver: Box<dyn Driver>,
    since: Instant,
}

#[derive(Default)]
struct Chats {
    active: HashMap<String, Active>,
    remote_hosts: usize,
    idle: HashMap<String, Idle>,
    /// What each chat's own tools present to prove where they belong.
    tokens: HashMap<String, String>,
    /// Turns that already ran. A repeated request must never run one twice.
    seen: std::collections::HashSet<String>,
    /// Temporary chats that already had a turn. Nothing can bring back what they said.
    temporary: std::collections::HashSet<String>,
    closing: bool,
}

struct Daemon {
    host: Arc<dyn Host>,
    hello: Hello,
    tools: String,
    group: Group,
    log: Log,
    chats: Mutex<Chats>,
    windows: Mutex<Vec<(Outbox, Stream)>>,
    limits: Limits,
    quiet_since: Mutex<Instant>,
    alone_since: Mutex<Option<Instant>>,
    quit: AtomicBool,
}

pub fn serve(home: PathBuf, build: String, host: Arc<dyn Host>, limits: Limits) -> Result<(), String> {
    let control_address = address(&home, "control");
    let mut control = match Listener::bind(&control_address) {
        Ok(listener) => listener,
        Err(error) => {
            // Only treat bind failure as benign when another healthy daemon actually owns the pipe.
            if super::client::Client::connect(&home, |_| {}).is_ok() {
                return Ok(());
            }
            return Err(format!("Could not bind daemon control pipe ({control_address}): {error}"));
        }
    };
    let tools_address = address(&home, "tools");
    let mut tools = Listener::bind(&tools_address).map_err(|error| format!("Could not open the tool connection: {error}"))?;
    // After this line, everything the daemon starts ends with it.
    let group = Group::enclose()?;
    let hello = Hello {
        protocol: PROTOCOL, connect_protocol: host.connect_protocol(),
        build, pid: std::process::id(), epoch: uuid::Uuid::new_v4().to_string(),
    };
    super::write_state(&home, &hello)?;
    let _ = std::fs::remove_file(home.join("daemon-error.txt"));
    host.recover();
    let daemon = Arc::new(Daemon {
        host, hello, group, limits, tools: tools_address,
        log: Log::default(), chats: Mutex::default(), windows: Mutex::default(),
        quiet_since: Mutex::new(Instant::now()), alone_since: Mutex::default(), quit: AtomicBool::new(false),
    });
    let accepting = daemon.clone();
    std::thread::spawn(move || loop {
        match control.accept() {
            Ok(stream) => {
                let daemon = accepting.clone();
                std::thread::spawn(move || daemon.connection(stream));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    });
    let accepting = daemon.clone();
    std::thread::spawn(move || loop {
        match tools.accept() {
            Ok(stream) => {
                let daemon = accepting.clone();
                std::thread::spawn(move || daemon.tool(stream));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    });
    daemon.host.serving();
    let tray = if std::env::var_os("CE_ADE_HEADLESS").is_some() { None } else { super::tray::attach() };
    let mut sleep = super::keep_awake::Inhibitor::default();
    let mut ticked = Instant::now();
    while !daemon.quit.load(Ordering::SeqCst) {
        if tray.as_ref().is_some_and(super::tray::Tray::kill_requested) {
            daemon.force_stop();
        }
        if ticked.elapsed() >= Duration::from_millis(250) {
            daemon.tick(&mut sleep);
            ticked = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(tray);
    super::remove_state(&home, &daemon.hello);
    // Give the last replies time to leave.
    std::thread::sleep(Duration::from_millis(100));
    Ok(())
}

const ENDED: &str = "The agent's temporary session ended.";

fn text(message: &Value, key: &str) -> Result<String, String> {
    message[key].as_str().filter(|text| !text.is_empty()).map(str::to_owned).ok_or_else(|| format!("The request has no {key}."))
}

impl Daemon {
    fn chats(&self) -> MutexGuard<'_, Chats> {
        self.chats.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn windows(&self) -> MutexGuard<'_, Vec<(Outbox, Stream)>> {
        self.windows.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn tick(&self, sleep: &mut super::keep_awake::Inhibitor) {
        let desired = self.log.activity(|activity| activity.desired(Instant::now()));
        let status = sleep.update(desired);
        self.log.activity(|activity| activity.status = status);
        // A window that stopped reading holds its writer. Hang up, and it reconnects.
        self.windows().iter().filter(|(outbox, _)| outbox.closed()).for_each(|(_, stream)| stream.close());
        self.log.trim(EVENTS_KEPT);
        let mut ended = Vec::new();
        let mut chats = self.chats();
        let old: Vec<String> = chats.idle.iter_mut()
            .filter_map(|(chat, idle)| (idle.since.elapsed() >= self.limits.idle_agent || !idle.driver.alive()).then(|| chat.clone()))
            .collect();
        ended.extend(old.iter().filter_map(|chat| chats.idle.remove(chat)));
        old.iter().for_each(|chat| drop(chats.tokens.remove(chat)));
        // Remote access has a connection of its own. The test desktops lose their relay with the
        // task that started them, so there it must not keep a daemon behind.
        let hosting = if crate::dev_pair::role().is_some() { chats.remote_hosts } else { 0 };
        let alone = self.windows().len() <= hosting;
        {
            let mut since = self.alone_since.lock().unwrap_or_else(|e| e.into_inner());
            *since = since.filter(|_| alone).or(alone.then(Instant::now));
            if since.is_some_and(|since| since.elapsed() >= TEMPORARY_ALONE) {
                chats.active.values().filter(|active| active.temporary).for_each(|active| drop(active.control.send(Control::Stop)));
            }
        }
        let mut quiet_since = self.quiet_since.lock().unwrap_or_else(|e| e.into_inner());
        if !chats.active.is_empty() || !alone {
            *quiet_since = Instant::now();
        } else if quiet_since.elapsed() >= self.limits.idle_daemon
            && status != super::keep_awake::Status::Delay {
            // Under the same lock as a new prompt, so none can start in between.
            chats.closing = true;
            self.quit.store(true, Ordering::SeqCst);
        }
        drop((quiet_since, chats));
        // Ending a process can take a moment. Do it without holding up the chats.
        drop(ended);
    }

    /// Ends every turn and then the daemon. The tray uses this when the window cannot.
    fn force_stop(self: &Arc<Self>) {
        let mut chats = self.chats();
        if chats.closing {
            return;
        }
        chats.closing = true;
        let running: Vec<Sender<Control>> = chats.active.values().map(|active| active.control.clone()).collect();
        drop(chats);
        for control in &running {
            let _ = control.send(Control::Stop);
        }
        let daemon = self.clone();
        std::thread::spawn(move || {
            // Each turn saves its chat as it ends.
            let end = Instant::now() + Duration::from_secs(20);
            while !daemon.chats().active.is_empty() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            daemon.quit.store(true, Ordering::SeqCst);
        });
    }

    fn connection(self: Arc<Self>, stream: Stream) {
        let (Ok(input), Ok(mut output), Ok(kept)) = (stream.try_clone(), stream.try_clone(), stream.try_clone()) else { return };
        // An agent runs as the same user, so the pipe's own access list cannot tell it apart.
        // The daemon also uses its own pipe, for the devices that are connected.
        if stream.peer(false).map_or(true, |pid| pid != std::process::id() && self.group.holds(pid)) {
            let _ = output.write_all(b"{\"error\":\"Agents cannot control ce-ade.\"}\n");
            return;
        }
        let (outbox, lines) = Outbox::new();
        self.windows().push((outbox.clone(), kept));
        let (written, closing) = (outbox.clone(), stream);
        std::thread::spawn(move || {
            for line in lines {
                if written.closed() || output.write_all(line.as_bytes()).and_then(|()| output.write_all(b"\n")).is_err() {
                    break;
                }
                written.written(line.len());
            }
            closing.close();
        });
        let mut reader = BufReader::new(input);
        let mut greeted = false;
        let mut hosting = false;
        while let Ok(Some(message)) = read_frame(&mut reader, CONTROL_FRAME) {
            let id = message["id"].clone();
            let op = message["op"].as_str().unwrap_or_default().to_owned();
            if op == "hello" {
                greeted = message["protocol"] == PROTOCOL;
                outbox.send(json!({"id": id, "result": self.hello}).to_string().into());
                continue;
            }
            // A window from another version may look and replace this daemon, but not use it.
            if !greeted && !matches!(op.as_str(), "status" | "shutdown") {
                outbox.send(json!({"id": id, "error": "This version of ce-ade cannot use the running daemon."}).to_string().into());
                continue;
            }
            // Remote access keeps the daemon running, even while the relay reconnects.
            if op == "host" {
                let mut chats = self.chats();
                let reply = if chats.closing {
                    json!({"id": id, "error": "The daemon is stopping."})
                } else {
                    if !hosting {
                        chats.remote_hosts += 1;
                        hosting = true;
                    }
                    json!({"id": id, "result": {}})
                };
                outbox.send(reply.to_string().into());
                continue;
            }
            if op == "subscribe" {
                // Numbers from another daemon mean nothing here.
                let after = if message["epoch"] == self.hello.epoch.as_str() { message["after"].as_u64().unwrap_or(0) } else { 0 };
                self.log.subscribe(&outbox, after, |last, reset| json!({"id": id, "result": {"last": last, "reset": reset}}));
                continue;
            }
            // Listing models starts a process, an answer waits for its turn, and another computer
            // answers when it can.
            if matches!(op.as_str(), "models" | "permission" | "question" | "connect") {
                let (daemon, outbox) = (self.clone(), outbox.clone());
                std::thread::spawn(move || daemon.reply(&outbox, id, &op, message));
            } else {
                self.reply(&outbox, id, &op, message);
            }
        }
        if hosting {
            self.chats().remote_hosts -= 1;
        }
        self.log.unsubscribe(&outbox);
        self.windows().retain(|(known, _)| !known.same(&outbox));
        // The writer ends once nothing can send to it.
        reader.get_ref().close();
    }

    fn reply(self: &Arc<Self>, outbox: &Outbox, id: Value, op: &str, message: Value) {
        let reply = match self.request(op, message) {
            Ok(result) => json!({"id": id, "result": result}),
            Err(error) => json!({"id": id, "error": error}),
        };
        outbox.send(reply.to_string().into());
    }

    fn request(self: &Arc<Self>, op: &str, mut message: Value) -> Result<Value, String> {
        match op {
            "status" => {
                let chats = self.chats();
                let turns: Vec<Value> = chats.active.iter()
                    .map(|(chat, active)| json!({"chat": chat, "turn": active.turn, "provider": active.provider, "cwd": active.cwd})).collect();
                let open: Vec<&String> = chats.idle.keys().collect();
                let awake = self.log.activity(|activity| activity.status);
                Ok(json!({"hello": self.hello, "turns": turns, "open": open, "closing": chats.closing, "providers": self.host.providers(), "keepAwake": awake}))
            }
            "keepAwake" => {
                let settings = serde_json::from_value(message["settings"].take()).map_err(|e| e.to_string())?;
                self.log.activity(|activity| activity.configure(settings));
                Ok(json!({}))
            }
            "prompt" => self.prompt(Spec::deserialize(message["spec"].take()).map_err(|e| format!("The prompt is not valid: {e}"))?),
            "cancel" => {
                let turn = text(&message, "turn")?;
                // A turn that just ended needs no stop.
                let sent = self.control(&turn).is_some_and(|control| control.send(Control::Stop).is_ok());
                Ok(json!({"stopped": sent}))
            }
            "permission" => {
                let (id, choice) = (text(&message, "request")?, text(&message, "choice")?);
                self.answer(&text(&message, "turn")?, |reply| Control::Permission { id, choice, reply })
            }
            "question" => {
                let id = text(&message, "request")?;
                let answers = Deserialize::deserialize(message["answers"].take()).map_err(|e| format!("The answers are not valid: {e}"))?;
                self.answer(&text(&message, "turn")?, |reply| Control::Question { id, answers, reply })
            }
            "close" => {
                let chat = text(&message, "chat")?;
                let mut chats = self.chats();
                if chats.active.contains_key(&chat) {
                    return Err("Wait for the current turn to finish.".into());
                }
                let idle = chats.idle.remove(&chat);
                chats.temporary.remove(&chat);
                chats.tokens.remove(&chat);
                drop(chats);
                Ok(json!({"closed": idle.is_some()}))
            }
            "models" => {
                let launch = message["launch"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
                self.host.models(&text(&message, "provider")?, &launch)
            }
            "connect" => self.host.connect(message["request"].take()),
            "shutdown" => {
                let mut chats = self.chats();
                // A newer build that replaces this daemon hosts again right away.
                if chats.remote_hosts > 0 && message["automatic"] == true && message["replace"] != true {
                    return Err("The daemon is serving remote computers.".into());
                }
                if !chats.active.is_empty() && message["force"] != true {
                    return Err(format!("{} agents are still working.", chats.active.len()));
                }
                chats.closing = true;
                let running: Vec<Sender<Control>> = chats.active.values().map(|active| active.control.clone()).collect();
                drop(chats);
                for control in &running {
                    let _ = control.send(Control::Stop);
                }
                let daemon = self.clone();
                std::thread::spawn(move || {
                    // Each turn saves its chat as it ends.
                    let end = Instant::now() + Duration::from_secs(20);
                    while !daemon.chats().active.is_empty() && Instant::now() < end {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    daemon.quit.store(true, Ordering::SeqCst);
                });
                Ok(json!({"stopping": running.len()}))
            }
            _ => Err("Unknown request.".into()),
        }
    }

    /// ce-ade's MCP servers can only act in the active chat whose token they hold.
    /// They never see other events and cannot answer approvals or questions.
    fn tool(&self, stream: Stream) {
        let Ok(input) = stream.try_clone() else { return };
        let (mut output, mut reader) = (stream, BufReader::new(input));
        while let Ok(Some(mut message)) = read_frame(&mut reader, TOOL_FRAME) {
            let id = message["id"].take();
            let result = match message["op"].as_str() {
                Some("question") => self.tool_question(&mut message).map(|answers| json!({"answers": answers})),
                Some("orchestrate") => self.tool_coordinate(&mut message),
                _ => Err("Unknown request.".to_owned()),
            };
            let reply = match result {
                Ok(value) => json!({"id": id, "result": value}),
                Err(error) => json!({"id": id, "error": error}),
            };
            if writeln!(output, "{reply}").is_err() {
                break;
            }
        }
    }

    fn tool_coordinate(&self, message: &mut Value) -> Result<Value, String> {
        let token = text(message, "token")?;
        let control = {
            let chats = self.chats();
            let (chat, _) = chats.tokens.iter().find(|(_, known)| **known == token).ok_or("No active parent")?;
            chats.active.get(chat).ok_or("Parent turn ended")?.control.clone()
        };
        let (reply, answer) = channel();
        control.send(Control::Coordinate { body: message["body"].take(), reply }).map_err(|_| "Parent turn ended")?;
        answer.recv_timeout(ANSWER_WAIT).map_err(|_| "Parent turn ended")?
    }

    fn tool_question(&self, message: &mut Value) -> Result<Option<Answers>, String> {
        const NO_TURN: &str = "No active chat for this question.";
        let token = text(message, "token")?;
        let control = {
            let chats = self.chats();
            let (chat, _) = chats.tokens.iter().find(|(_, known)| **known == token).ok_or(NO_TURN)?;
            chats.active.get(chat).ok_or(NO_TURN)?.control.clone()
        };
        let (reply, answer) = channel();
        control.send(Control::Ask { body: message["body"].take(), reply }).map_err(|_| NO_TURN)?;
        answer.recv().map_err(|_| "The turn ended before the user answered.".into())
    }

    fn control(&self, turn: &str) -> Option<Sender<Control>> {
        self.chats().active.values().find(|active| active.turn == turn).map(|active| active.control.clone())
    }

    fn answer(&self, turn: &str, control: impl FnOnce(Sender<Result<(), String>>) -> Control) -> Result<Value, String> {
        const GONE: &str = "That request is no longer active.";
        let (reply, answer) = channel();
        self.control(turn).ok_or(GONE)?.send(control(reply)).map_err(|_| GONE)?;
        answer.recv_timeout(ANSWER_WAIT).map_err(|_| GONE)??;
        Ok(json!({}))
    }

    fn prompt(self: &Arc<Self>, mut spec: Spec) -> Result<Value, String> {
        if spec.turn.is_empty() || spec.chat.is_empty() {
            return Err("The prompt names no chat.".into());
        }
        let (control, commands) = channel();
        let idle = {
            let mut chats = self.chats();
            if chats.closing {
                return Err("ce-ade's agents are stopping. Try again in a moment.".into());
            }
            if chats.active.contains_key(&spec.chat) {
                return Err("This chat is still working on the last message.".into());
            }
            if !chats.seen.insert(spec.turn.clone()) {
                return Err("This message was already sent.".into());
            }
            // The provider may have ended since. Starting over would drop the context without a word.
            if spec.temporary && !chats.temporary.insert(spec.chat.clone()) && !chats.idle.contains_key(&spec.chat) {
                return Err(ENDED.into());
            }
            chats.active.insert(spec.chat.clone(), Active {
                turn: spec.turn.clone(), provider: spec.provider.clone(), cwd: spec.cwd.clone(),
                temporary: spec.temporary, control,
            });
            // The same for every turn, because the chat's tool servers outlive a turn.
            let token = chats.tokens.entry(spec.chat.clone()).or_insert_with(|| uuid::Uuid::new_v4().to_string());
            spec.tools = Tools { address: self.tools.clone(), token: token.clone() };
            chats.idle.remove(&spec.chat)
        };
        self.host.prepare(&mut spec);
        self.log.begin(&spec.chat);
        self.log.publish(&spec.chat, &spec.turn, "started", json!({
            "provider": spec.provider, "cwd": spec.cwd, "rules": spec.rules,
            "at": std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_millis() as u64),
        }));
        let daemon = self.clone();
        let (chat, turn) = (spec.chat.clone(), spec.turn.clone());
        let started = std::thread::Builder::new().name(format!("turn-{turn}")).spawn(move || {
            let (chat, turn) = (spec.chat.clone(), spec.turn.clone());
            // A defect in one provider must not take the other chats down.
            let result = catch_unwind(AssertUnwindSafe(|| daemon.run(spec, idle, &commands)));
            let (finished, driver) = result.unwrap_or_else(|_| (failed("The agent hit an internal error. Send the message again to restart it.".into()), None));
            daemon.end(&chat, &turn, finished, driver);
        });
        if let Err(error) = started {
            self.end(&chat, &turn, failed(format!("Could not start the turn: {error}")), None);
        }
        Ok(json!({}))
    }

    fn run(&self, spec: Spec, idle: Option<Idle>, commands: &std::sync::mpsc::Receiver<Control>) -> (Finished, Option<Box<dyn Driver>>) {
        let cancelled = || Finished { status: Status::Cancelled, stop_reason: None, usage: Value::Null, message: None };
        let stopped = AtomicBool::new(false);
        let stop = || {
            // Only a stop can arrive before the provider has said anything.
            if matches!(commands.try_recv(), Ok(Control::Stop)) {
                stopped.store(true, Ordering::SeqCst);
            }
            stopped.load(Ordering::SeqCst)
        };
        let waiting = || self.log.publish(&spec.chat, &spec.turn, "waiting", Value::Null);
        // Whoever sent an unattended temporary turn limits what it may edit.
        let once = spec.temporary && spec.unattended;
        let _reserved = match if once { Ok(None) } else { self.host.reserve(&spec, &waiting, &stop).map(Some) } {
            Ok(reserved) => reserved,
            Err(_) if stop() => return (cancelled(), None),
            Err(error) => return (failed(error), None),
        };
        let (record, handle) = match if spec.temporary { Ok((None, None)) } else { self.host.record(&spec).map(|(record, handle)| (Some(record), handle)) } {
            Ok(saved) => saved,
            Err(error) => return (failed(error), None),
        };
        let continues = spec.temporary && idle.is_some();
        let mut turn = Turn::new(&*self.host, &self.log, spec);
        turn.record = record;
        // Close the old process before its replacement starts. Both would write the same conversation.
        let kept = idle.map(|idle| idle.driver).and_then(|mut driver| (driver.alive() && driver.fits(&turn.spec)).then_some(driver));
        let opened = match kept {
            Some(driver) => Ok(driver),
            None if stop() => Err(None),
            None if continues => Err(Some(ENDED.into())),
            None => self.host.open(&turn.spec, handle.as_ref()).map_err(Some),
        };
        let (finished, driver) = match opened {
            Ok(mut driver) if !stop() => {
                let (finished, healthy) = turn.run(&mut *driver, commands);
                let handle = driver.handle();
                (finished, Some((driver, healthy, handle)))
            }
            Ok(_) | Err(None) => (cancelled(), None),
            Err(Some(error)) => (failed(error), None),
        };
        let handle = driver.as_ref().and_then(|(_, _, handle)| handle.clone());
        let saved = turn.record.take().map_or(Ok(()), |record| record.finish(handle));
        let finished = match saved {
            Err(error) if finished.status == Status::Done => failed(error),
            _ => finished,
        };
        (finished, driver.and_then(|(driver, healthy, _)| (healthy && !once).then_some(driver)))
    }

    fn end(&self, chat: &str, turn: &str, finished: Finished, driver: Option<Box<dyn Driver>>) {
        let mut chats = self.chats();
        // The chat is free before the window hears that the turn ended, so it can send the next one.
        chats.active.remove(chat);
        if let Some(driver) = driver.filter(|_| !chats.closing) {
            chats.idle.insert(chat.to_owned(), Idle { driver, since: Instant::now() });
        } else {
            // The chat's tools ended with its provider.
            chats.tokens.remove(chat);
        }
        self.log.publish(chat, turn, "finished", json!(finished));
        self.log.finish(chat);
    }
}
