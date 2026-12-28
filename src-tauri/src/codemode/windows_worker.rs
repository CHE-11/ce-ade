//! Start the worker in a capability-free AppContainer. No shared profile, ACL edits
//! or fallback to the desktop token. The job is attached at creation.
use std::{
    io::{self, PipeReader, PipeWriter},
    os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation},
    Security::{FreeSid, SECURITY_CAPABILITIES},
    System::Threading::*,
};

#[link(name = "userenv")]
unsafe extern "system" {
    fn CreateAppContainerProfile(name: *const u16, display: *const u16, description: *const u16,
        capabilities: *const std::ffi::c_void, count: u32, sid: *mut *mut std::ffi::c_void) -> i32;
    fn DeleteAppContainerProfile(name: *const u16) -> i32;
}

pub struct Child {
    job: OwnedHandle,
    process: OwnedHandle,
    _profile: Profile,
}
impl Drop for Child {
    fn drop(&mut self) {
        // SAFETY: both handles are held until the wait completes.
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.job.as_raw_handle(), 1);
            WaitForSingleObject(self.process.as_raw_handle(), 1000);
        }
    }
}

struct Sid(*mut std::ffi::c_void);
impl Drop for Sid {
    fn drop(&mut self) {
        // SAFETY: owned SID returned by CreateAppContainerProfile.
        unsafe { FreeSid(self.0); }
    }
}
struct Profile(Vec<u16>);
impl Drop for Profile {
    fn drop(&mut self) {
        // SAFETY: constructed only for a newly created, randomly named profile.
        unsafe {
            DeleteAppContainerProfile(self.0.as_ptr());
        }
    }
}

struct Attributes(Vec<usize>);
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: constructed only after successful initialization.
        unsafe { DeleteProcThreadAttributeList(self.0.as_mut_ptr().cast()); }
    }
}

pub fn launch(exe: &Path) -> Result<(Child, PipeWriter, PipeReader), String> {
    launch_with_args(exe, "ce-ade.exe --ce-ade-code-worker")
}

pub(super) fn launch_with_args(exe: &Path, command: &str) -> Result<(Child, PipeWriter, PipeReader), String> {
    let job = super::job()?;
    let (stdin, input) = io::pipe().map_err(|e| e.to_string())?;
    let (output, stdout) = io::pipe().map_err(|e| e.to_string())?;
    let handles = [stdin.as_raw_handle(), stdout.as_raw_handle()];
    let jobs = [job.as_raw_handle()];
    let name: Vec<_> = format!("ce-ade.worker.{}\0", uuid::Uuid::new_v4()).encode_utf16().collect();
    let application: Vec<_> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut args: Vec<_> = command.encode_utf16().chain([0]).collect();
    // Windows uses these entries to redirect the profile inside the container.
    // Keep provider secrets, PATH and the rest of the desktop environment out.
    let mut env = Vec::new();
    for key in ["APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "windir"] {
        let value = std::env::var_os(key).ok_or_else(|| format!("Missing {key}"))?;
        env.extend(key.encode_utf16());
        env.push(b'=' as u16);
        env.extend(value.encode_wide());
        env.push(0);
    }
    env.push(0);
    let error = || format!("AppContainer launch: {}", io::Error::last_os_error());
    // SAFETY: each buffer remains live through CreateProcessW. Only the two
    // child pipe ends are inheritable and listed. No source has been sent.
    unsafe {
        let mut ptr = null_mut();
        let hr = CreateAppContainerProfile(name.as_ptr(), name.as_ptr(), name.as_ptr(), null(), 0, &mut ptr);
        if hr < 0 || ptr.is_null() {
            return Err(format!("AppContainer SID unavailable ({hr:#x})"));
        }
        let profile = Profile(name);
        let sid = Sid(ptr);
        let security = SECURITY_CAPABILITIES { AppContainerSid: sid.0, ..Default::default() };
        for handle in handles {
            if SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) == 0 {
                return Err(error());
            }
        }
        let mut bytes = 0;
        InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut bytes);
        if bytes == 0 { return Err(error()); }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        if InitializeProcThreadAttributeList(list, 3, 0, &mut bytes) == 0 {
            return Err(format!("attribute sizing: {}", error()));
        }
        let _attributes = Attributes(storage);
        for (attr, value, len) in [
            (PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, std::ptr::from_ref(&security).cast(), size_of_val(&security)),
            (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_ptr().cast(), size_of_val(&handles)),
            (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), size_of_val(&jobs)),
        ] {
            if UpdateProcThreadAttribute(list, 0, attr as usize, value, len, null_mut(), null()) == 0 {
                return Err(format!("attribute {attr}: {}", error()));
            }
        }
        let mut startup = STARTUPINFOEXW::default();
        startup.lpAttributeList = list;
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = handles[0];
        startup.StartupInfo.hStdOutput = handles[1];
        startup.StartupInfo.hStdError = handles[1];
        let mut info = PROCESS_INFORMATION::default();
        if CreateProcessW(application.as_ptr(), args.as_mut_ptr(), null(), null(), 1,
            CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(), null(), &startup.StartupInfo, &mut info) == 0 {
            return Err(format!("CreateProcessW: {}", error()));
        }
        let _thread = OwnedHandle::from_raw_handle(info.hThread);
        let process = OwnedHandle::from_raw_handle(info.hProcess);
        Ok((Child { job, process, _profile: profile }, input, output))
    }
}

#[test]
#[ignore = "launched only by codemode_os_restrictions inside the worker container"]
fn container_probe() {
    use std::{fs::File, io::ErrorKind, net::{SocketAddr, TcpStream}, time::Duration};
    let mut address = String::new();
    std::io::stdin().read_line(&mut address).unwrap();
    let address: SocketAddr = address.trim().parse().unwrap();
    assert!(address.ip().is_loopback());
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    assert_eq!(File::open(file).unwrap_err().kind(), ErrorKind::PermissionDenied);
    let blocked = TcpStream::connect_timeout(&address, Duration::from_secs(2)).unwrap_err();
    assert!(matches!(blocked.kind(), ErrorKind::PermissionDenied | ErrorKind::TimedOut), "{blocked}");
    println!("OS_PROBE_BLOCKED_BOTH");
}

#[test]
fn codemode_os_restrictions() {
    use std::{io::{Read, Write}, net::{TcpListener, TcpStream}, time::Duration};
    if option_env!("CARGO_BIN_EXE_ce-ade").is_none() { return; }
    // Control both resources from the unrestricted test process first.
    std::fs::File::open(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let _control = TcpStream::connect(address).unwrap();
    let _accepted = listener.accept().unwrap();
    let exe = std::env::current_exe().unwrap();
    let (_child, mut input, output) = launch_with_args(&exe,
        "codemode.exe --ignored --exact executor::windows_worker::container_probe --nocapture").unwrap();
    writeln!(input, "{address}").unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut log = String::new();
        let _ = output.take(16384).read_to_string(&mut log);
        let _ = tx.send(log);
    });
    let log = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(log.contains("OS_PROBE_BLOCKED_BOTH"), "{log}");
}

#[test]
fn codemode_worker_has_container_token_and_job() {
    use windows_sys::Win32::{Security::*, System::JobObjects::IsProcessInJob};
    let Some(exe) = option_env!("CARGO_BIN_EXE_ce-ade") else { return };
    let (child, _input, _output) = launch(Path::new(exe)).unwrap();
    // SAFETY: query handles stay live and TokenIsAppContainer returns a DWORD.
    unsafe {
        let mut raw = null_mut();
        assert_ne!(OpenProcessToken(child.process.as_raw_handle(), TOKEN_QUERY, &mut raw), 0);
        let token = OwnedHandle::from_raw_handle(raw);
        let mut value = 0u32;
        let mut size = 0;
        assert_ne!(GetTokenInformation(token.as_raw_handle(), TokenIsAppContainer,
            std::ptr::from_mut(&mut value).cast(), 4, &mut size), 0);
        assert_eq!(value, 1);
        let mut assigned = 0;
        assert_ne!(IsProcessInJob(child.process.as_raw_handle(), child.job.as_raw_handle(), &mut assigned), 0);
        assert_ne!(assigned, 0);
    }
}
