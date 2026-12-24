use std::path::Path;
use std::process::{Child, Command, Output, Stdio};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub(crate) struct GitOutput {
    pub status: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl GitOutput {
    pub(crate) fn success(&self) -> bool {
        self.status == Some(0)
    }

    pub(crate) fn from_output(output: Output) -> Self {
        Self {
            status: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        }
    }
}

pub(crate) fn prepare(dir: &Path, args: &[&str], interactive: bool) -> Command {
    let mut command = Command::new("git");
    // A timestamp-only change can make diff refresh the index even when
    // optional locks are disabled. Keep the override local to this invocation.
    if args.first() == Some(&"diff") {
        command.args(["-c", "diff.autoRefreshIndex=false"]);
    }
    // Skip optional status refreshes. Git still takes required locks for writes.
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Interactive sign-in has to be able to open the Git Credential Manager window.
    if !interactive {
        command.env("GIT_TERMINAL_PROMPT", "0");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }
    }

    command
}

fn map_start_error(error: std::io::Error, dir: &Path) -> String {
    if error.kind() == std::io::ErrorKind::NotFound && dir.is_dir() {
        "git was not found on PATH".to_string()
    } else {
        format!("Failed to start git: {error}")
    }
}

pub(crate) fn spawn_git(dir: &Path, args: &[&str], interactive: bool) -> Result<Child, String> {
    prepare(dir, args, interactive)
        .spawn()
        .map_err(|error| map_start_error(error, dir))
}

pub(crate) fn stop_process(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("taskkill");
        command
            .args(["/PID", &pid.to_string(), "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = command.status();
    }

    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .status();
    }
}

pub(crate) fn git_output(dir: &Path, args: &[&str]) -> Result<GitOutput, String> {
    let output = network_command(dir, args)?
        .output()
        .map_err(|error| map_start_error(error, dir))?;
    Ok(GitOutput::from_output(output))
}

pub fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let stdout = git_stdout(dir, args)?;
    Ok(String::from_utf8_lossy(&stdout).into_owned())
}

fn network_command(dir: &Path, args: &[&str]) -> Result<Command, String> {
    let push = match args.first().copied() {
        Some("push") => true,
        Some("fetch" | "ls-remote" | "pull") => false,
        _ => return Ok(prepare(dir, args, false)),
    };
    let Some(token) = super::sync_token::read()? else {
        return Ok(prepare(dir, args, false));
    };
    let mut command = prepare(dir, &[], false);
    let remote = args.iter().skip(1).find(|arg| !arg.starts_with('-')).copied();
    let default_remote;
    let remote = match remote {
        Some(name) => name,
        None if push => {
            let branch = git(dir, &["symbolic-ref", "HEAD"])?;
            default_remote = git(dir, &["for-each-ref", "--format=%(push:remotename)", branch.trim()])?;
            if default_remote.trim().is_empty() {
                return Err("Cannot determine the push remote for token sync.".into());
            }
            default_remote.trim()
        }
        None => "origin",
    };
    super::sync_token::configure(&mut command, dir, remote, push, &token)?;
    command.args(args);
    if push && args.len() == 1 {
        command.arg(remote);
    }
    Ok(command)
}

pub(crate) fn git_with_timeout(
    dir: &Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<String, String> {
    use std::io::Read;

    let mut child = network_command(dir, args)?
        .spawn()
        .map_err(|error| map_start_error(error, dir))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_thread = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut reader) = stdout {
            let _ = reader.read_to_end(&mut bytes);
        }
        bytes
    });
    let err_thread = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut reader) = stderr {
            let _ = reader.read_to_end(&mut bytes);
        }
        bytes
    });

    let command_name = args.first().copied().unwrap_or("git");
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > timeout => {
                stop_process(child.id());
                let _ = child.wait();
                let _ = out_thread.join();
                let _ = err_thread.join();
                return Err(format!(
                    "git {command_name} failed: timed out after {}s",
                    timeout.as_secs()
                ));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(40)),
            Err(error) => {
                stop_process(child.id());
                let _ = child.wait();
                let _ = out_thread.join();
                let _ = err_thread.join();
                return Err(format!("Failed to wait for git {command_name}: {error}"));
            }
        }
    };

    let out_bytes = out_thread.join().unwrap_or_default();
    let err_bytes = err_thread.join().unwrap_or_default();
    if status.success() {
        return Ok(String::from_utf8_lossy(&out_bytes).into_owned());
    }

    let stderr = String::from_utf8_lossy(&err_bytes).trim().to_string();
    let stdout = String::from_utf8_lossy(&out_bytes).trim().to_string();
    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("exit {status}")
    };
    Err(format!("git {command_name} failed: {detail}"))
}

/// Stdout bytes, so a binary patch is not damaged by a text conversion.
pub(crate) fn git_stdout(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = network_command(dir, args)?
        .output()
        .map_err(|error| map_start_error(error, dir))?;
    if output.status.success() {
        return Ok(output.stdout);
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("exit {}", output.status)
    };
    let command_name = args.first().copied().unwrap_or("git");
    Err(format!("git {command_name} failed: {detail}"))
}

pub fn git_available() -> bool {
    let mut command = Command::new("git");
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

pub fn dir_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}
