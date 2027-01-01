//! A provider that follows a script, for testing the daemon with real processes. Debug builds only.
//!
//! The prompt is the script, one step per line. It costs nothing and never calls a model.
use super::driver::*;
use super::process::Process;
use super::transport::Stream;
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::process::Command;
use std::time::Duration;

pub const FLAG: &str = "--daemon-fake-provider";
const SLEEPER: &str = "--daemon-fake-sleeper";

/// The provider's own process.
pub fn provider() {
    if std::env::args().any(|arg| arg == SLEEPER) {
        std::thread::sleep(Duration::from_secs(600));
        return;
    }
    let say = |message: Value| {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{message}");
        let _ = out.flush();
    };
    let text = |text: String| say(json!({"text": text}));
    let (sender, inbox) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if serde_json::from_str(&line).is_ok_and(|message| sender.send(message).is_err()) {
                break;
            }
        }
        // The daemon is gone.
        std::process::exit(0);
    });
    let mut turns = 0;
    while let Ok(message) = inbox.recv() {
        let Some(script) = message["prompt"].as_str() else { continue };
        turns += 1;
        let mut stopped = false;
        for (number, step) in script.lines().enumerate() {
            let (name, rest) = step.split_once(' ').unwrap_or((step, ""));
            match name {
                "say" => text(rest.to_owned()),
                // Records an action boundary without running a tool or reading a file.
                "activity" => {
                    let id = format!("activity-{turns}-{number}");
                    say(json!({"update":{"sessionUpdate":"agent_thought_chunk", "content":{"text":"Fixture-only thought"}}}));
                    say(json!({"update":{"sessionUpdate":"tool_call", "toolCallId":id, "title":"Read fixture-private.txt", "kind":"read", "status":"completed"}}));
                }
                "turns" => text(format!("turn {turns}")),
                "pid" => text(format!("pid {}", std::process::id())),
                // Checks for a stop between two chunks, as a real provider does.
                "stream" => for n in 0..rest.parse().unwrap_or(0) {
                    text(format!("{n} "));
                    match inbox.recv_timeout(Duration::from_millis(5)) {
                        Ok(message) if message["interrupt"] == true => { stopped = true; break; }
                        _ => {}
                    }
                },
                // Runs the command only when it was allowed, and leaves proof on disk.
                "ask" => {
                    say(json!({"ask": format!("ask-{turns}-{number}"), "command": rest}));
                    let reply = inbox.recv().unwrap_or_default();
                    if reply["allow"] == true {
                        let file = std::fs::OpenOptions::new().create(true).append(true).open("ran.txt");
                        let _ = file.and_then(|mut file| writeln!(file, "{rest}"));
                    }
                    text(format!("{rest}: {}", reply["allow"] == true));
                    stopped = reply["interrupt"] == true;
                }
                "question" => {
                    say(json!({"question": format!("question-{turns}-{number}"), "text": rest}));
                    let reply = inbox.recv().unwrap_or_default();
                    text(format!("answer {}", reply["answers"]));
                    stopped = reply["interrupt"] == true;
                }
                "child" => {
                    let exe = std::env::current_exe().unwrap_or_default();
                    let child = Command::new(exe).args([FLAG, SLEEPER]).stdin(std::process::Stdio::null())
                        .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
                    text(child.map_or_else(|error| error.to_string(), |child| format!("child {}", child.id())));
                }
                // What a hostile agent would try: connect like a window and answer its own request.
                "intrude" => text(match Stream::connect(rest) {
                    Ok(mut stream) => {
                        let _ = stream.write_all(b"{\"id\":1,\"op\":\"status\"}\n");
                        let mut line = String::new();
                        let _ = std::io::BufReader::new(stream).read_line(&mut line);
                        line.trim().to_owned()
                    }
                    Err(error) => error.to_string(),
                }),
                // Asks through ce-ade's own question tool, as an MCP server does.
                "tool" => {
                    let ask = || -> std::io::Result<String> {
                        let mut stream = Stream::connect(&std::env::var("FAKE_TOOLS").unwrap_or_default())?;
                        let token = std::env::var("FAKE_TOKEN").unwrap_or_default();
                        let body = json!({"questions": [{"question": rest}]});
                        writeln!(stream, "{}", json!({"id": 1, "op": "question", "token": token, "body": body}))?;
                        // Must be refused on this connection.
                        writeln!(stream, "{}", json!({"id": 2, "op": "status"}))?;
                        let mut lines = std::io::BufReader::new(stream).lines();
                        Ok(format!("{} {}", lines.next().transpose()?.unwrap_or_default(), lines.next().transpose()?.unwrap_or_default()))
                    };
                    text(ask().unwrap_or_else(|error| error.to_string()));
                }
                "crash" => {
                    eprintln!("fake provider crashed");
                    std::process::exit(3);
                }
                // Ignores everything, including a stop.
                "hang" => loop { std::thread::sleep(Duration::from_secs(1)) },
                _ => text(format!("unknown step {name}")),
            }
            if stopped {
                break;
            }
        }
        say(json!({"done": if stopped { "cancelled" } else { "end_turn" }}));
    }
}

pub struct Fake {
    process: Process,
    access: String,
}

impl Fake {
    pub fn open(spec: &Spec) -> Result<Self, String> {
        let mut command = Command::new(std::env::current_exe().map_err(|error| error.to_string())?);
        command.arg(FLAG).current_dir(&spec.cwd).env("FAKE_TOOLS", &spec.tools.address).env("FAKE_TOKEN", &spec.tools.token);
        Ok(Self { process: Process::spawn(command)?, access: spec.access.clone() })
    }
}

impl Driver for Fake {
    fn models(&mut self) -> Result<Value, String> {
        Ok(json!([
            {"id":"fixture", "name":"fixture", "current":true, "efforts":["high"]},
            {"id":"fixture-fast", "name":"Fast fixture", "efforts":[]}
        ]))
    }

    fn start(&mut self, spec: &Spec) -> Result<(), String> {
        if spec.text == "panic" {
            panic!("fake driver panic");
        }
        // Only the current user input is a script. Rules and old transcripts are data.
        let script = spec.rules["request"]["prompt"].as_str().unwrap_or(&spec.text);
        self.process.send(&json!({"prompt": script}))
    }

    fn next(&mut self, wait: Duration) -> Result<Option<Event>, String> {
        let Some(mut message) = self.process.receive(wait)? else { return Ok(None) };
        let id = |key: &str| message[key].as_str().map(str::to_owned);
        Ok(Some(if let Some(text) = id("text") {
            if let Some(id) = id("question") {
                Event::Question { id, body: json!({"questions": [{"question": text, "options": ["Yes", "No"]}]}) }
            } else {
                Event::Update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}))
            }
        } else if let Some(id) = id("ask") {
            let command = message["command"].take();
            let call = if command == "edit ran.txt" {
                json!({"kind":"edit", "title":command, "rawInput":{"path":"ran.txt"}})
            } else {
                json!({"kind":"execute", "title":command, "rawInput":{"command":command}})
            };
            Event::Permission { id, call, preview: String::new() }
        } else if let Some(update) = message.get("update") {
            Event::Update(update.clone())
        } else {
            Event::Done(Outcome { stop_reason: id("done").unwrap_or_default(), ..Default::default() })
        }))
    }

    fn allow(&mut self, _id: &str, allow: bool) -> Result<(), String> {
        self.process.send(&json!({"allow": allow}))
    }

    fn answer(&mut self, _id: &str, answers: Option<Answers>) -> Result<(), String> {
        self.process.send(&json!({"answers": answers}))
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.process.send(&json!({"interrupt": true}))
    }

    fn handle(&self) -> Option<Value> {
        None
    }

    fn fits(&self, spec: &Spec) -> bool {
        self.access == spec.access
    }

    fn alive(&mut self) -> bool {
        self.process.alive()
    }
}

struct Notes(std::path::PathBuf, String);

impl Record for Notes {
    fn observe(&mut self, update: &Value) {
        self.1.push_str(update["content"]["text"].as_str().unwrap_or_default());
    }

    fn finish(self: Box<Self>, _handle: Option<Value>) -> Result<(), String> {
        std::fs::write(self.0, self.1).map_err(|error| error.to_string())
    }
}

/// Asks about every command, except the ones that `rules.allow` lists.
pub struct FakeHost;

impl Host for FakeHost {
    fn open(&self, spec: &Spec, _handle: Option<&Value>) -> Result<Box<dyn Driver>, String> {
        Ok(Box::new(Fake::open(spec)?))
    }

    fn record(&self, spec: &Spec) -> Result<(Box<dyn Record>, Option<Value>), String> {
        Ok((Box::new(Notes(std::path::Path::new(&spec.cwd).join(format!("{}.txt", spec.chat)), String::new())), None))
    }

    fn decide(&self, spec: &Spec, call: &Value, _preview: &str) -> Decision {
        let command = &call["rawInput"]["command"];
        let allowed = spec.rules["allow"].as_array().is_some_and(|rules| rules.contains(command));
        if allowed { Decision::Allow } else { Decision::Ask { rule: command.clone(), reason: "Provider request".into() } }
    }

    fn remember(&self, spec: &mut Spec, rule: &Value, choice: &str) -> Result<(), String> {
        if choice != "never" {
            if !spec.rules["allow"].is_array() {
                spec.rules = json!({"allow": []});
            }
            spec.rules["allow"].as_array_mut().expect("just created").push(rule.clone());
        }
        Ok(())
    }

    fn reserve(&self, _spec: &Spec, _waiting: &dyn Fn(), _stopped: &dyn Fn() -> bool) -> Result<Box<dyn std::any::Any>, String> {
        Ok(Box::new(()))
    }

    fn models(&self, _provider: &str, _launch: &[String]) -> Result<Value, String> {
        Ok(json!(["fake"]))
    }
}
