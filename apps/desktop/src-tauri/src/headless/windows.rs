//! Private DevTools pipes with an explicit inheritance list and a job for renderer cleanup.

use super::*;
use crate::local_servers::attributes::Attributes;
use std::fs::File;
use std::io::{self, Read};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{DuplicateHandle, DUPLICATE_SAME_ACCESS, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessW, GetCurrentProcess, ResumeThread,
    TerminateProcess, CREATE_NO_WINDOW, CREATE_SUSPENDED, EXTENDED_STARTUPINFO_PRESENT,
    PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

pub(super) struct Child {
    _job: OwnedHandle,
}

fn inherited(handle: HANDLE) -> io::Result<OwnedHandle> {
    let mut copy = std::ptr::null_mut();
    let process = unsafe { GetCurrentProcess() };
    if unsafe { DuplicateHandle(process, handle, process, &mut copy, 0, 1, DUPLICATE_SAME_ACCESS) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(copy) })
}

fn job() -> io::Result<OwnedHandle> {
    let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            handle.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(handle)
}

/// Windows command lines use CRT escaping; profile paths may contain quotes or trailing backslashes.
fn quote(arg: &std::ffi::OsStr) -> Vec<u16> {
    let mut out = vec![b'"' as u16];
    let mut slashes = 0;
    for unit in arg.encode_wide() {
        if unit == b'\\' as u16 {
            slashes += 1;
            continue;
        }
        if unit == b'"' as u16 {
            out.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2 + 1));
        } else {
            out.extend(std::iter::repeat_n(b'\\' as u16, slashes));
        }
        slashes = 0;
        out.push(unit);
    }
    out.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2));
    out.push(b'"' as u16);
    out
}

pub(super) fn spawn_chromium(
    exe: &Path,
    profile: &Path,
    sandboxed: bool,
) -> Result<(Child, File, File, Arc<Mutex<String>>), String> {
    spawn(exe, profile, sandboxed).map_err(|e| format!("could not start Chromium: {e}"))
}

fn spawn(exe: &Path, profile: &Path, sandboxed: bool) -> io::Result<(Child, File, File, Arc<Mutex<String>>)> {
    let (chrome_reads, to_chrome) = std::io::pipe()?;
    let (from_chrome, chrome_writes) = std::io::pipe()?;
    let (from_stderr, stderr_write) = std::io::pipe()?;
    let read = inherited(chrome_reads.as_raw_handle())?;
    let write = inherited(chrome_writes.as_raw_handle())?;
    let err = inherited(stderr_write.as_raw_handle())?;
    let null = std::fs::OpenOptions::new().read(true).write(true).open("NUL")?;
    let null = inherited(null.as_raw_handle())?;
    let handles = [
        read.as_raw_handle(),
        write.as_raw_handle(),
        err.as_raw_handle(),
        null.as_raw_handle(),
    ];
    let mut attributes = Attributes::new(1)?;
    unsafe {
        attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_ptr().cast(), std::mem::size_of_val(&handles))?;
    }
    let job = job()?;
    let mut user_data = std::ffi::OsString::from("--user-data-dir=");
    user_data.push(profile);
    let mut args: Vec<std::ffi::OsString> = vec![
        exe.as_os_str().into(),
        "--remote-debugging-pipe".into(),
        format!(
            "--remote-debugging-io-pipes={},{}",
            read.as_raw_handle() as usize as u32,
            write.as_raw_handle() as usize as u32
        )
        .into(),
        user_data,
        WINDOW.into(),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        "--mute-audio".into(),
    ];
    if !sandboxed {
        args.push("--no-sandbox".into());
    }
    let mut command = Vec::new();
    for (i, arg) in args.iter().enumerate() {
        if i > 0 {
            command.push(b' ' as u16);
        }
        command.extend(quote(arg));
    }
    command.push(0);
    let application: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = null.as_raw_handle();
    startup.StartupInfo.hStdOutput = null.as_raw_handle();
    startup.StartupInfo.hStdError = err.as_raw_handle();
    startup.lpAttributeList = attributes.pointer();
    let mut process = PROCESS_INFORMATION::default();
    if unsafe {
        CreateProcessW(
            application.as_ptr(),
            command.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
            std::ptr::null(),
            std::ptr::null(),
            &startup.StartupInfo,
            &mut process,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let process_handle = unsafe { OwnedHandle::from_raw_handle(process.hProcess) };
    let thread_handle = unsafe { OwnedHandle::from_raw_handle(process.hThread) };
    // Assign before resume, or a renderer spawned in the gap could outlive its session.
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process_handle.as_raw_handle()) } == 0 {
        let error = io::Error::last_os_error();
        unsafe {
            TerminateProcess(process_handle.as_raw_handle(), 1);
        }
        return Err(error);
    }
    if unsafe { ResumeThread(thread_handle.as_raw_handle()) } == u32::MAX {
        return Err(io::Error::last_os_error());
    }
    drop((read, write, err, null, chrome_reads, chrome_writes, stderr_write));
    let stderr = Arc::new(Mutex::new(String::new()));
    let said = stderr.clone();
    std::thread::spawn(move || {
        let mut pipe = from_stderr;
        let mut chunk = [0; 2048];
        while let Ok(n @ 1..) = pipe.read(&mut chunk) {
            let mut said = said.lock().unwrap();
            said.push_str(&String::from_utf8_lossy(&chunk[..n]));
            if said.len() > 16384 {
                let cut = (said.len() - 8192..said.len())
                    .find(|&i| said.is_char_boundary(i))
                    .unwrap_or(0);
                said.drain(..cut);
            }
        }
    });
    Ok((
        Child { _job: job },
        File::from(OwnedHandle::from(to_chrome)),
        File::from(OwnedHandle::from(from_chrome)),
        stderr,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
use crate::local_servers::attributes::Attributes;

    #[test]
    fn quotes_profile_paths_for_create_process() {
        let text = |s: &str| String::from_utf16(&quote(std::ffi::OsStr::new(s))).unwrap();
        assert_eq!(text(r"C:\Users\Jean Doe\"), "\"C:\\Users\\Jean Doe\\\\\"");
        assert_eq!(text("a\"b"), "\"a\\\"b\"");
        assert_eq!(text(""), "\"\"");
    }
}
