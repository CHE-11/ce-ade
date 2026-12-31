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

    let mut node = Command::new("node")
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
    let sent = writeln!(input, "{}", sources);
    if sent.is_err() {
        drop(input);
    }
    let status = node.wait()?;
    sent?;
    Ok(status.code().unwrap_or(1))
}
