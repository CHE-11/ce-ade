//! A private byte stream between ce-ade's window and its daemon.
//!
//! Windows uses a named pipe that only this user can open, and only from this computer.
//! Other systems use a socket inside a folder that only this user can read.
use std::io;
use std::path::Path;

/// The address for one profile. Each settings folder gets its own, so the debug build, the
/// installed app and tests never reach each other's daemon.
pub fn address(home: &Path, role: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(home.to_string_lossy().to_lowercase().as_bytes());
    let id: String = digest.iter().take(12).map(|byte| format!("{byte:02x}")).collect();
    if cfg!(windows) {
        format!(r"\\.\pipe\ce-ade-{role}-{id}")
    } else {
        home.join(format!("{role}.sock")).to_string_lossy().into_owned()
    }
}

#[cfg(windows)]
pub use windows::{Listener, Stream};
#[cfg(unix)]
pub use unix::{Listener, Stream};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::io::{Read, Write};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::*;
    use windows_sys::Win32::Security::Authorization::*;
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::*;
    use windows_sys::Win32::System::IO::*;
    use windows_sys::Win32::System::Pipes::*;
    use windows_sys::Win32::System::Threading::*;

    const BUFFER: u32 = 64 * 1024;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
        if raw.is_null() || raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a fresh handle that nothing else owns.
        Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
    }

    fn event() -> io::Result<OwnedHandle> {
        // SAFETY: an unnamed manual-reset event with default security.
        owned(unsafe { CreateEventW(null(), 1, 0, null()) })
    }

    /// One end of a pipe. A synchronous handle would make a waiting read block every write, so
    /// both directions use overlapped calls. Each clone has its own event.
    pub struct Stream {
        pipe: Arc<OwnedHandle>,
        closed: Arc<AtomicBool>,
        event: OwnedHandle,
    }

    impl Stream {
        fn new(pipe: OwnedHandle) -> io::Result<Self> {
            Ok(Self { pipe: Arc::new(pipe), closed: Arc::default(), event: event()? })
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self { pipe: self.pipe.clone(), closed: self.closed.clone(), event: event()? })
        }

        pub fn connect(address: &str) -> io::Result<Self> {
            let name = wide(address);
            let end = Instant::now() + Duration::from_secs(2);
            loop {
                // The server may identify this user but never act as them.
                // SAFETY: `name` is NUL-terminated and outlives the call.
                let raw = unsafe {
                    CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, null(), OPEN_EXISTING,
                        FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, null_mut())
                };
                match owned(raw) {
                    Ok(pipe) => return Self::new(pipe),
                    // Every instance is taken for the moment between two accepts.
                    Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => return Err(error),
                }
            }
        }

        /// The process at the other end, as Windows recorded it.
        pub fn peer(&self, server: bool) -> io::Result<u32> {
            let mut pid = 0;
            // SAFETY: the pipe stays open for the call and `pid` is a valid u32.
            let ok = unsafe {
                if server { GetNamedPipeServerProcessId(self.pipe.as_raw_handle(), &mut pid) }
                else { GetNamedPipeClientProcessId(self.pipe.as_raw_handle(), &mut pid) }
            };
            if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(pid) }
        }

        /// Ends waiting reads and writes on every clone.
        pub fn close(&self) {
            self.closed.store(true, Ordering::SeqCst);
            // SAFETY: the handle is open. A null pointer means every pending call on it.
            unsafe { CancelIoEx(self.pipe.as_raw_handle(), null()) };
        }

        /// Runs one call and waits for it, so its buffer always outlives it.
        fn run(&self, call: impl FnOnce(HANDLE, *mut OVERLAPPED) -> i32) -> io::Result<usize> {
            if self.closed.load(Ordering::SeqCst) {
                return Err(io::Error::from_raw_os_error(ERROR_BROKEN_PIPE as i32));
            }
            let pipe = self.pipe.as_raw_handle();
            let mut state = OVERLAPPED { hEvent: self.event.as_raw_handle(), ..Default::default() };
            if call(pipe, &mut state) == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                    return Err(error);
                }
            }
            let mut moved = 0;
            loop {
                // SAFETY: `state` belongs to the call just started and stays here until it finishes.
                if unsafe { GetOverlappedResultEx(pipe, &state, &mut moved, 250, 0) } != 0 {
                    return Ok(moved as usize);
                }
                let error = io::Error::last_os_error();
                if !matches!(error.raw_os_error().map(|code| code as u32), Some(WAIT_TIMEOUT | ERROR_IO_INCOMPLETE)) {
                    return Err(error);
                }
                // `close` can run just before this call starts, and then it has nothing to cancel.
                if self.closed.load(Ordering::SeqCst) {
                    // SAFETY: cancels only the call that uses `state`.
                    unsafe { CancelIoEx(pipe, &state) };
                }
            }
        }
    }

    impl Read for Stream {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let length = buffer.len().min(u32::MAX as usize) as u32;
            // SAFETY: `run` waits for the call, so `buffer` is valid and exclusive throughout.
            let result = self.run(|pipe, state| unsafe { ReadFile(pipe, buffer.as_mut_ptr(), length, null_mut(), state) });
            match result {
                Err(error) if matches!(error.raw_os_error().map(|code| code as u32),
                    Some(ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED | ERROR_OPERATION_ABORTED)) => Ok(0),
                other => other,
            }
        }
    }

    impl Write for Stream {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            let length = buffer.len().min(BUFFER as usize) as u32;
            // SAFETY: as in `read`.
            self.run(|pipe, state| unsafe { WriteFile(pipe, buffer.as_ptr(), length, null_mut(), state) })
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// `D:P(A;;GA;;;<this user>)`: full access for this user and nobody else, nothing inherited.
    struct Security(PSECURITY_DESCRIPTOR);

    // SAFETY: the descriptor is private to this value and nothing changes it after `new`.
    unsafe impl Send for Security {}

    impl Drop for Security {
        fn drop(&mut self) {
            // SAFETY: allocated by the conversion call in `new`.
            unsafe { LocalFree(self.0) };
        }
    }

    impl Security {
        fn new() -> io::Result<Self> {
            let failed = || Err(io::Error::last_os_error());
            // SAFETY: every pointer is to a live local. The token buffer is u64 aligned, which
            // TOKEN_USER needs, and as large as Windows asked for.
            unsafe {
                let mut token = null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return failed();
                }
                let token = owned(token)?;
                let mut size = 0;
                GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
                let mut buffer = vec![0u64; (size as usize).div_ceil(8).max(1)];
                if GetTokenInformation(token.as_raw_handle(), TokenUser, buffer.as_mut_ptr().cast(), size, &mut size) == 0 {
                    return failed();
                }
                let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
                let mut text = null_mut();
                if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                    return failed();
                }
                let length = (0..).take_while(|index| *text.add(*index) != 0).count();
                let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
                LocalFree(text.cast());
                let rule = wide(&format!("D:P(A;;GA;;;{sid})"));
                let mut descriptor = null_mut();
                if ConvertStringSecurityDescriptorToSecurityDescriptorW(rule.as_ptr(), SDDL_REVISION_1, &mut descriptor, null_mut()) == 0 {
                    return failed();
                }
                Ok(Self(descriptor))
            }
        }
    }

    pub struct Listener {
        name: Vec<u16>,
        security: Security,
        /// Always one instance waiting, so nobody else can take the name between two clients.
        next: Stream,
    }

    impl Listener {
        /// Fails when another daemon already owns this address.
        pub fn bind(address: &str) -> io::Result<Self> {
            let name = wide(address);
            let security = Security::new()?;
            let next = instance(&name, &security, true)?;
            Ok(Self { name, security, next })
        }

        pub fn accept(&mut self) -> io::Result<Stream> {
            // SAFETY: `run` keeps the OVERLAPPED alive until the connection completes.
            match self.next.run(|pipe, state| unsafe { ConnectNamedPipe(pipe, state) }) {
                Ok(_) => {}
                Err(error) if error.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) => {}
                Err(error) => {
                    // The client left before it was accepted. Offer a fresh instance.
                    self.next = instance(&self.name, &self.security, false)?;
                    return Err(error);
                }
            }
            let fresh = instance(&self.name, &self.security, false)?;
            Ok(std::mem::replace(&mut self.next, fresh))
        }
    }

    fn instance(name: &[u16], security: &Security, first: bool) -> io::Result<Stream> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: security.0,
            bInheritHandle: 0,
        };
        let only = if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        // SAFETY: the name is NUL-terminated and the security descriptor outlives the call.
        Stream::new(owned(unsafe {
            CreateNamedPipeW(name.as_ptr(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | only,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES, BUFFER, BUFFER, 0, &attributes)
        })?)
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::io::{Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};

    pub struct Stream(UnixStream);

    impl Stream {
        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self(self.0.try_clone()?))
        }

        pub fn connect(address: &str) -> io::Result<Self> {
            Ok(Self(UnixStream::connect(address)?))
        }

        #[cfg(target_os = "linux")]
        pub fn peer(&self, _server: bool) -> io::Result<u32> {
            let mut value = libc::ucred { pid: 0, uid: 0, gid: 0 };
            let mut size = size_of::<libc::ucred>() as libc::socklen_t;
            // SAFETY: `value` and `size` match what SO_PEERCRED writes.
            let result = unsafe {
                libc::getsockopt(self.0.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut value).cast(), &mut size)
            };
            if result == 0 { Ok(value.pid as u32) } else { Err(io::Error::last_os_error()) }
        }

        #[cfg(target_os = "macos")]
        pub fn peer(&self, _server: bool) -> io::Result<u32> {
            let mut value: libc::pid_t = 0;
            let mut size = size_of::<libc::pid_t>() as libc::socklen_t;
            // SAFETY: `value` and `size` match what LOCAL_PEERPID writes.
            let result = unsafe {
                libc::getsockopt(self.0.as_raw_fd(), libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&raw mut value).cast(), &mut size)
            };
            if result == 0 { Ok(value as u32) } else { Err(io::Error::last_os_error()) }
        }

        pub fn close(&self) {
            let _ = self.0.shutdown(std::net::Shutdown::Both);
        }
    }

    impl Read for Stream {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.0.read(buffer)
        }
    }

    impl Write for Stream {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            self.0.write(buffer)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }

    pub struct Listener {
        socket: UnixListener,
        /// Holds the lock that makes this the only daemon. The system drops it on a crash.
        _lock: std::fs::File,
    }

    impl Listener {
        pub fn bind(address: &str) -> io::Result<Self> {
            let path = Path::new(address);
            if let Some(folder) = path.parent() {
                std::fs::create_dir_all(folder)?;
                std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
            }
            let lock = std::fs::File::create(path.with_extension("lock"))?;
            // SAFETY: the descriptor stays open in `lock`.
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
                return Err(io::Error::last_os_error());
            }
            // With the lock held, a socket file here can only be left over from a crash.
            let _ = std::fs::remove_file(path);
            Ok(Self { socket: UnixListener::bind(path)?, _lock: lock })
        }

        pub fn accept(&mut self) -> io::Result<Stream> {
            Ok(Stream(self.socket.accept()?.0))
        }
    }
}
