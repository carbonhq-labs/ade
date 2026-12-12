use crate::local_servers::{attributes::Attributes, windows_shell, ProcessTree};
use portable_pty::PtySize;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
use windows_sys::Win32::System::{
    Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON},
    Threading::{
        CreateProcessW, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT,
        PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_JOB_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        STARTF_USESTDHANDLES, STARTUPINFOEXW,
    },
};

struct Console(HPCON);

impl Drop for Console {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.0) };
    }
}

pub(super) struct Terminal {
    job: Option<ProcessTree>,
    console: Option<Console>,
}

fn dimensions(size: PtySize) -> COORD {
    COORD {
        X: size.cols.min(i16::MAX as u16) as i16,
        Y: size.rows.min(i16::MAX as u16) as i16,
    }
}

fn environment() -> Vec<u16> {
    let mut vars: Vec<_> = std::env::vars_os()
        .filter(|(k, _)| !k.eq_ignore_ascii_case("TERM"))
        .collect();
    vars.push(("TERM".into(), "xterm-256color".into()));
    vars.sort_by_cached_key(|(key, _)| key.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (key, value) in vars {
        block.extend(key.encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

impl Terminal {
    /// Pass the job alongside the console so even a shell profile's first command is owned.
    pub(super) fn spawn(
        cwd: &str,
        size: PtySize,
    ) -> io::Result<(Self, io::PipeReader, Box<dyn io::Write + Send>)> {
        let (input, writer) = io::pipe()?;
        let (reader, output) = io::pipe()?;
        let mut handle = 0;
        let hr = unsafe {
            CreatePseudoConsole(
                dimensions(size),
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &mut handle,
            )
        };
        if hr < 0 {
            return Err(io::Error::from_raw_os_error(hr));
        }
        let console = Console(handle);
        drop((input, output));
        let job = ProcessTree::empty_job()?;
        let jobs = [job.handle()];
        let mut attributes = Attributes::new(2)?;
        unsafe {
            attributes.set(
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                handle as *const _,
                size_of::<HPCON>(),
            )?;
            attributes.set(
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                jobs.as_ptr().cast(),
                size_of_val(&jobs),
            )?;
        }
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        // Let the pseudoconsole supply all three streams even when Carbon itself was redirected.
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
        startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
        startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
        startup.lpAttributeList = attributes.pointer();
        let shell = windows_shell();
        let application: Vec<_> = shell.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut command: Vec<_> = "powershell.exe -NoLogo"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let cwd: Vec<_> = cwd.encode_utf16().chain(Some(0)).collect();
        let env = environment();
        let mut process = PROCESS_INFORMATION::default();
        if unsafe {
            CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                env.as_ptr().cast(),
                cwd.as_ptr(),
                &startup.StartupInfo,
                &mut process,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        drop(attributes);
        unsafe {
            drop(OwnedHandle::from_raw_handle(process.hThread));
            drop(OwnedHandle::from_raw_handle(process.hProcess));
        }
        Ok((
            Self {
                job: Some(job),
                console: Some(console),
            },
            reader,
            Box::new(writer),
        ))
    }

    pub(super) fn resize(&self, size: PtySize) -> io::Result<()> {
        let console = self
            .console
            .as_ref()
            .ok_or_else(|| io::Error::other("Terminal closed"))?;
        let hr = unsafe { ResizePseudoConsole(console.0, dimensions(size)) };
        if hr < 0 {
            return Err(io::Error::from_raw_os_error(hr));
        }
        Ok(())
    }

    pub(super) fn stop(&mut self) {
        self.job.take();
        self.console.take();
    }
}
