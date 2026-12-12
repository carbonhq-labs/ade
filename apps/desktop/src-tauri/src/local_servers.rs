//! Local web servers worth offering in the browser's empty state: the ones
//! belonging to *this* session's checkout.
//!
//! Two signals, since neither alone is right: anything listening under the
//! session's agent process is that session's server whoever asked for it,
//! and anything listening from a process whose working directory is inside
//! the session's tree is one the reader started by hand in that checkout.
//! Everything else on the machine — another worktree's server, databases,
//! daemons — is left out, so a list of one is the usual answer.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;

use crate::git::resolved;
use crate::session::manager;
use crate::store::get_session_index_item;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    pub port: u16,
    pub process: String,
    /// Started under this session's agent, as against by hand in its tree.
    pub mine: bool,
    /// Its public link, where the reader or the agent shared it.
    pub share: Option<String>,
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_local_servers(
    session_id: String,
) -> Result<Vec<LocalServer>, String> {
    let root = manager().child_pid(&session_id).await;
    let cwd = get_session_index_item(&session_id)
        .await
        .map_err(|e| e.to_string())?
        .map(|item| PathBuf::from(item.cwd));
    let mut servers = tokio::task::spawn_blocking(move || discover(root, cwd.as_deref()))
        .await
        .map_err(|e| e.to_string())?;
    let shares = crate::share::list(Some(&session_id));
    for server in &mut servers {
        server.share = shares.iter().find(|s| s.port == server.port).map(|s| s.url.clone());
    }
    Ok(servers)
}

fn discover(root: Option<u32>, tree: Option<&Path>) -> Vec<LocalServer> {
    let mine = root.map(descendants).unwrap_or_default();
    let listeners = listening();
    let cwds = cwd_of(listeners.iter().map(|(pid, _, _)| *pid).collect());
    // lsof reports resolved paths, so a checkout reached through a symlink
    // never matched its own servers until the tree was resolved too.
    let tree = tree.map(resolved);
    let in_tree = |pid: u32| {
        tree.as_deref()
            .zip(cwds.get(&pid))
            .map(|(tree, cwd)| resolved(cwd).starts_with(tree))
            .unwrap_or(false)
    };
    // Carbon's own DevTools port lists otherwise: a dev build runs from the tree.
    let me = std::process::id();
    let mut seen = HashSet::new();
    let mut out: Vec<LocalServer> = listeners
        .into_iter()
        .filter(|(pid, _, _)| *pid != me)
        .filter_map(|(pid, name, port)| {
            let is_mine = mine.contains(&pid);
            (is_mine || in_tree(pid)).then_some(LocalServer { port, process: name, mine: is_mine, share: None })
        })
        .filter(|s| seen.insert(s.port))
        .collect();
    out.sort_by_key(|s| (!s.mine, s.port));
    out
}

/// Every pid under `root`, `root` included.
#[cfg(unix)]
pub(crate) fn descendants(root: u32) -> HashSet<u32> {
    let Ok(out) = Command::new("ps").args(["-axo", "pid=,ppid="]).output() else {
        return HashSet::new();
    };
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut it = line.split_whitespace();
        if let (Some(pid), Some(ppid)) = (it.next(), it.next()) {
            if let (Ok(pid), Ok(ppid)) = (pid.parse(), ppid.parse()) {
                children.entry(ppid).or_default().push(pid);
            }
        }
    }
    let mut set = HashSet::from([root]);
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        for &c in children.get(&pid).into_iter().flatten() {
            if set.insert(c) {
                stack.push(c);
            }
        }
    }
    set
}

/// SIGKILLs everything under `root`, leaving `root` itself to its owner.
///
/// Read off the walk and signalled while the parent is still alive: a dead
/// parent's children are reparented and the walk loses them. The one statement
/// of that, so the two callers cannot drift — [`Session::kill_tree`] has a
/// `Session` to consume where a spawn that failed before one existed has only
/// a `Child`, and an agent left half-started is exactly when its MCP servers
/// are already running.
///
/// [`Session::kill_tree`]: crate::session::Session::kill_tree
pub(crate) async fn kill_descendants(root: u32) {
    let _ = tokio::task::spawn_blocking(move || kill_descendants_blocking(root)).await;
}

/// Stops children before their parent can exit and lose the ancestry link.
pub(crate) fn kill_descendants_blocking(root: u32) {
    for pid in descendants(root).into_iter().filter(|&p| p != root) {
        kill_pid(pid);
    }
}

/// Stops exactly this process; callers own the decision to stop its children.
pub(crate) fn kill_pid(pid: u32) {
    if pid == 0 || pid == std::process::id() {
        return;
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGKILL);
    }
    #[cfg(windows)]
    windows::kill_pid(pid);
}

/// Keeps a command's descendants owned even after its original process exits.
#[derive(Debug)]
pub(crate) struct ProcessTree {
    #[cfg(unix)]
    pid: Option<u32>,
    #[cfg(windows)]
    job: windows::Job,
}

impl ProcessTree {
    /// Short-lived commands own a Unix process group or a Windows job.
    pub(crate) fn spawn(command: &mut tokio::process::Command) -> std::io::Result<(tokio::process::Child, Self)> {
        #[cfg(unix)]
        {
            let child = command.process_group(0).spawn()?;
            let group = Self { pid: child.id() };
            Ok((child, group))
        }
        #[cfg(windows)]
        Self::spawn_agent(command)
    }

    /// Unix agents keep their existing process groups. Windows must own the first child before it runs.
    pub(crate) fn spawn_agent(command: &mut tokio::process::Command) -> std::io::Result<(tokio::process::Child, Self)> {
        #[cfg(unix)]
        {
            Ok((command.spawn()?, Self { pid: None }))
        }
        #[cfg(windows)]
        {
            let (child, job) = windows::Job::spawn(command)?;
            Ok((child, Self { job }))
        }
    }

    /// ConPTY passes this job to CreateProcessW before the shell starts.
    #[cfg(windows)]
    pub(crate) fn empty_job() -> std::io::Result<Self> {
        Ok(Self { job: windows::Job::new()? })
    }

    #[cfg(windows)]
    pub(crate) fn handle(&self) -> std::os::windows::io::RawHandle {
        self.job.handle()
    }

    /// A successful wake may deliberately leave a server running behind it.
    pub(crate) fn disarm(mut self) -> std::io::Result<()> {
        #[cfg(windows)]
        self.job.disarm()?;
        #[cfg(unix)]
        { self.pid = None; }
        Ok(())
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            unsafe {
                libc::killpg(pid as libc::pid_t, libc::SIGKILL);
            }
        }
    }
}

/// `(pid, process name, port)` for every TCP listener, via lsof's machine
/// format: one field per line, `p` opening a process and `n` naming a socket.
#[cfg(all(unix, not(target_os = "linux")))]
fn listening() -> Vec<(u32, String, u16)> {
    let Ok(out) = Command::new("lsof")
        .args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"])
        .output()
    else {
        return Vec::new();
    };
    parse_lsof(&String::from_utf8_lossy(&out.stdout))
}

/// Working directory per pid, for the listeners only. One lsof for the lot:
/// `-a` ands the pid list with the `cwd` descriptor.
#[cfg(all(unix, not(target_os = "linux")))]
fn cwd_of(pids: Vec<u32>) -> HashMap<u32, PathBuf> {
    if pids.is_empty() {
        return HashMap::new();
    }
    let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let Ok(out) = Command::new("lsof").args(["-a", "-p", &list, "-d", "cwd", "-Fpn"]).output() else {
        return HashMap::new();
    };
    parse_cwds(&String::from_utf8_lossy(&out.stdout))
}

/// The same answer off `/proc`, since a fresh Ubuntu server has no lsof.
/// A socket's inode joins the listener table to the process holding it; only
/// processes this user may read are seen, which is every one it started.
#[cfg(target_os = "linux")]
fn listening() -> Vec<(u32, String, u16)> {
    use std::fs;
    let ports: HashMap<u64, u16> = ["/proc/net/tcp", "/proc/net/tcp6"]
        .iter()
        .filter_map(|f| fs::read_to_string(f).ok())
        .flat_map(|text| parse_proc_net(&text))
        .collect();
    let mut rows = Vec::new();
    let Ok(procs) = fs::read_dir("/proc") else { return rows };
    for entry in procs.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else { continue };
        let Ok(fds) = fs::read_dir(entry.path().join("fd")) else { continue };
        for fd in fds.flatten() {
            let Ok(link) = fs::read_link(fd.path()) else { continue };
            let inode = link.to_str().and_then(|l| l.strip_prefix("socket:[")?.strip_suffix(']')?.parse().ok());
            if let Some(&port) = inode.and_then(|i: u64| ports.get(&i)) {
                let name = fs::read_to_string(entry.path().join("comm")).unwrap_or_default();
                rows.push((pid, name.trim().to_string(), port));
            }
        }
    }
    rows
}

#[cfg(target_os = "linux")]
fn cwd_of(pids: Vec<u32>) -> HashMap<u32, PathBuf> {
    pids.into_iter()
        .filter_map(|pid| Some((pid, std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?)))
        .collect()
}

#[cfg(windows)]
fn listening() -> Vec<(u32, String, u16)> {
    windows::listening()
}

#[cfg(windows)]
fn cwd_of(pids: Vec<u32>) -> HashMap<u32, PathBuf> {
    pids.into_iter()
        .filter_map(|pid| Some((pid, windows::cwd(pid)?)))
        .collect()
}

/// Windows includes PowerShell even on a machine without developer tools.
#[cfg(windows)]
pub(crate) fn windows_shell() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe")
}

/// Encoded scripts avoid cmd.exe and PowerShell disagreeing about quotes and Unicode.
#[cfg(windows)]
pub(crate) fn powershell(script: &str) -> tokio::process::Command {
    use base64::Engine;
    let script = format!("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); {script}");
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut command = crate::binpath::command(windows_shell());
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
        ])
        .arg(base64::engine::general_purpose::STANDARD.encode(bytes));
    command
}

/// Every live process below the root, without following a recycled parent pid.
#[cfg(windows)]
pub(crate) fn descendants(root: u32) -> HashSet<u32> {
    windows::descendants(root)
}

#[cfg(all(test, windows))]
pub(crate) use windows::running as process_running;

#[cfg(windows)]
pub(crate) mod attributes;

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        ffi::c_void,
        io,
        mem::{size_of, zeroed},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, FILETIME, HANDLE, INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
        NetworkManagement::IpHelper::{
            GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
            TCP_TABLE_OWNER_PID_LISTENER,
        },
        Networking::WinSock::{AF_INET, AF_INET6},
        System::{
            Diagnostics::{
                Debug::ReadProcessMemory,
                ToolHelp::{
                    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                    TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, Thread32First, Thread32Next, THREADENTRY32,
                },
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW,
                JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::{
                GetExitCodeProcess, GetProcessTimes, OpenProcess, TerminateProcess,
                GetProcessIdOfThread, OpenThread, ResumeThread, WaitForSingleObject, CREATE_NO_WINDOW,
                CREATE_SUSPENDED, THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
                PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_TERMINATE, PROCESS_VM_READ,
            },
        },
    };

    fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            Err(io::Error::last_os_error())
        } else {
            // Every caller passes a newly owned, non-inheritable kernel handle.
            Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
        }
    }

    fn processes() -> Vec<(u32, u32, String)> {
        let Ok(snapshot) = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
            return Vec::new();
        };
        let mut entry: PROCESSENTRY32W = unsafe { zeroed() };
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut rows = Vec::new();
        let mut more = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
        while more != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            rows.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                String::from_utf16_lossy(&entry.szExeFile[..end]),
            ));
            more = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
        }
        rows
    }

    fn created(pid: u32) -> Option<u64> {
        let process =
            owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) }).ok()?;
        let mut times: [FILETIME; 4] = unsafe { zeroed() };
        let [start, exit, kernel, user] = &mut times;
        if unsafe { GetProcessTimes(process.as_raw_handle(), start, exit, kernel, user) } == 0 {
            return None;
        }
        Some((u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime))
    }

    pub(super) fn descendants(root: u32) -> HashSet<u32> {
        let rows = processes();
        let mut found = HashSet::from([root]);
        let Some(started) = created(root) else {
            return found;
        };
        let mut stack = vec![(root, started)];
        while let Some((parent, since)) = stack.pop() {
            for &(pid, ppid, _) in &rows {
                if ppid == parent && !found.contains(&pid) {
                    if let Some(at) = created(pid).filter(|at| *at >= since) {
                        found.insert(pid);
                        stack.push((pid, at));
                    }
                }
            }
        }
        found
    }

    #[cfg(test)]
    pub(crate) fn running(pid: u32) -> bool {
        let Ok(process) = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })
        else {
            return false;
        };
        let mut exit = 0;
        unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut exit) != 0 && exit == 259 }
    }

    pub(super) fn kill_pid(pid: u32) {
        if let Ok(process) = owned(unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) }) {
            unsafe {
                TerminateProcess(process.as_raw_handle(), 1);
            }
        }
    }

    // Tokio retains the process handle but closes the primary thread handle after spawn.
    fn resume(process: HANDLE, pid: u32) -> io::Result<()> {
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut entry = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut found = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) } != 0;
        while found {
            if entry.th32OwnerProcessID == pid {
                let raw = unsafe {
                    OpenThread(
                        THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                        0,
                        entry.th32ThreadID,
                    )
                };
                if raw.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = unsafe { OwnedHandle::from_raw_handle(raw) };
                if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != pid
                    || unsafe { WaitForSingleObject(process, 0) } != WAIT_TIMEOUT
                {
                    return Err(io::Error::other(
                        "The process exited before its thread could resume.",
                    ));
                }
                let suspended = unsafe { ResumeThread(thread.as_raw_handle()) };
                if suspended == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                if suspended > 0 {
                    return Ok(());
                }
            }
            found = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) } != 0;
        }
        Err(io::Error::other(
            "The suspended thread was not found.",
        ))
    }

    #[derive(Debug)]
    pub(super) struct Job {
        handle: OwnedHandle,
        armed: bool,
    }

    impl Job {
        pub(super) fn new() -> io::Result<Self> {
            let job = Self {
                handle: owned(unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) })?,
                armed: true,
            };
            job.limits(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)?;
            Ok(job)
        }

        pub(super) fn spawn(command: &mut tokio::process::Command) -> io::Result<(tokio::process::Child, Self)> {
            let job = Self::new()?;
            let mut child = command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED).spawn()?;
            let start = || {
                let process = child.raw_handle().ok_or_else(|| io::Error::other("Missing process handle"))?;
                let pid = child.id().ok_or_else(|| io::Error::other("Missing process ID"))?;
                if unsafe { AssignProcessToJobObject(job.handle.as_raw_handle(), process) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                resume(process, pid)
            };
            if let Err(error) = start() {
                let _ = child.start_kill();
                return Err(error);
            }
            Ok((child, job))
        }

        pub(super) fn handle(&self) -> HANDLE {
            self.handle.as_raw_handle()
        }

        fn limits(&self, flags: u32) -> io::Result<()> {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limits.BasicLimitInformation.LimitFlags = flags;
            if unsafe {
                SetInformationJobObject(
                    self.handle.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    &limits as *const _ as *const c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        pub(super) fn disarm(&mut self) -> io::Result<()> {
            self.limits(0)?;
            self.armed = false;
            Ok(())
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            if !self.armed {
                return;
            }
            unsafe {
                TerminateJobObject(self.handle.as_raw_handle(), 1);
            }
            // File handles must be closed before a temporary secret can be removed.
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while std::time::Instant::now() < deadline {
                let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
                if unsafe {
                    QueryInformationJobObject(
                        self.handle.as_raw_handle(),
                        JobObjectBasicAccountingInformation,
                        (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                        size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                        std::ptr::null_mut(),
                    )
                } == 0
                    || accounting.ActiveProcesses == 0
                {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
    }

    fn tcp_rows<T: Copy>(family: u16) -> Vec<T> {
        let mut bytes = 0;
        unsafe {
            GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut bytes,
                0,
                u32::from(family),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
        }
        for _ in 0..3 {
            // DWORD storage supplies the alignment of both TCP row layouts.
            let mut buffer = vec![0u32; (bytes as usize).div_ceil(size_of::<u32>())];
            let status = unsafe {
                GetExtendedTcpTable(
                    buffer.as_mut_ptr().cast(),
                    &mut bytes,
                    0,
                    u32::from(family),
                    TCP_TABLE_OWNER_PID_LISTENER,
                    0,
                )
            };
            if status == ERROR_INSUFFICIENT_BUFFER {
                continue;
            }
            if status != 0 || bytes < 4 {
                return Vec::new();
            }
            let count = buffer[0] as usize;
            if count > (bytes as usize - 4) / size_of::<T>() {
                return Vec::new();
            }
            return (0..count)
                .map(|i| unsafe {
                    std::ptr::read_unaligned(
                        buffer
                            .as_ptr()
                            .cast::<u8>()
                            .add(4 + i * size_of::<T>())
                            .cast::<T>(),
                    )
                })
                .collect();
        }
        Vec::new()
    }

    pub(super) fn listening() -> Vec<(u32, String, u16)> {
        let names: HashMap<_, _> = processes()
            .into_iter()
            .map(|(pid, _, name)| (pid, name))
            .collect();
        let v4 = tcp_rows::<MIB_TCPROW_OWNER_PID>(AF_INET)
            .into_iter()
            .filter_map(|row| {
                let ip = std::net::Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes());
                (row.dwState == 2 && (ip.is_loopback() || ip.is_unspecified()))
                    .then_some((row.dwOwningPid, row.dwLocalPort))
            });
        let v6 = tcp_rows::<MIB_TCP6ROW_OWNER_PID>(AF_INET6)
            .into_iter()
            .filter_map(|row| {
                let ip = std::net::Ipv6Addr::from(row.ucLocalAddr);
                let local = ip.is_loopback()
                    || ip.is_unspecified()
                    || ip.to_ipv4_mapped().is_some_and(|ip| ip.is_loopback());
                (row.dwState == 2 && local).then_some((row.dwOwningPid, row.dwLocalPort))
            });
        v4.chain(v6)
            .filter_map(|(pid, port)| {
                Some((pid, names.get(&pid)?.clone(), u16::from_be(port as u16)))
            })
            .collect()
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQueryInformationProcess(
            process: HANDLE,
            class: u32,
            info: *mut c_void,
            size: u32,
            returned: *mut u32,
        ) -> i32;
    }

    fn read<T: Copy>(process: HANDLE, address: usize) -> Option<T> {
        let mut value = std::mem::MaybeUninit::<T>::uninit();
        let mut count = 0;
        (unsafe {
            ReadProcessMemory(
                process,
                address as *const c_void,
                value.as_mut_ptr().cast(),
                size_of::<T>(),
                &mut count,
            )
        } != 0
            && count == size_of::<T>())
        .then(|| unsafe { value.assume_init() })
    }

    pub(super) fn cwd(pid: u32) -> Option<PathBuf> {
        use std::{ffi::OsString, os::windows::ffi::OsStringExt};
        let process =
            owned(unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid) })
                .ok()?;
        let handle = process.as_raw_handle();
        let mut basic = [0usize; 6];
        if unsafe {
            NtQueryInformationProcess(
                handle,
                0,
                basic.as_mut_ptr().cast(),
                size_of_val(&basic) as u32,
                std::ptr::null_mut(),
            )
        } < 0
        {
            return None;
        }
        let mut wow64 = 0usize;
        if unsafe {
            NtQueryInformationProcess(
                handle,
                26,
                (&mut wow64 as *mut usize).cast(),
                size_of::<usize>() as u32,
                std::ptr::null_mut(),
            )
        } < 0
        {
            return None;
        }
        // Win11 x64's PEB and RTL_USER_PROCESS_PARAMETERS, including WOW64.
        // Read failures (protected processes, exit races) omit the cwd match.
        let (length, buffer) = if wow64 != 0 {
            let params: u32 = read(handle, wow64.checked_add(0x10)?)?;
            let at = (params as usize).checked_add(0x24)?;
            (
                read::<u16>(handle, at)?,
                read::<u32>(handle, at + 4)? as usize,
            )
        } else {
            let params: usize = read(handle, basic[1].checked_add(0x20)?)?;
            let at = params.checked_add(0x38)?;
            (read::<u16>(handle, at)?, read::<usize>(handle, at + 8)?)
        };
        if length == 0 || length % 2 != 0 || buffer == 0 {
            return None;
        }
        let mut text = vec![0u16; length as usize / 2];
        let mut count = 0;
        if unsafe {
            ReadProcessMemory(
                handle,
                buffer as *const c_void,
                text.as_mut_ptr().cast(),
                length as usize,
                &mut count,
            )
        } == 0
            || count != length as usize
        {
            return None;
        }
        Some(PathBuf::from(OsString::from_wide(&text)))
    }
}

/// `inode → port` for each loopback or wildcard listener in `/proc/net/tcp`
/// or `tcp6`. Addresses are hex in host byte order per 32-bit word, ports
/// plain hex; `0A` is LISTEN.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_proc_net(text: &str) -> Vec<(u64, u16)> {
    const LOCAL: [&str; 3] = ["0100007F", "00000000000000000000000001000000", "0000000000000000FFFF00000100007F"];
    text.lines()
        .skip(1)
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            let (addr, port) = f.get(1)?.split_once(':')?;
            let local = LOCAL.contains(&addr) || addr.bytes().all(|b| b == b'0');
            (*f.get(3)? == "0A" && local).then_some(())?;
            Some((f.get(9)?.parse().ok()?, u16::from_str_radix(port, 16).ok()?))
        })
        .collect()
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn parse_cwds(text: &str) -> HashMap<u32, PathBuf> {
    let mut map = HashMap::new();
    let mut pid = 0u32;
    for line in text.lines() {
        match line.split_at(1) {
            ("p", rest) => pid = rest.parse().unwrap_or(0),
            ("n", rest) if pid != 0 => {
                map.insert(pid, PathBuf::from(rest));
            }
            _ => {}
        }
    }
    map
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn parse_lsof(text: &str) -> Vec<(u32, String, u16)> {
    let mut rows = Vec::new();
    let (mut pid, mut name) = (0u32, String::new());
    for line in text.lines() {
        match line.split_at(1) {
            ("p", rest) => pid = rest.parse().unwrap_or(0),
            ("c", rest) => name = rest.to_string(),
            ("n", rest) => {
                // `127.0.0.1:3000`, `[::1]:3000`, `*:3000`; loopback and
                // wildcard both answer on localhost.
                let Some((host, port)) = rest.rsplit_once(':') else { continue };
                let Ok(port) = port.parse::<u16>() else { continue };
                let local = matches!(host, "127.0.0.1" | "[::1]" | "*" | "localhost" | "0.0.0.0" | "[::]");
                if local && pid != 0 {
                    rows.push((pid, name.clone(), port));
                }
            }
            _ => {}
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lsof_machine_format() {
        let text = "p123\ncnode\nn[::1]:1420\np456\ncpostgres\nn127.0.0.1:5432\nn[::1]:5432\np789\ncsshd\nn10.0.0.5:22\n";
        let rows = parse_lsof(text);
        assert_eq!(rows[0], (123, "node".into(), 1420));
        assert_eq!(rows[1], (456, "postgres".into(), 5432));
        assert_eq!(rows.len(), 3, "a non-loopback bind is left out");
    }

    #[test]
    fn parses_proc_net() {
        let v4 = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   \
            0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 111 1 0 100 0 0 10 0\n   \
            1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 222 1 0 100 0 0 10 0\n   \
            2: 0500000A:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 333 1 0 100 0 0 10 0\n   \
            3: 0100007F:0BB8 0100007F:D431 01 00000000:00000000 00:00000000 00000000   501        0 444 1 0 100 0 0 10 0\n";
        assert_eq!(parse_proc_net(v4), vec![(111, 3000), (222, 8080)], "a LAN bind and an open connection are left out");
        let v6 = "  sl  local_address remote_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n   \
            0: 00000000000000000000000001000000:1324 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 501 0 555 1\n";
        assert_eq!(parse_proc_net(v6), vec![(555, 4900)]);
    }

    /// The real read, lsof on a Mac and `/proc` on Linux, finding a socket
    /// this process just opened, and where this process stands.
    #[test]
    fn finds_its_own_listener() {
        let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = socket.local_addr().unwrap().port();
        let me = std::process::id();
        assert!(listening().iter().any(|(pid, _, p)| *pid == me && *p == port), "port {port} not listed");
        assert_eq!(cwd_of(vec![me]).get(&me).map(|p| resolved(p)), Some(resolved(&std::env::current_dir().unwrap())));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_job_stops_its_children_and_leaves_an_unrelated_process_running() {
        use tokio::io::AsyncBufReadExt;
        let shell = windows_shell().to_string_lossy().replace('\'', "''");
        let mut unrelated = powershell("Start-Sleep -Seconds 60").kill_on_drop(true).spawn().unwrap();
        let (mut parent, tree) = ProcessTree::spawn(powershell(&format!("$p = Start-Process -FilePath '{shell}' -ArgumentList @('-NoLogo','-NoProfile','-Command','Start-Sleep -Seconds 60') -PassThru; [Console]::WriteLine($p.Id); Start-Sleep -Seconds 60"))
            .stdout(std::process::Stdio::piped()).kill_on_drop(true)).unwrap();
        let mut line = String::new();
        let mut output = tokio::io::BufReader::new(parent.stdout.take().unwrap());
        tokio::time::timeout(std::time::Duration::from_secs(10), output.read_line(&mut line)).await.unwrap().unwrap();
        let child: u32 = line.trim().parse().unwrap();
        assert!(descendants(parent.id().unwrap()).contains(&child));
        drop(tree);
        tokio::time::timeout(std::time::Duration::from_secs(5), parent.wait()).await.unwrap().unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while windows::running(child) { tokio::time::sleep(std::time::Duration::from_millis(10)).await; }
        }).await.unwrap();
        assert!(unrelated.try_wait().unwrap().is_none());
        unrelated.kill().await.unwrap();
        unrelated.wait().await.unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_job_reaps_the_child_of_an_immediately_exiting_launcher() {
        use tokio::io::AsyncBufReadExt;
        use std::time::Duration;
        let mut launcher = crate::binpath::command("python.exe");
        launcher.args(["-c", concat!(
            "import subprocess, sys\n",
            "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], stdout=subprocess.DEVNULL)\n",
            "print(p.pid, flush=True)\n"
        )]).stdout(std::process::Stdio::piped()).kill_on_drop(true);
        let (mut child, tree) = ProcessTree::spawn_agent(&mut launcher).unwrap();
        let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await.unwrap().unwrap();
        assert!(status.success());
        let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
        let pid = lines.next_line().await.unwrap().unwrap().parse().unwrap();
        assert!(windows::running(pid));
        drop(tree);
        assert!(!windows::running(pid));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_job_keeps_ownership_after_the_launcher_exits_and_can_release_a_server() {
        use tokio::io::AsyncBufReadExt;
        let shell = windows_shell().to_string_lossy().replace('\'', "''");
        let script = format!("$p = Start-Process -FilePath '{shell}' -ArgumentList @('-NoLogo','-NoProfile','-Command','Start-Sleep -Seconds 60') -PassThru; [Console]::WriteLine($p.Id)");
        let (mut parent, tree) = ProcessTree::spawn(powershell(&script).stdout(std::process::Stdio::piped()).kill_on_drop(true)).unwrap();
        let mut line = String::new();
        let mut output = tokio::io::BufReader::new(parent.stdout.take().unwrap());
        tokio::time::timeout(std::time::Duration::from_secs(10), output.read_line(&mut line)).await.unwrap().unwrap();
        let child: u32 = line.trim().parse().unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), parent.wait()).await.unwrap().unwrap();
        assert!(windows::running(child));
        tree.disarm().unwrap();
        assert!(windows::running(child));
        kill_pid(child);
    }

    #[test]
    fn parses_cwds() {
        let map = parse_cwds("p123\nfcwd\nn/Users/me/proj\np456\nfcwd\nn/tmp\n");
        assert_eq!(map[&123], PathBuf::from("/Users/me/proj"));
        assert_eq!(map[&456], PathBuf::from("/tmp"));
    }
}
