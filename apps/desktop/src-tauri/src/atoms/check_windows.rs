use std::io;
use tokio::process::Command;

/// Windows ships this shell even when no agent or package manager is installed.
pub(super) fn command(script: &str) -> io::Result<Command> {
    let root = std::env::var_os("SystemRoot")
        .ok_or_else(|| io::Error::other("Windows did not provide SystemRoot."))?;
    let mut command = Command::new(
        std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]);
    command.arg(format!("[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n$ErrorActionPreference = 'Stop'\n{script}"));
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use tokio::io::AsyncBufReadExt;
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };

    #[tokio::test]
    async fn cancellation_stops_descendants_and_keeps_unrelated_processes() -> anyhow::Result<()> {
        let encoded = base64::engine::general_purpose::STANDARD.encode(
            "Start-Sleep -Seconds 30"
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        let script = format!("$p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoLogo', '-NoProfile', '-EncodedCommand', '{encoded}' -PassThru\n$p.Id\nStart-Sleep -Seconds 30");
        let mut unrelated = command("Start-Sleep -Seconds 30")?
            .kill_on_drop(true)
            .spawn()?;
        let mut shell = command(&script)?;
        shell
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let (mut child, job) = crate::local_servers::ProcessTree::spawn(&mut shell)?;
        let mut output = tokio::io::BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            output.read_line(&mut line),
        )
        .await??;
        let pid = line.trim().parse::<u32>()?;
        let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if raw.is_null() {
            return Err(io::Error::last_os_error().into());
        }
        let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
        drop(job);
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 5000) },
            WAIT_OBJECT_0
        );
        tokio::time::timeout(std::time::Duration::from_secs(5), child.wait()).await??;
        assert!(unrelated.try_wait()?.is_none());
        unrelated.kill().await?;
        Ok(())
    }
}
