//! Runs one turn: forwards events, asks for approvals and stops when told to.
use super::driver::*;
use super::log::Log;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(50);
/// How long a provider may take to end a stopped turn before its process is ended.
const STOP_WAIT: Duration = Duration::from_secs(15);

pub enum Control {
    /// `choice` is `once`, `deny`, `alwaysProject`, `alwaysAny`, `never`, `allowTurn` or `allowChat`.
    Permission { id: String, choice: String, reply: Sender<Result<(), String>> },
    Question { id: String, answers: Option<Answers>, reply: Sender<Result<(), String>> },
    /// A question from ce-ade's own tool. Dropping `reply` tells the tool that the turn ended.
    Ask { body: Value, reply: Sender<Option<Answers>> },
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Done,
    Error,
    Timeout,
    Cancelled,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    pub status: Status,
    pub stop_reason: Option<String>,
    pub usage: Value,
    pub message: Option<String>,
}

/// A name for each request that the user sees. The provider's own ID may repeat between chats.
fn shown_id(kind: &str) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("{kind}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

struct Waiting {
    provider: String,
    call: Value,
    preview: String,
    rule: Value,
    reason: String,
}

struct Asked {
    provider: String,
    shown: String,
    rule: Value,
}

enum Asker {
    Provider(String),
    Tool(Sender<Option<Answers>>),
}

pub struct Turn<'a> {
    pub host: &'a dyn Host,
    pub log: &'a Log,
    pub spec: Spec,
    pub record: Option<Box<dyn Record>>,
    asked: Option<Asked>,
    waiting: VecDeque<Waiting>,
    questions: Vec<(Asker, String)>,
}

impl<'a> Turn<'a> {
    pub fn new(host: &'a dyn Host, log: &'a Log, spec: Spec) -> Self {
        Self { host, log, spec, record: None, asked: None, waiting: VecDeque::new(), questions: Vec::new() }
    }

    fn publish(&self, kind: &str, data: Value) {
        self.log.publish(&self.spec.chat, &self.spec.turn, kind, data);
    }

    fn update(&mut self, mut update: Value) {
        self.host.prepare_update(&self.spec, &mut update);
        if let Some(record) = &mut self.record {
            record.observe(&update);
        }
        self.publish("update", update);
    }

    fn supervised(&self) -> bool {
        self.spec.unattended && self.spec.rules["computer"] == true
            && self.spec.rules["supervised"] == true && self.spec.chat.starts_with("once-computer-")
    }

    fn unattended(&self) -> bool {
        self.spec.unattended && !self.supervised()
    }

    fn permission(&mut self, driver: &mut dyn Driver, provider: String, call: Value, preview: String) -> Result<(), String> {
        match self.host.decide(&self.spec, &call, &preview) {
            Decision::Allow => driver.allow(&provider, true),
            Decision::Deny(notice) => {
                if let Some(notice) = notice {
                    self.update(notice);
                }
                driver.allow(&provider, false)
            }
            Decision::Ask { .. } if self.unattended() => driver.allow(&provider, false),
            Decision::Ask { rule, reason } => {
                self.waiting.push_back(Waiting { provider, call, preview, rule, reason });
                self.show_next(driver)
            }
        }
    }

    /// The chat shows one request at a time. An agent can raise several at once.
    fn show_next(&mut self, driver: &mut dyn Driver) -> Result<(), String> {
        while self.asked.is_none() {
            let Some(next) = self.waiting.pop_front() else { return Ok(()) };
            // The user may have just chosen "always" for this kind of request.
            match self.host.decide(&self.spec, &next.call, &next.preview) {
                Decision::Allow => driver.allow(&next.provider, true)?,
                Decision::Deny(_) => driver.allow(&next.provider, false)?,
                Decision::Ask { reason, .. } => {
                    let shown = shown_id("permission");
                    self.publish("permission", json!({"id": shown, "call": next.call, "preview": next.preview, "rule": next.rule, "reason": reason}));
                    self.asked = Some(Asked { provider: next.provider, shown, rule: next.rule });
                }
            }
        }
        Ok(())
    }

    fn decided(&mut self, driver: &mut dyn Driver, id: &str, choice: &str) -> Result<(), String> {
        const EXPIRED: &str = "That permission request is no longer active.";
        // A Controller may answer this request only. It cannot update local policy.
        if self.supervised() && !matches!(choice, "once" | "deny") {
            return Err("Choose Allow once or Deny for a remote request.".into());
        }
        let allow = match choice {
            "once" | "alwaysProject" | "alwaysAny" | "allowTurn" | "allowChat" => true,
            "deny" | "never" => false,
            _ => return Err("Unknown permission decision.".into()),
        };
        let asked = self.asked.take_if(|asked| asked.shown == id).ok_or(EXPIRED)?;
        if !matches!(choice, "once" | "deny")
            && let Err(error) = self.host.remember(&mut self.spec, &asked.rule, choice)
        {
            // Nothing was saved, so the user can still choose.
            self.asked = Some(asked);
            return Err(error);
        }
        self.publish("permissionCleared", json!({"id": asked.shown, "allow": allow}));
        driver.allow(&asked.provider, allow)?;
        self.show_next(driver)
    }

    fn answered(&mut self, driver: &mut dyn Driver, id: &str, answers: Option<Answers>) -> Result<(), String> {
        let index = self.questions.iter().position(|(_, shown)| shown == id).ok_or("That question is no longer active.")?;
        let (asker, shown) = self.questions.remove(index);
        self.publish("questionCleared", json!({"id": shown}));
        match asker {
            Asker::Provider(id) => driver.answer(&id, answers),
            Asker::Tool(reply) => reply.send(answers).map_err(|_| "The agent stopped waiting for this answer.".into()),
        }
    }

    fn ask(&mut self, asker: Asker, body: Value) {
        let shown = shown_id("question");
        self.publish("question", json!({"id": shown, "body": body}));
        self.questions.push((asker, shown));
    }

    /// The provider closed a request on its own.
    fn resolved(&mut self, driver: &mut dyn Driver, provider: &str) -> Result<(), String> {
        self.waiting.retain(|waiting| waiting.provider != provider);
        if let Some(index) = self.questions.iter().position(|(asker, _)| matches!(asker, Asker::Provider(id) if id == provider)) {
            let (_, shown) = self.questions.remove(index);
            self.publish("questionCleared", json!({"id": shown}));
        }
        if let Some(asked) = self.asked.take_if(|asked| asked.provider == provider) {
            self.publish("permissionCleared", json!({"id": asked.shown}));
        }
        self.show_next(driver)
    }

    /// Takes back everything the user could still answer.
    fn withdraw(&mut self) {
        self.waiting.clear();
        if let Some(asked) = self.asked.take() {
            self.publish("permissionCleared", json!({"id": asked.shown}));
        }
        for (_, shown) in std::mem::take(&mut self.questions) {
            self.publish("questionCleared", json!({"id": shown}));
        }
    }

    fn event(&mut self, driver: &mut dyn Driver, event: Event) -> Result<Option<Outcome>, String> {
        match event {
            Event::Update(update) => self.update(update),
            Event::Permission { id, call, preview } => self.permission(driver, id, call, preview)?,
            Event::Question { id, .. } if self.unattended() => driver.answer(&id, None)?,
            Event::Question { id, body } => self.ask(Asker::Provider(id), body),
            Event::Resolved(id) => self.resolved(driver, &id)?,
            Event::Done(outcome) => return Ok(Some(outcome)),
        }
        Ok(None)
    }

    /// Runs until the provider is done. The flag is false when the driver must not be used again.
    pub fn run(&mut self, driver: &mut dyn Driver, control: &Receiver<Control>) -> (Finished, bool) {
        if let Err(error) = driver.start(&self.spec) {
            return (failed(error), false);
        }
        let deadline = (self.spec.timeout_secs > 0).then(|| Instant::now() + Duration::from_secs(self.spec.timeout_secs));
        let mut stopping: Option<(Instant, Status)> = None;
        let mut healthy = true;
        let outcome = loop {
            // Withdraw before draining the inbox so a late answer cannot win a timeout.
            let mut stop = deadline.filter(|end| stopping.is_none() && Instant::now() >= *end).map(|_| Status::Timeout);
            if stop.is_some() { self.withdraw(); }
            while let Ok(control) = control.try_recv() {
                match control {
                    Control::Permission { id, choice, reply } => {
                        let _ = reply.send(self.decided(driver, &id, &choice));
                    }
                    Control::Question { id, answers, reply } => {
                        let _ = reply.send(self.answered(driver, &id, answers));
                    }
                    Control::Ask { reply, .. } if self.unattended() || stop.is_some() || stopping.is_some() => {
                        let _ = reply.send(None);
                    }
                    Control::Ask { body, reply } => self.ask(Asker::Tool(reply), body),
                    Control::Stop => {
                        self.withdraw();
                        stop = Some(Status::Cancelled);
                    }
                }
            }
            if let (Some(status), None) = (stop, &stopping) {
                stopping = Some((Instant::now(), status));
                if driver.interrupt().is_err() {
                    healthy = false;
                    break Ok(Outcome::default());
                }
            }
            if stopping.as_ref().is_some_and(|(since, _)| since.elapsed() > STOP_WAIT) {
                healthy = false;
                break Ok(Outcome::default());
            }
            let event = match driver.next(POLL) {
                Ok(Some(event)) => event,
                Ok(None) => continue,
                Err(error) => break Err(error),
            };
            // A stopped turn may still ask. Nobody is there to answer it.
            let handled = match (&stopping, event) {
                (Some(_), Event::Permission { id, .. }) => driver.allow(&id, false).map(|()| None),
                (Some(_), Event::Question { id, .. }) => driver.answer(&id, None).map(|()| None),
                (_, event) => self.event(driver, event),
            };
            match handled {
                Ok(Some(outcome)) => break Ok(outcome),
                Ok(None) => {}
                Err(error) => break Err(error),
            }
        };
        self.withdraw();
        let stopped = stopping.map(|(_, status)| status);
        let (outcome, message) = match outcome {
            Ok(mut outcome) => {
                let error = outcome.error.take();
                (outcome, error)
            }
            Err(error) => {
                healthy = false;
                (Outcome::default(), Some(error))
            }
        };
        let status = match stopped {
            Some(status) => status,
            None if message.is_some() => Status::Error,
            None if outcome.stop_reason == "cancelled" => Status::Cancelled,
            None => Status::Done,
        };
        let finished = Finished {
            status,
            stop_reason: (!outcome.stop_reason.is_empty()).then_some(outcome.stop_reason),
            usage: outcome.usage,
            message: match status {
                Status::Error => message,
                Status::Timeout => Some("The agent did not finish before the timeout.".into()),
                _ => None,
            },
        };
        (finished, healthy)
    }
}

pub fn failed(message: String) -> Finished {
    Finished { status: Status::Error, stop_reason: None, usage: Value::Null, message: Some(message) }
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    use crate::daemon::fake::FakeHost;

    #[derive(Default)]
    struct Provider {
        permissions: Vec<bool>,
        answers: Vec<Option<Answers>>,
        interrupted: bool,
    }

    impl Driver for Provider {
        fn start(&mut self, _: &Spec) -> Result<(), String> { Ok(()) }
        fn next(&mut self, _: Duration) -> Result<Option<Event>, String> {
            Ok(Some(Event::Done(Outcome::default())))
        }
        fn allow(&mut self, _: &str, allow: bool) -> Result<(), String> {
            self.permissions.push(allow);
            Ok(())
        }
        fn answer(&mut self, _: &str, answers: Option<Answers>) -> Result<(), String> {
            self.answers.push(answers);
            Ok(())
        }
        fn interrupt(&mut self) -> Result<(), String> { self.interrupted = true; Ok(()) }
        fn handle(&self) -> Option<Value> { None }
        fn fits(&self, _: &Spec) -> bool { true }
        fn alive(&mut self) -> bool { true }
    }

    fn computer() -> Spec {
        Spec {
            chat: "once-computer-test".into(),
            unattended: true,
            rules: json!({"computer":true,"supervised":true}),
            ..Default::default()
        }
    }

    #[test]
    fn computer_limits_decisions_to_one_pending_request() {
        let log = Log::default();
        let mut turn = Turn::new(&FakeHost, &log, computer());
        let mut driver = Provider::default();
        turn.permission(&mut driver, "write".into(), json!({}), "Edit".into()).unwrap();
        let id = turn.asked.as_ref().unwrap().shown.clone();
        for choice in ["alwaysProject", "alwaysAny", "allowChat", "allowTurn", "never"] {
            assert!(turn.decided(&mut driver, &id, choice).is_err());
        }
        assert!(turn.decided(&mut driver, "stale", "once").is_err());
        turn.decided(&mut driver, &id, "once").unwrap();
        assert!(turn.decided(&mut driver, &id, "once").is_err());
        assert_eq!(driver.permissions, [true]);
        turn.ask(Asker::Provider("q".into()), json!({}));
        let question = turn.questions[0].1.clone();
        turn.resolved(&mut driver, "q").unwrap();
        assert!(turn.answered(&mut driver, &question, None).is_err());
        assert!(driver.answers.is_empty());
    }

    #[test]
    fn computer_stop_withdraws_before_late_approval_in_same_batch() {
        let log = Log::default();
        let mut turn = Turn::new(&FakeHost, &log, computer());
        let mut driver = Provider::default();
        turn.permission(&mut driver, "write".into(), json!({}), "Edit".into()).unwrap();
        let id = turn.asked.as_ref().unwrap().shown.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let (reply, result) = std::sync::mpsc::channel();
        tx.send(Control::Stop).unwrap();
        tx.send(Control::Permission { id, choice: "once".into(), reply }).unwrap();
        assert_eq!(turn.run(&mut driver, &rx).0.status, Status::Cancelled);
        assert!(result.try_recv().unwrap().is_err());
        assert!(driver.interrupted && driver.permissions.is_empty());
    }

    #[test]
    fn computer_supervision_does_not_extend_to_unattended_jobs() {
        let log = Log::default();
        for rules in [json!({}), json!({"computer":true}), json!({"supervised":true})] {
            let mut turn = Turn::new(&FakeHost, &log, Spec { rules, ..computer() });
            let mut driver = Provider::default();
            turn.permission(&mut driver, "write".into(), json!({}), "Edit".into()).unwrap();
            turn.event(&mut driver, Event::Question { id: "q".into(), body: json!({}) }).unwrap();
            assert_eq!(driver.permissions, [false]);
            assert_eq!(driver.answers, [None]);
            assert!(turn.asked.is_none() && turn.questions.is_empty());
        }
    }
}
