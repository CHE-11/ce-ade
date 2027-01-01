use serde::Serialize;

#[cfg(windows)]
pub(crate) type Owners = std::collections::HashMap<u32, String>;

#[cfg(windows)]
static TASK_SERVERS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<u32, (u64, String)>>> =
    std::sync::LazyLock::new(Default::default);

#[cfg(windows)]
pub(crate) fn note_tasks_mcp(pid: u32, project: &str) {
    if let Ok(mut servers) = TASK_SERVERS.lock() {
        // Windows FILETIME counts 100 ns intervals since 1601.
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let observed = 116444736000000000 + (now.as_nanos() / 100) as u64;
        if servers.len() >= 256 && !servers.contains_key(&pid) {
            if let Some(oldest) = servers.iter().min_by_key(|(_, v)| v.0).map(|(k, _)| *k) {
                servers.remove(&oldest);
            }
        }
        servers.insert(pid, (observed, format!("MCP tasks · {}", project.chars().take(512).collect::<String>())));
    }
}

#[cfg(windows)]
fn marker_name(pid: u32, role: &str) -> Vec<u16> {
    format!("Local\\ce-ade-mcp-{pid}-{role}\0").encode_utf16().collect()
}

// Lifetime follows the server. No command line inspection or extra worker.
#[cfg(windows)]
pub(crate) fn mark_mcp(role: &str) -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    let name = marker_name(std::process::id(), role);
    // SAFETY: name is NUL terminated and the returned handle has one owner.
    unsafe {
        let handle = windows_sys::Win32::System::Threading::CreateEventW(
            std::ptr::null(), 0, 0, name.as_ptr(),
        );
        (!handle.is_null()).then(|| OwnedHandle::from_raw_handle(handle))
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    pid: u32,
    name: String,
    cpu_percent: Option<f64>,
    resident_bytes: Option<u64>,
    parent_pid: Option<u32>,
    owner: Option<String>,
    idle_seconds: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pid: u32,
    debug: bool,
    system_cpu_percent: Option<f64>,
    system_memory_used: Option<u64>,
    system_memory_total: Option<u64>,
    app_gpu_percent: Option<f64>,
    system_gpu_percent: Option<f64>,
    gpu_note: String,
    gpu_disabled_by_environment: bool,
    processes: Vec<ProcessUsage>,
    note: String,
}

#[tauri::command]
pub async fn usage_snapshot() -> Result<UsageSnapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut snapshot = sample()?;
        snapshot.gpu_disabled_by_environment = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
            .unwrap_or_default()
            .split_whitespace()
            .any(|flag| flag.trim_matches('"') == "--disable-gpu");
        Ok(snapshot)
    })
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(windows)]
fn sample() -> Result<UsageSnapshot, String> {
    windows::sample()
}

#[cfg(not(windows))]
fn sample() -> Result<UsageSnapshot, String> {
    Ok(UsageSnapshot {
        pid: std::process::id(),
        debug: cfg!(debug_assertions),
        system_cpu_percent: None,
        system_memory_used: None,
        system_memory_total: None,
        app_gpu_percent: None,
        system_gpu_percent: None,
        gpu_note: "GPU counters are available on Windows only.".into(),
        gpu_disabled_by_environment: false,
        processes: Vec::new(),
        note: "Native resource sampling is currently available on Windows. UI responsiveness is measured in this window.".into(),
    })
}

#[cfg(windows)]
mod windows {
    use super::{ProcessUsage, UsageSnapshot};
    use std::collections::{HashMap, HashSet};
    use std::mem::size_of;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn ticks(self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }
    }

    #[repr(C)]
    struct ProcessEntry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        name: [u16; 260],
    }

    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatus {
        size: u32,
        load: u32,
        total: u64,
        available: u64,
        total_page: u64,
        available_page: u64,
        total_virtual: u64,
        available_virtual: u64,
        extended: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemory {
        size: u32,
        faults: u32,
        peak_working: usize,
        working: usize,
        peak_paged: usize,
        paged: usize,
        peak_nonpaged: usize,
        nonpaged: usize,
        pagefile: usize,
        peak_pagefile: usize,
        private: usize,
    }

    #[repr(C)]
    struct CounterValue {
        status: u32,
        value: f64,
    }

    #[repr(C)]
    struct CounterItem {
        name: *const u16,
        value: CounterValue,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snapshot: isize, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snapshot: isize, entry: *mut ProcessEntry) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn CloseHandle(handle: isize) -> i32;
        fn GetProcessTimes(
            handle: isize,
            created: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GlobalMemoryStatusEx(status: *mut MemoryStatus) -> i32;
        fn K32GetProcessMemoryInfo(handle: isize, memory: *mut ProcessMemory, size: u32) -> i32;
    }

    #[link(name = "pdh")]
    unsafe extern "system" {
        fn PdhOpenQueryW(source: *const u16, data: usize, query: *mut usize) -> u32;
        fn PdhAddEnglishCounterW(
            query: usize,
            path: *const u16,
            data: usize,
            counter: *mut usize,
        ) -> u32;
        fn PdhCollectQueryData(query: usize) -> u32;
        fn PdhGetFormattedCounterArrayW(
            counter: usize,
            format: u32,
            size: *mut u32,
            count: *mut u32,
            items: *mut CounterItem,
        ) -> u32;
        fn PdhCloseQuery(query: usize) -> u32;
    }

    struct Handle(isize);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    struct GpuQuery {
        query: usize,
        counter: usize,
    }
    impl Drop for GpuQuery {
        fn drop(&mut self) {
            unsafe {
                PdhCloseQuery(self.query);
            }
        }
    }

    impl GpuQuery {
        fn new() -> Option<Self> {
            let mut query = Self {
                query: 0,
                counter: 0,
            };
            let path: Vec<u16> = "\\GPU Engine(*)\\Utilization Percentage\0"
                .encode_utf16()
                .collect();
            unsafe {
                if PdhOpenQueryW(std::ptr::null(), 0, &mut query.query) != 0 {
                    return None;
                }
                if PdhAddEnglishCounterW(query.query, path.as_ptr(), 0, &mut query.counter) != 0 {
                    return None;
                }
            }
            Some(query)
        }

        fn read(&self, pids: &HashSet<u32>) -> Option<(f64, f64)> {
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return None;
                }
                let mut bytes = 0;
                let mut count = 0;
                if PdhGetFormattedCounterArrayW(
                    self.counter,
                    0x200,
                    &mut bytes,
                    &mut count,
                    std::ptr::null_mut(),
                ) != 0x800007d2
                {
                    return None;
                }
                if bytes == 0 || bytes > 16 * 1024 * 1024 {
                    return None;
                }
                let mut buffer = vec![0_u64; (bytes as usize).div_ceil(8)];
                let capacity = buffer.len() * 8;
                let items = buffer.as_mut_ptr().cast::<CounterItem>();
                if PdhGetFormattedCounterArrayW(self.counter, 0x200, &mut bytes, &mut count, items)
                    != 0
                {
                    return None;
                }
                if count as usize > capacity / size_of::<CounterItem>() {
                    return None;
                }
                let mut system = HashMap::new();
                let mut app = HashMap::new();
                let mut valid = false;
                for item in std::slice::from_raw_parts(items, count as usize) {
                    if item.value.status > 1 || !item.value.value.is_finite() {
                        continue;
                    }
                    let start = item.name as usize;
                    let base = buffer.as_ptr() as usize;
                    if start < base || start >= base + capacity || start % 2 != 0 {
                        continue;
                    }
                    let units =
                        std::slice::from_raw_parts(item.name, (base + capacity - start) / 2);
                    let Some(end) = units.iter().position(|unit| *unit == 0) else {
                        continue;
                    };
                    let name = String::from_utf16_lossy(&units[..end]);
                    let Some((pid, engine)) = gpu_instance(&name) else {
                        continue;
                    };
                    valid = true;
                    let value = item.value.value.max(0.0);
                    *system.entry(engine.to_string()).or_insert(0.0_f64) += value;
                    if pids.contains(&pid) {
                        *app.entry(engine.to_string()).or_insert(0.0_f64) += value;
                    }
                }
                valid.then(|| (busiest(&app), busiest(&system)))
            }
        }
    }

    fn gpu_instance(name: &str) -> Option<(u32, &str)> {
        let rest = name.strip_prefix("pid_")?;
        let (pid, engine) = rest.split_once('_')?;
        Some((pid.parse().ok()?, engine))
    }

    fn busiest(engines: &HashMap<String, f64>) -> f64 {
        engines
            .values()
            .copied()
            .fold(0.0, f64::max)
            .clamp(0.0, 100.0)
    }

    fn percent(current: u64, previous: u64, total: u64) -> Option<f64> {
        (total > 0 && current >= previous)
            .then(|| ((current - previous) as f64 / total as f64 * 100.0).clamp(0.0, 100.0))
    }

    fn mcp_role(pid: u32) -> Option<&'static str> {
        ["browser", "computer", "questions", "swarm"].into_iter().find(|role| {
            let name = super::marker_name(pid, role);
            // SAFETY: NUL terminated name. Only open for synchronization and close immediately.
            unsafe {
                let event = windows_sys::Win32::System::Threading::OpenEventW(0x00100000, 0, name.as_ptr());
                if event.is_null() { return false; }
                windows_sys::Win32::Foundation::CloseHandle(event);
                true
            }
        })
    }

    type Reading = (u64, u64, Instant);

    fn idle_since(previous: Option<&Reading>, birth: u64, ticks: u64, now: Instant) -> Instant {
        previous.filter(|(start, cpu, _)| *start == birth && *cpu == ticks)
            .map_or(now, |(_, _, last)| *last)
    }

    fn attribute(rows: &mut [ProcessUsage], root: u32, owners: &super::Owners, readings: &HashMap<u32, Reading>) {
        let parents: HashMap<_, _> = rows.iter().map(|r| (r.pid, r.parent_pid)).collect();
        for row in rows {
            let mut pid = row.pid;
            let mut labels = Vec::new();
            for _ in 0..parents.len() {
                if pid == root {
                    if row.pid == root { labels.push("ce-ade".to_owned()); }
                    break;
                }
                if let Some(label) = owners.get(&pid) {
                    labels.push(label.clone());
                    if !label.starts_with("MCP ") { break; }
                }
                let Some(&Some(parent)) = parents.get(&pid) else { break };
                // Windows can recycle the PID of a parent that already exited.
                if !matches!((readings.get(&parent), readings.get(&pid)), (Some(p), Some(c)) if p.0 <= c.0) { break; }
                pid = parent;
            }
            if !labels.is_empty() { row.owner = Some(labels.join(" · ")); }
        }
    }

    #[derive(Default)]
    struct Sampler {
        previous: HashMap<u32, Reading>,
        system: Option<(u64, u64)>,
        gpu: Option<GpuQuery>,
        last: Option<Instant>,
        cached: Option<UsageSnapshot>,
    }

    pub fn sample() -> Result<UsageSnapshot, String> {
        static SAMPLER: OnceLock<Mutex<Sampler>> = OnceLock::new();
        let mut state = SAMPLER
            .get_or_init(|| Mutex::new(Sampler::default()))
            .lock()
            .map_err(|_| "Usage sampler lock failed")?;
        if state
            .last
            .is_some_and(|last| last.elapsed().as_millis() < 1000)
        {
            if let Some(cached) = &state.cached {
                return Ok(cached.clone());
            }
        }
        if state.last.is_none_or(|last| last.elapsed().as_secs() > 6) {
            state.previous.clear();
            state.system = None;
            state.gpu = GpuQuery::new();
        }
        let root = std::process::id();
        let mut entry: ProcessEntry = unsafe { std::mem::zeroed() };
        entry.size = size_of::<ProcessEntry>() as u32;
        let snapshot = unsafe { CreateToolhelp32Snapshot(2, 0) };
        if snapshot == -1 {
            return Err("Unable to enumerate app processes".into());
        }
        let snapshot = Handle(snapshot);
        let mut entries = Vec::new();
        unsafe {
            let mut found = Process32FirstW(snapshot.0, &mut entry);
            if found == 0 {
                return Err("Unable to read the process snapshot".into());
            }
            while found != 0 {
                let end = entry
                    .name
                    .iter()
                    .position(|unit| *unit == 0)
                    .unwrap_or(entry.name.len());
                entries.push((
                    entry.pid,
                    entry.parent,
                    String::from_utf16_lossy(&entry.name[..end]),
                ));
                found = Process32NextW(snapshot.0, &mut entry);
            }
        }
        let mut pids = HashSet::from([root]);
        loop {
            let before = pids.len();
            for (pid, parent, _) in &entries {
                if pids.contains(parent) {
                    pids.insert(*pid);
                }
            }
            if pids.len() == before {
                break;
            }
        }
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let system_ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } != 0;
        let total = kernel.ticks() + user.ticks();
        let delta = state
            .system
            .filter(|_| system_ok)
            .map(|(previous, _)| total.saturating_sub(previous))
            .unwrap_or(0);
        let system_cpu = state
            .system
            .filter(|_| system_ok)
            .and_then(|(_, previous_idle)| {
                percent(
                    delta.saturating_sub(idle.ticks().saturating_sub(previous_idle)),
                    0,
                    delta,
                )
            });
        let mut next = HashMap::new();
        let mut processes = Vec::new();
        let mut owners = super::Owners::new();
        crate::terminal::usage_owners(&mut owners);
        crate::agents::usage_owners(&mut owners);
        crate::lsp::usage_owners(&mut owners);
        crate::plugins::services::usage_owners(&mut owners);
        let now = Instant::now();
        let app_name = entries.iter().find(|e| e.0 == root).map(|e| e.2.clone());
        for (pid, parent, name) in entries.into_iter().filter(|(pid, _, _)| pids.contains(pid)) {
            if pid != root && Some(&name) == app_name.as_ref() {
                if let Some(role) = mcp_role(pid) {
                    owners.insert(pid, format!("MCP {role}"));
                }
            }
            let mut row = ProcessUsage {
                parent_pid: (pid != root).then_some(parent),
                owner: None,
                idle_seconds: None,
                pid,
                name,
                cpu_percent: None,
                resident_bytes: None,
            };
            let handle = unsafe { OpenProcess(0x1000, 0, pid) };
            if handle != 0 {
                let handle = Handle(handle);
                let mut created = FileTime::default();
                let mut exited = FileTime::default();
                let mut kernel = FileTime::default();
                let mut user = FileTime::default();
                if unsafe {
                    GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user)
                } != 0
                {
                    let ticks = kernel.ticks() + user.ticks();
                    row.cpu_percent = state
                        .previous
                        .get(&pid)
                        .filter(|(birth, _, _)| *birth == created.ticks())
                        .and_then(|(_, previous, _)| percent(ticks, *previous, delta));
                    let since = idle_since(state.previous.get(&pid), created.ticks(), ticks, now);
                    if row.cpu_percent.is_some() {
                        row.idle_seconds = Some(now.duration_since(since).as_secs());
                    }
                    next.insert(pid, (created.ticks(), ticks, since));
                }
                let mut memory = ProcessMemory {
                    size: size_of::<ProcessMemory>() as u32,
                    ..Default::default()
                };
                if unsafe {
                    K32GetProcessMemoryInfo(
                        handle.0,
                        &mut memory,
                        size_of::<ProcessMemory>() as u32,
                    )
                } != 0
                {
                    row.resident_bytes = Some(memory.working as u64);
                }
            }
            processes.push(row);
        }
        if let Ok(servers) = super::TASK_SERVERS.lock() {
            for row in &processes {
                if !row.name.eq_ignore_ascii_case("node.exe") { continue; }
                if let (Some((observed, label)), Some((birth, _, _))) = (servers.get(&row.pid), next.get(&row.pid)) {
                    if birth <= observed { owners.entry(row.pid).or_insert_with(|| label.clone()); }
                }
            }
        }
        attribute(&mut processes, root, &owners, &next);
        processes.sort_by(|left, right| {
            right
                .cpu_percent
                .unwrap_or(0.0)
                .total_cmp(&left.cpu_percent.unwrap_or(0.0))
                .then(left.pid.cmp(&right.pid))
        });
        let mut memory = MemoryStatus {
            size: size_of::<MemoryStatus>() as u32,
            ..Default::default()
        };
        let memory_ok = unsafe { GlobalMemoryStatusEx(&mut memory) } != 0;
        let gpu = state.gpu.as_ref().and_then(|query| query.read(&pids));
        let result = UsageSnapshot {
            pid: root,
            debug: cfg!(debug_assertions),
            system_cpu_percent: system_cpu,
            system_memory_used: memory_ok.then(|| memory.total.saturating_sub(memory.available)),
            system_memory_total: memory_ok.then_some(memory.total),
            app_gpu_percent: gpu.map(|(app, _)| app),
            gpu_disabled_by_environment: false,
            system_gpu_percent: gpu.map(|(_, system)| system),
            gpu_note: if gpu.is_some() { "Busiest GPU engine; app includes its current child processes." } else { "GPU counters unavailable or warming up. Driver support is required." }.into(),
            processes,
            note: "CPU is a share of total system CPU capacity. Processes include this app and current descendants (WebView, terminals, tasks and agents); detached processes may be absent. Resident memory can include shared pages.".into(),
        };
        state.previous = next;
        state.system = system_ok.then_some((total, idle.ticks()));
        state.last = Some(Instant::now());
        state.cached = Some(result.clone());
        Ok(result)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn idle_resets_on_activity_and_pid_reuse() {
            let now = Instant::now();
            let old = now - std::time::Duration::from_secs(8);
            let prev = Some(&(1, 12, old));
            assert_eq!(idle_since(prev, 1, 12, now), old);
            assert_eq!(idle_since(prev, 2, 12, now), now);
            assert_eq!(idle_since(prev, 1, 13, now), now);
            assert_eq!(idle_since(None, 1, 12, now), now);
        }

        #[test]
        fn inherits_nearest_owner_unless_parent_pid_was_reused() {
            let row = |pid, parent_pid| ProcessUsage { pid, parent_pid, name: String::new(),
                owner: None, idle_seconds: None, cpu_percent: None, resident_bytes: None };
            let mut rows = [row(1, None), row(2, Some(1)), row(3, Some(2)), row(4, Some(3))];
            let now = Instant::now();
            let mut readings = HashMap::from([(2, (2, 0, now)), (3, (3, 0, now)), (4, (4, 0, now))]);
            let owners = HashMap::from([(2, "Agent a".into()), (3, "MCP browser".into())]);
            attribute(&mut rows, 1, &owners, &readings);
            assert_eq!(rows[3].owner.as_deref(), Some("MCP browser · Agent a"));
            readings.insert(3, (5, 0, now));
            rows[3].owner = None;
            attribute(&mut rows, 1, &owners, &readings);
            assert!(rows[3].owner.is_none());
        }

        #[test]
        fn cpu_requires_valid_interval() {
            assert_eq!(percent(150, 100, 200), Some(25.0));
            assert_eq!(percent(150, 100, 0), None);
            assert_eq!(percent(50, 100, 200), None);
        }

        #[test]
        fn gpu_uses_busiest_engine_and_parses_pid() {
            assert_eq!(
                gpu_instance("pid_42_luid_0x0_0x1_phys_0_eng_0_engtype_3D"),
                Some((42, "luid_0x0_0x1_phys_0_eng_0_engtype_3D"))
            );
            assert_eq!(gpu_instance("invalid"), None);
            assert_eq!(
                busiest(&HashMap::from([("3D".into(), 70.0), ("Copy".into(), 50.0)])),
                70.0
            );
        }

        #[test]
        fn native_sampler_reads_current_process() {
            let first = sample().expect("initial native sample");
            let own = first
                .processes
                .iter()
                .find(|row| row.pid == std::process::id())
                .expect("current process");
            assert!(own.resident_bytes.is_some_and(|bytes| bytes > 0));
            assert!(first.system_memory_total.is_some_and(|bytes| bytes > 0));
            std::thread::sleep(std::time::Duration::from_millis(1100));
            let second = sample().expect("second native sample");
            assert!(second.system_cpu_percent.is_some());
            assert!(
                second
                    .processes
                    .iter()
                    .find(|row| row.pid == second.pid)
                    .unwrap()
                    .cpu_percent
                    .is_some()
            );
        }
    }
}
