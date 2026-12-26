//! Provider processes. None of them may outlive the daemon.
use serde_json::Value;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The largest single message a provider may send.
const MAX_LINE: u64 = 64 * 1024 * 1024;
const STDERR_LIMIT: usize = 16 * 1024;

/// A set of processes that end together.
#[cfg(windows)]
pub struct Group(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl Group {
    /// Windows ends every process in the group when the last handle closes, also on a crash.
    fn new() -> Result<Self, String> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        let error = |what: &str| format!("{what}: {}", std::io::Error::last_os_error());
        // SAFETY: an unnamed job with default security, owned from here on. `limits` has the
        // structure and length that this information class takes.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(error("Could not create a process group"));
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            if SetInformationJobObject(job.as_raw_handle(), JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(), size_of_val(&limits) as u32) == 0
            {
                return Err(error("Could not limit a process group"));
            }
            Ok(Self(job))
        }
    }

    /// Puts this process in a new group. Everything it starts is in the group from its first
    /// instruction, so nothing can slip out between starting and being assigned.
    pub fn enclose() -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::{JobObjects::AssignProcessToJobObject, Threading::GetCurrentProcess};
        let group = Self::new()?;
        // SAFETY: both handles are valid for the call.
        if unsafe { AssignProcessToJobObject(group.0.as_raw_handle(), GetCurrentProcess()) } == 0 {
            return Err(format!("Could not join the process group: {}", std::io::Error::last_os_error()));
        }
        Ok(group)
    }

    fn around(child: &Child) -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        let group = Self::new()?;
        // SAFETY: both handles are valid for the call.
        let joined = unsafe {
            windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(group.0.as_raw_handle(), child.as_raw_handle())
        };
        if joined == 0 {
            return Err(format!("Could not group the agent's processes: {}", std::io::Error::last_os_error()));
        }
        Ok(group)
    }

    /// True for the processes this group holds. A process that cannot be checked counts as inside.
    pub fn holds(&self, pid: u32) -> bool {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::{JobObjects::IsProcessInJob, Threading::*};
        // SAFETY: the process handle is owned here and `inside` is a valid BOOL.
        unsafe {
            let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if raw.is_null() {
                return true;
            }
            let process = OwnedHandle::from_raw_handle(raw);
            let mut inside = 0;
            IsProcessInJob(process.as_raw_handle(), self.0.as_raw_handle(), &mut inside) == 0 || inside != 0
        }
    }

    fn kill(&self) {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the job handle is open.
        unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}

/// A session for the daemon, or a process group for one provider.
#[cfg(unix)]
pub struct Group(i32);

#[cfg(unix)]
impl Group {
    pub fn enclose() -> Result<Self, String> {
        // SAFETY: no memory is involved. This fails when the process already leads a session.
        unsafe { libc::setsid() };
        Ok(Self(unsafe { libc::getsid(0) }))
    }

    fn around(child: &Child) -> Result<Self, String> {
        Ok(Self(child.id() as i32))
    }

    pub fn holds(&self, pid: u32) -> bool {
        // SAFETY: no memory is involved.
        let session = unsafe { libc::getsid(pid as i32) };
        session < 0 || session == self.0
    }

    fn kill(&self) {
        // SAFETY: no memory is involved. A negative ID addresses the whole group.
        unsafe { libc::kill(-self.0, libc::SIGKILL) };
    }
}

/// A provider that speaks one JSON message per line.
pub struct Process {
    child: Child,
    group: Group,
    input: Sender<Vec<u8>>,
    output: Receiver<Result<Value, String>>,
    stderr: Arc<Mutex<VecDeque<u8>>>,
}

impl Process {
    pub fn spawn(mut command: Command) -> Result<Self, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|error| format!("Could not start the agent: {error}"))?;
        let group = match Group::around(&child) {
            Ok(group) => group,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let (mut stdin, stdout, mut errors) = match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
            (Some(stdin), Some(stdout), Some(errors)) => (stdin, stdout, errors),
            _ => return Err("Could not connect to the agent.".into()),
        };

        // A provider that stops reading must not block the turn, or Stop would not work either.
        let (input, lines) = channel::<Vec<u8>>();
        std::thread::spawn(move || {
            for line in lines {
                if stdin.write_all(&line).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });

        // Bounded, so a provider that floods its output waits instead of filling memory.
        let (sender, output) = sync_channel(256);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = Vec::new();
                match reader.by_ref().take(MAX_LINE).read_until(b'\n', &mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if line.len() as u64 == MAX_LINE => {
                        let _ = sender.send(Err("The agent sent a message that is too large.".into()));
                        break;
                    }
                    Ok(_) => {}
                }
                // Some CLIs print a notice before they switch to JSON.
                let Ok(message) = serde_json::from_slice::<Value>(&line) else { continue };
                if message.is_object() && sender.send(Ok(message)).is_err() {
                    break;
                }
            }
        });

        let stderr = Arc::new(Mutex::new(VecDeque::new()));
        let kept = stderr.clone();
        std::thread::spawn(move || {
            let mut chunk = [0; 4096];
            while let Ok(read @ 1..) = errors.read(&mut chunk) {
                let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
                kept.extend(&chunk[..read]);
                let extra = kept.len().saturating_sub(STDERR_LIMIT);
                kept.drain(..extra);
            }
        });
        Ok(Self { child, group, input, output, stderr })
    }

    pub fn send(&self, message: &Value) -> Result<(), String> {
        self.input.send(format!("{message}\n").into_bytes()).map_err(|_| self.gone())
    }

    /// `None` when nothing arrived in time. An error means the process can no longer be used.
    pub fn receive(&self, wait: Duration) -> Result<Option<Value>, String> {
        match self.output.recv_timeout(wait) {
            Ok(message) => message.map(Some),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                // Its last words usually arrive just after its output closes.
                std::thread::sleep(Duration::from_millis(50));
                Err(self.gone())
            }
        }
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn stderr(&self) -> String {
        let kept: Vec<u8> = self.stderr.lock().unwrap_or_else(|e| e.into_inner()).iter().copied().collect();
        String::from_utf8_lossy(&kept).trim().to_owned()
    }

    fn gone(&self) -> String {
        let stderr = self.stderr();
        let mut lines: Vec<&str> = stderr
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .rev()
            .take(6)
            .collect();
        lines.reverse();
        if lines.is_empty() {
            return "The agent stopped unexpectedly.".into();
        }
        let mut tail = lines.join(" | ");
        if tail.len() > 600 {
            let start = (tail.len() - 600..=tail.len())
                .find(|idx| tail.is_char_boundary(*idx))
                .unwrap_or(0);
            tail = format!("…{}", &tail[start..]);
        }
        format!("The agent stopped unexpectedly: {tail}")
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.group.kill();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
