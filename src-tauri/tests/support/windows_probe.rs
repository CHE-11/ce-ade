#[path = "../../src/codemode/windows_worker.rs"]
mod windows_worker;

use std::{io::Read, os::windows::io::{FromRawHandle, OwnedHandle}, path::Path, time::{Instant, Duration}};
use windows_sys::Win32::System::JobObjects::*;

fn job() -> Result<OwnedHandle, String> {
    // SAFETY: private job with no breakaway. Handle ownership immediately transferred.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {return Err(std::io::Error::last_os_error().to_string())}
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        limits.BasicLimitInformation.ActiveProcessLimit = 16;
        if SetInformationJobObject(raw,JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),size_of_val(&limits) as u32)==0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(job)
    }
}

fn probe(exe:&Path, args:&str)->Result<String,String> {
    let (_child, input, output) = windows_worker::launch_with_args(exe, &format!("\"{}\" {args}",exe.display()))?;
    drop(input);
    let (tx,rx)=std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut data=Vec::new();
        let _=output.take(8192).read_to_end(&mut data);
        let _=tx.send(String::from_utf8_lossy(&data).trim().to_owned());
    });
    rx.recv_timeout(Duration::from_secs(10)).map_err(|e|e.to_string())
}

#[test]
fn descendants_run_in_private_job() {
    let cmd = Path::new(r"C:\Windows\System32\cmd.exe");
    // Starting a child does not require directory listing or traversal via cd.
    // Exercise the nested command directly in the inherited AppContainer and job.
    let output = probe(cmd, r"/d /c echo parent& C:\Windows\System32\cmd.exe /d /c echo child").unwrap();
    let mut lines = output.lines();
    assert_eq!(lines.next(), Some("parent"), "worker cmd failed: {output}");
    assert_eq!(lines.next(), Some("child"), "nested cmd failed: {output}");
    assert_eq!(lines.next(), None, "unexpected child output: {output}");
}

pub fn measure() {
    let cmd = Path::new(r"C:\Windows\System32\cmd.exe");
    let mut native=vec![];
    let mut isolated=vec![];
    for _ in 0..10 {
        let start=Instant::now();
        let result=std::process::Command::new(cmd).args(["/d","/c","echo","ok"]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&result.stdout).trim(),"ok");
        native.push(start.elapsed().as_millis());
        let start=Instant::now();
        let result=probe(cmd,"/d /c echo ok");
        isolated.push(start.elapsed().as_millis());
        if result.as_deref()!=Ok("ok"){println!("AppContainer failed: {result:?}");break;}
    }
    println!("Cold cmd in ms. Native {native:?}, AppContainer including profile {isolated:?}");
    for (exe,args) in [
        (r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe","-NoProfile -NonInteractive -Command Write-Output OK"),
        (r"C:\Program Files\Git\cmd\git.exe","--version"),
        (r"C:\nvm4w\nodejs\node.exe","--version"),
    ] {
        if Path::new(exe).is_file(){println!("{exe}: {:?}",probe(Path::new(exe),args));}
    }
}
