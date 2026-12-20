use serde_json::{Value, json};
use std::{
    io::{BufRead, Read, Write},
    sync::mpsc,
    time::{Duration, Instant},
};
#[cfg(not(windows))]
use std::process::{Command, Stdio};
#[cfg(windows)]
#[path = "windows_worker.rs"]
mod windows_worker;

const MAX: usize = 65536;
fn line(reader: &mut impl BufRead, limit: usize) -> Option<String> {
    let mut s = String::new();
    reader.take(limit as u64 + 1).read_line(&mut s).ok()?;
    (s.ends_with('\n') && s.len() <= limit).then_some(s)
}
pub fn worker() {
    loop {
        let Some(input) = line(&mut std::io::stdin().lock(), MAX * 4) else {
            return;
        };
        evaluate(input);
    }
}
// Destroy the complete QuickJS runtime (including pending jobs) between calls.
fn evaluate(input: String) {
    let Ok(code) = serde_json::from_str::<String>(&input) else {
        return;
    };
    let Ok(rt) = rquickjs::Runtime::new() else {
        return;
    };
    rt.set_memory_limit(64 * 1024 * 1024);
    rt.set_max_stack_size(512 * 1024);
    let start = Instant::now();
    rt.set_interrupt_handler(Some(Box::new(move || start.elapsed().as_secs() >= 30)));
    let Ok(ctx) = rquickjs::Context::full(&rt) else {
        return;
    };
    let result = ctx.with(|ctx| -> rquickjs::Result<String> {
        let rpc = rquickjs::Function::new(ctx.clone(), |request: String| {
            println!("{}", json!({"call":request}));
            line(&mut std::io::stdin().lock(), 8 * 1024 * 1024).unwrap_or_default()
        })?;
        ctx.globals().set("__rpc", rpc)?;
        ctx.eval::<(), _>(include_str!("worker.js"))?;
        let p = ctx.eval::<rquickjs::Promise, _>(format!(
            "Promise.resolve(({})()).then(v=>JSON.stringify(v??null))",
            code
        ))?;
        p.finish::<String>()
    });
    match result {
        Ok(s) if s.len() <= MAX => println!("{}", json!({"result":s})),
        _ => println!(
            "{}",
            json!({"error":"Invalid JS, rejected operation or oversized result"})
        ),
    }
}

pub struct Worker {
    #[cfg(windows)]
    _child: windows_worker::Child,
    #[cfg(not(windows))]
    child: std::process::Child,
    #[cfg(windows)]
    input: std::io::PipeWriter,
    #[cfg(not(windows))]
    input: std::process::ChildStdin,
    rx: mpsc::Receiver<String>,
}
#[cfg(not(windows))]
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
// The worker waits for stdin. Install the limits before sending any source.
#[cfg(windows)]
fn job() -> Result<std::os::windows::io::OwnedHandle, String> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::JobObjects::*;
    let error = || format!("Code Mode job failed: {}", std::io::Error::last_os_error());
    // SAFETY: unnamed job with default security. Transfer its only handle to
    // OwnedHandle and keep it alive for exactly the lifetime of the worker.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return Err(error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.ProcessMemoryLimit = 192 * 1024 * 1024;
    // SAFETY: the job remains owned for the call, and limits has the
    // exact structure and length required by JobObjectExtendedLimitInformation.
    unsafe {
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(error());
        }
    }
    Ok(job)
}

fn spawn() -> Result<Worker, String> {
    #[cfg(not(test))]
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(test)]
    let executable =
        option_env!("CARGO_BIN_EXE_ce-ade").ok_or("Run the connector integration tests")?;
    #[cfg(windows)]
    let (child, input, output) = windows_worker::launch(std::path::Path::new(&executable))?;
    #[cfg(not(windows))]
    let (child, input, output) = {
    let mut child = Command::new(executable)
        .arg("--ce-ade-code-worker")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let input = child.stdin.take().ok_or("Worker input")?;
    let output = child.stdout.take().ok_or("Worker output")?;
    (child, input, output)
    };
    let mut out = std::io::BufReader::new(output);
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        while let Some(s) = line(&mut out, MAX * 4) {
            if tx.send(s).is_err() {
                break;
            }
        }
    });
    Ok(Worker {
        #[cfg(windows)]
        _child: child,
        #[cfg(not(windows))]
        child,
        input,
        rx,
    })
}

#[cfg(test)]
pub fn execute(
    code: &str,
    check: &dyn Fn() -> Result<(), String>,
    call: impl FnMut(&Value) -> Result<Value, String>,
) -> Result<Value, String> {
    execute_in(&mut None, code, check, call)
}

pub fn execute_in(
    slot: &mut Option<Worker>,
    code: &str,
    check: &dyn Fn() -> Result<(), String>,
    mut call: impl FnMut(&Value) -> Result<Value, String>,
) -> Result<Value, String> {
    if code.len() > MAX {
        return Err("Source exceeds 64 KiB".into());
    }
    check()?;
    let start = Instant::now();
    let mut worker = match slot.take() {
        Some(w) => w,
        None => spawn().map_err(|e| format!("Worker unavailable: {e}"))?,
    };
    let result = (|| {
        let input = &mut worker.input;
        let rx = &worker.rx;
        writeln!(input, "{}", json!(code)).map_err(|e| e.to_string())?;
        let mut bytes = 0;
        let mut count = 0;
        loop {
            check()?;
            if start.elapsed().as_secs() >= 30 {
                return Err("Execution timed out".into());
            }
            let s = match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(s) => s,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("Worker disconnected".into()),
            };
            let msg: Value = serde_json::from_str(&s).map_err(|e| e.to_string())?;
            if let Some(s) = msg["result"].as_str() {
                if s.len() > MAX {
                    return Err("Result exceeds 64 KiB".into());
                }
                return serde_json::from_str(s).map_err(|e| e.to_string());
            }
            if let Some(e) = msg["error"].as_str() {
                return Err(e.to_owned());
            }
            count += 1;
            if count > 100 {
                return Err("Operation limit exceeded".into());
            }
            let raw = msg["call"].as_str().ok_or("Invalid request")?;
            if raw.len() > MAX {
                return Err("Connector request exceeds 64 KiB".into());
            }
            bytes += raw.len();
            if bytes > 8 * 1024 * 1024 {
                return Err("Intermediate data limit exceeded".into());
            }
            let request: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
            let answer = call(&request)?.to_string();
            bytes += answer.len() + 1;
            if bytes > 8 * 1024 * 1024 {
                return Err("Intermediate data limit exceeded".into());
            }
            writeln!(input, "{answer}").map_err(|e| e.to_string())?;
        }
    })();
    if result.is_ok() {
        check()?;
        *slot = Some(worker);
    }
    result
}
