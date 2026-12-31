//! Run the same Node host as a checkout without requiring the checkout at runtime.
use std::env;
use std::io::{self, Write};
use std::process::{Command, Stdio};

pub fn run() -> io::Result<i32> {
    // Release builds use the GUI subsystem. Only the public CLI should join the terminal.
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn AttachConsole(process_id: u32) -> i32;
        }
        // SAFETY: ATTACH_PARENT_PROCESS takes no pointers. Debug builds already have a console.
        unsafe { AttachConsole(u32::MAX) };
    }

    Ok(execute(None)?.status.code().unwrap_or(1))
}

pub(crate) fn manage(directory: &std::path::Path, command: serde_json::Value) -> Result<serde_json::Value, String> {
    let output = execute(Some(serde_json::json!({"directory": directory, "command": command})))
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().chars().take(800).collect());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "Invalid workspace host reply.".to_string())
}

fn execute(management: Option<serde_json::Value>) -> io::Result<std::process::Output> {
    let mut command = Command::new("node");
    if let Some(request) = &management {
        command.current_dir(env::current_exe()?.parent().unwrap())
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
            .env_remove("CE_ADE_RELAY_ENROLLMENT")
            .stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        }
        if request["command"]["action"] == "run" {
            command.arg("--no-warnings");
        }
    }
    let mut node = command
        .args(["--input-type=module", "--eval", include_str!("daemon_cli.mjs"), "--"])
        .arg(env::current_exe()?)
        .args(env::args_os().skip(2))
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                io::Error::new(error.kind(), "Install Node.js 24 and make sure node is on PATH.")
            } else {
                error
            }
        })?;

    // Send one line over a pipe instead of exceeding the Windows command line limit.
    let sources = serde_json::json!({
        "scripts/ce-ade-daemon.mjs": include_str!("../../scripts/ce-ade-daemon.mjs"),
        "companion/src/lib/relay.ts": include_str!("../../companion/src/lib/relay.ts"),
        "companion/src/lib/protocol.ts": include_str!("../../companion/src/lib/protocol.ts"),
        "companion/src/lib/web-push.ts": include_str!("../../companion/src/lib/web-push.ts"),
    });
    // Take ownership so wait() doesn't close the pipe while the host is running.
    let mut input = node.stdin.take().unwrap();
    let sent = writeln!(input, "{}", serde_json::json!({ "sources": sources, "management": management }));
    if sent.is_err() {
        drop(input);
    }
    let result = node.wait_with_output()?;
    sent?;
    Ok(result)
}
