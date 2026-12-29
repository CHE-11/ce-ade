//! The daemon owns the idle sleep request, including when no window is open.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    quiet_minutes: u32,
    delay_minutes: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: false, quiet_minutes: 15, delay_minutes: 5 }
    }
}

pub fn read<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Settings, D::Error> {
    let value = serde_json::Value::deserialize(input)?;
    let mut settings = Settings::default();
    settings.enabled = value["enabled"].as_bool().unwrap_or(false);
    if let Some(minutes @ 1..=1440) = value["quietMinutes"].as_u64() {
        settings.quiet_minutes = minutes as u32;
    }
    if let Some(minutes @ 0..=1440) = value["delayMinutes"].as_u64() {
        settings.delay_minutes = minutes as u32;
    }
    Ok(settings)
}

#[derive(Default, Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Idle,
    Active,
    Delay,
    Unavailable,
}

#[derive(Default)]
pub struct Activity {
    settings: Settings,
    progress: HashMap<String, Instant>,
    last_end: Option<Instant>,
    pub status: Status,
}

impl Activity {
    pub fn configure(&mut self, settings: Settings) {
        self.settings = settings;
        if !settings.enabled {
            self.last_end = None;
        }
    }

    pub fn event(&mut self, chat: &str, kind: &str, now: Instant) {
        match kind {
            "started" => { self.progress.insert(chat.to_owned(), now); }
            "finished" => {
                if let Some(last) = self.progress.remove(chat) && self.settings.enabled {
                    // A stalled chat finishing late must not restart the grace period.
                    let end = now.min(last + self.quiet());
                    self.last_end = Some(self.last_end.map_or(end, |previous| previous.max(end)));
                }
            }
            "waiting" => {}
            _ => {
                if let Some(last) = self.progress.get_mut(chat) {
                    *last = now;
                }
            }
        }
    }

    fn quiet(&self) -> Duration {
        Duration::from_secs(u64::from(self.settings.quiet_minutes) * 60)
    }

    pub fn desired(&mut self, now: Instant) -> Status {
        if !self.settings.enabled {
            return Status::Idle;
        }
        let running_until = self.progress.values().max().map(|last| *last + self.quiet());
        if running_until.is_some_and(|end| end > now) {
            return Status::Active;
        }
        let delay = Duration::from_secs(u64::from(self.settings.delay_minutes) * 60);
        if running_until.max(self.last_end).is_some_and(|end| end + delay > now) {
            return Status::Delay;
        }
        self.last_end = None;
        Status::Idle
    }
}

// SetThreadExecutionState is thread-local. Acquire and release on the server loop.
#[derive(Default)]
pub struct Inhibitor {
    held: bool,
    retry: Option<Instant>,
    #[cfg(unix)]
    child: Option<std::process::Child>,
}

impl Inhibitor {
    pub fn update(&mut self, desired: Status) -> Status {
        let needed = desired != Status::Idle;
        #[cfg(unix)]
        if self.child.as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(Some(_)))) {
            self.child = None;
            self.held = false;
            self.retry = Some(Instant::now() + Duration::from_secs(30));
        }
        if self.held != needed {
            if self.retry.is_some_and(|at| at > Instant::now()) {
                return Status::Unavailable;
            }
            if let Err(error) = self.set(needed) {
                eprintln!("Could not change the idle sleep request: {error}");
                self.retry = Some(Instant::now() + Duration::from_secs(30));
                return Status::Unavailable;
            }
            self.held = needed;
        }
        self.retry = None;
        desired
    }

    #[cfg(windows)]
    fn set(&mut self, needed: bool) -> std::io::Result<()> {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn SetThreadExecutionState(flags: u32) -> u32;
        }
        const ES_CONTINUOUS: u32 = 0x80000000;
        const ES_SYSTEM_REQUIRED: u32 = 1;
        let flags = ES_CONTINUOUS | if needed { ES_SYSTEM_REQUIRED } else { 0 };
        // SAFETY: Only documented flag values are passed, with no pointer arguments.
        if unsafe { SetThreadExecutionState(flags) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    #[cfg(unix)]
    fn set(&mut self, needed: bool) -> std::io::Result<()> {
        use std::process::{Command, Stdio};
        if needed {
            #[cfg(target_os = "macos")]
            let mut command = Command::new("/usr/bin/caffeinate");
            #[cfg(target_os = "macos")]
            command.args(["-i", "-w", &std::process::id().to_string()]);
            #[cfg(not(target_os = "macos"))]
            let mut command = Command::new("systemd-inhibit");
            #[cfg(not(target_os = "macos"))]
            command.args(["--what=idle", "--why=ce-ade agents are working", "cat"]);
            self.child = Some(command.stdin(Stdio::piped()).stdout(Stdio::null()).spawn()?);
        } else if let Some(mut child) = self.child.take() {
            drop(child.stdin.take());
            let _ = child.kill();
            let _ = child.wait();
        }
        Ok(())
    }
}

impl Drop for Inhibitor {
    fn drop(&mut self) {
        if self.held {
            let _ = self.set(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_working_chat_starts_the_delay() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut activity = Activity::default();
        let settings = Settings { enabled: true, quiet_minutes: 2, delay_minutes: 1 };
        activity.configure(settings);
        assert_eq!(activity.desired(start), Status::Idle);
        activity.event("a", "started", start);
        activity.event("b", "started", start);
        activity.event("b", "update", at(100));
        activity.event("a", "waiting", at(130));
        assert_eq!(activity.desired(at(140)), Status::Active);
        activity.event("b", "finished", at(150));
        assert_eq!(activity.desired(at(150)), Status::Delay);
        activity.event("a", "finished", at(200));
        assert_eq!(activity.desired(at(210)), Status::Idle);
        activity.event("c", "started", at(220));
        assert_eq!(activity.desired(at(340)), Status::Delay);
        assert_eq!(activity.desired(at(400)), Status::Idle);
        activity.event("c", "update", at(401));
        assert_eq!(activity.desired(at(401)), Status::Active);
        activity.configure(Settings::default());
        assert_eq!(activity.desired(at(402)), Status::Idle);
        activity.configure(Settings { delay_minutes: 0, ..settings });
        activity.event("c", "finished", at(403));
        assert_eq!(activity.desired(at(403)), Status::Idle);
    }
}
