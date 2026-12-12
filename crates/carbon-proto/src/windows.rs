//! Local Windows IPC identity and security, shared by both ends of the pipe.

use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{
        LocalFree, ERROR_ALREADY_EXISTS, ERROR_PIPE_BUSY, FILETIME, HANDLE, INVALID_HANDLE_VALUE,
    },
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
        },
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        CreateDirectoryW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_REPARSE_POINT, SECURITY_IDENTIFICATION,
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId, WaitNamedPipeW},
        Threading::{
            GetCurrentProcess, GetProcessTimes, OpenProcess, OpenProcessToken,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

fn wide(text: &OsStr) -> io::Result<Vec<u16>> {
    let mut value: Vec<_> = text.encode_wide().collect();
    if value.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a Windows path contains a null character",
        ));
    }
    value.push(0);
    Ok(value)
}

fn token_sid(process: HANDLE) -> io::Result<String> {
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut size = 0;
    unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            std::ptr::null_mut(),
            0,
            &mut size,
        )
    };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    // TOKEN_USER holds pointers, so its storage must be pointer-aligned.
    let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    sid_string(user.User.Sid)
}

fn sid_string(value: windows_sys::Win32::Security::PSID) -> io::Result<String> {
    let mut sid = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(value, &mut sid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut len = 0;
    while unsafe { *sid.add(len) } != 0 {
        len += 1;
    }
    let value = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(sid, len) });
    unsafe { LocalFree(sid.cast()) };
    Ok(value)
}

/// A token-derived SID; environment variables never decide pipe ownership.
pub fn current_user_sid() -> io::Result<String> {
    token_sid(unsafe { GetCurrentProcess() })
}

/// A bounded pipe name isolated by Windows user, data directory and build.
pub fn pipe_path(home: &Path, name: &str) -> io::Result<PathBuf> {
    let home = resolve_home(home)?;
    let normalized = home.as_os_str().to_string_lossy().replace('/', "\\");
    let normalized = match normalized.strip_prefix(r"\\?\UNC\") {
        Some(unc) => format!(r"\\{unc}"),
        None => normalized
            .strip_prefix(r"\\?\")
            .unwrap_or(&normalized)
            .to_owned(),
    };
    let normalized = normalized.trim_end_matches('\\');
    let digest = Sha256::digest(format!("{}\0{name}", normalized.to_lowercase()).as_bytes());
    let hash: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok(PathBuf::from(format!(
        r"\\.\pipe\carbon-{}-{hash}",
        current_user_sid()?
    )))
}

/// A home not created yet must keep its endpoint after its first server start.
fn resolve_home(home: &Path) -> io::Result<PathBuf> {
    let mut at = std::path::absolute(home)?;
    let mut missing = Vec::new();
    loop {
        match std::fs::canonicalize(&at) {
            Ok(mut root) => {
                for part in missing.into_iter().rev() {
                    root.push(part);
                }
                return Ok(root);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                missing.push(at.file_name().ok_or(error)?.to_owned());
                at.pop();
            }
            Err(error) => return Err(error),
        }
    }
}

/// Owns the descriptor until CreateNamedPipe has copied it into the kernel.
pub struct PipeSecurity(*mut std::ffi::c_void);

impl PipeSecurity {
    /// A protected DACL grants access to the current user alone.
    pub fn current_user() -> io::Result<Self> {
        let sddl = wide(OsStr::new(&format!("D:P(A;;GA;;;{})", current_user_sid()?)))?;
        let mut descriptor = std::ptr::null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(descriptor))
    }

    /// Borrowed for a synchronous pipe creation call; the handle is never inherited.
    pub fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0,
            bInheritHandle: 0,
        }
    }
}

impl Drop for PipeSecurity {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

/// Creates the server home before a log or lock is written, with an inheritable user-only ACL.
pub fn create_private_dir(path: &Path) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let sddl = wide(OsStr::new(&format!(
        "D:P(A;OICI;FA;;;{})",
        current_user_sid()?
    )))?;
    let mut descriptor = std::ptr::null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let security = PipeSecurity(descriptor);
    let attributes = security.attributes();
    let path_wide = wide(path.as_os_str())?;
    if unsafe { CreateDirectoryW(path_wide.as_ptr(), &attributes) } != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
        return Err(error);
    }
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the server home must be a directory without a reparse point",
        ));
    }
    let (mut present, mut acl, mut defaulted) = (0, std::ptr::null_mut(), 0);
    if unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted) } == 0
        || present == 0
        || acl.is_null()
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "could not build a private server directory ACL",
        ));
    }
    let status = unsafe {
        SetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            acl,
            std::ptr::null(),
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    Ok(())
}

/// Compares opened file identities, including hard links and case-insensitive aliases.
pub fn same_file(left: &File, right: &File) -> io::Result<bool> {
    let identity = |file: &File| -> io::Result<_> {
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ))
    };
    Ok(identity(left)? == identity(right)?)
}

/// A live process handle pins its identity even after the process has exited.
pub struct Process {
    handle: OwnedHandle,
    pid: u32,
}

impl Process {
    /// Refuses a process whose token belongs to another Windows user.
    pub fn open(pid: u32) -> io::Result<Self> {
        let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if token_sid(handle.as_raw_handle())? != current_user_sid()? {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the pipe peer belongs to another Windows user",
            ));
        }
        Ok(Self { handle, pid })
    }

    pub fn id(&self) -> u32 {
        self.pid
    }

    fn created(&self) -> io::Result<u64> {
        let mut times = [FILETIME::default(); 4];
        let [created, exit, kernel, user] = &mut times;
        if unsafe { GetProcessTimes(self.handle.as_raw_handle(), created, exit, kernel, user) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }

    /// Rejects stale parent PIDs reused by a process born after its alleged child.
    pub fn parent(&self) -> io::Result<Self> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut entry) };
        while found != 0 {
            if entry.th32ProcessID == self.pid {
                let parent = Self::open(entry.th32ParentProcessID)?;
                if parent.created()? > self.created()? {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "the parent process ID was reused",
                    ));
                }
                return Ok(parent);
            }
            found = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut entry) };
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the pipe peer has exited",
        ))
    }

    /// Pins each parent until the next is opened, so a walk cannot jump across reused PIDs.
    pub fn descends_from(&self, ancestor: u32) -> bool {
        let Ok(_ancestor) = Self::open(ancestor) else {
            return false;
        };
        if self.pid == ancestor {
            return true;
        }
        let mut seen = std::collections::HashSet::from([self.pid]);
        let mut at = self.parent();
        while let Ok(process) = at {
            if seen.len() >= 256 || !seen.insert(process.pid) {
                return false;
            }
            if process.pid == ancestor {
                return true;
            }
            at = process.parent();
        }
        false
    }
}

/// Kernel-reported client identity, pinned and checked against the server's user.
pub fn client_process(pipe: &impl AsRawHandle) -> io::Result<Process> {
    let mut pid = 0;
    if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Process::open(pid)
}

/// Opens only a local pipe and verifies its server before sending any request.
pub fn connect(endpoint: &str) -> io::Result<File> {
    if !endpoint.to_ascii_lowercase().starts_with(r"\\.\pipe\")
        || endpoint[r"\\.\pipe\".len()..].contains(['\\', '/'])
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "CARBON_ENDPOINT must name a local Windows pipe",
        ));
    }
    let address = wide(OsStr::new(endpoint))?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let file = loop {
        match OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(endpoint)
        {
            Ok(file) => break file,
            Err(error)
                if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32)
                    && std::time::Instant::now() < deadline =>
            {
                // This wait never sends data; only a successfully opened handle may be trusted.
                unsafe { WaitNamedPipeW(address.as_ptr(), 50) };
            }
            Err(error) => return Err(error),
        }
    };
    let mut pid = 0;
    if unsafe { GetNamedPipeServerProcessId(file.as_raw_handle(), &mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Process::open(pid)?;
    Ok(file)
}

/// A pipe-only control frame. Remote requests can only carry ordinary envelopes.
pub const STOP_SERVER: &str = "{\"local\":\"stop_server\"}\n";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_isolate_homes_and_builds_and_have_no_path_components() {
        let home = std::env::temp_dir();
        let release = pipe_path(&home, crate::SOCKET_NAME).unwrap();
        assert_eq!(
            release,
            pipe_path(&home.join("."), crate::SOCKET_NAME).unwrap()
        );
        assert_ne!(release, pipe_path(&home, crate::SOCKET_NAME_DEV).unwrap());
        assert_ne!(
            release,
            pipe_path(&home.join("other"), crate::SOCKET_NAME).unwrap()
        );
        assert!(release
            .to_string_lossy()
            .starts_with(r"\\.\pipe\carbon-S-1-"));
    }

    #[test]
    fn clients_cannot_redirect_identity_or_secrets_to_a_remote_pipe() {
        for endpoint in [
            r"\\server\pipe\carbon",
            r"C:\carbon.sock",
            r"\\.\pipe\x\y",
            "",
        ] {
            assert_eq!(
                connect(endpoint).unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
        assert_eq!(
            Process::open(std::process::id()).unwrap().id(),
            std::process::id()
        );
    }

    #[test]
    fn a_new_home_keeps_its_endpoint_when_created() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!("carbon-pipe-{unique}"));
        let before = pipe_path(&home, crate::SOCKET_NAME).unwrap();
        create_private_dir(&home).unwrap();
        assert_eq!(before, pipe_path(&home, crate::SOCKET_NAME).unwrap());
        std::fs::remove_dir(&home).unwrap();
    }

    #[test]
    fn pipe_access_is_protected_and_has_one_user_ace() {
        use windows_sys::Win32::Security::{
            GetSecurityDescriptorControl, GetSecurityDescriptorDacl, SE_DACL_PROTECTED,
        };
        let security = PipeSecurity::current_user().unwrap();
        let attrs = security.attributes();
        assert_eq!(attrs.bInheritHandle, 0);
        let (mut control, mut revision) = (0, 0);
        assert_ne!(
            unsafe {
                GetSecurityDescriptorControl(
                    attrs.lpSecurityDescriptor,
                    &mut control,
                    &mut revision,
                )
            },
            0
        );
        assert_ne!(control & SE_DACL_PROTECTED, 0);
        let (mut present, mut acl, mut defaulted) = (0, std::ptr::null_mut(), 0);
        assert_ne!(
            unsafe {
                GetSecurityDescriptorDacl(
                    attrs.lpSecurityDescriptor,
                    &mut present,
                    &mut acl,
                    &mut defaulted,
                )
            },
            0
        );
        assert_ne!(present, 0);
        assert!(!acl.is_null());
        assert_eq!(unsafe { (*acl).AceCount }, 1);
        let mut ace = std::ptr::null_mut();
        assert_ne!(
            unsafe { windows_sys::Win32::Security::GetAce(acl, 0, &mut ace) },
            0
        );
        let ace = ace.cast::<windows_sys::Win32::Security::ACCESS_ALLOWED_ACE>();
        assert_eq!(unsafe { (*ace).Header.AceType }, 0);
        let sid = unsafe { std::ptr::addr_of_mut!((*ace).SidStart).cast() };
        assert_eq!(sid_string(sid).unwrap(), current_user_sid().unwrap());
    }
}
