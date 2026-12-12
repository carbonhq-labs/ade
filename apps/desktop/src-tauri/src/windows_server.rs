use crate::{machines, serve, servers, store};
use anyhow::{bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

const STOPPED: &str = "server-stopped";

/// Handle login, installer and shutdown requests without starting WebView2.
pub async fn handle_command() -> Option<Result<()>> {
    match std::env::args_os().nth(1)?.to_str()? {
        "--background" => Some(supervise(true).await),
        "--recover-server" => Some(supervise(false).await),
        "--prepare-update" => Some(stop_server(true).await.map(|_| ())),
        "--stop-server" => Some(stop().await),
        "--install-cli" => Some(crate::cli::configure(true)),
        "--uninstall-cli" => Some(crate::cli::configure(false)),
        _ => None,
    }
}

fn acquire(home: &Path, name: &str) -> Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join(name))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

fn running(home: &Path) -> Result<bool> {
    Ok(acquire(home, "supervisor.lock")?.is_none() || acquire(home, "serve.lock")?.is_none())
}

fn clear_stop(home: &Path) -> Result<()> {
    match std::fs::remove_file(home.join(STOPPED)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn resume(home: &Path) -> Result<()> {
    let _guard = acquire(home, "server-control.lock")?.context("The server is stopping")?;
    clear_stop(home)
}

fn command(mode: &str) -> Result<Command> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg(mode)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null());
    Ok(cmd)
}

/// Login and a simultaneous app launch must share one restart loop.
async fn supervise(explicit: bool) -> Result<()> {
    let home = store::get_home_app_dir().await?;
    if explicit {
        resume(&home)?;
    }
    let Some(_guard) = acquire(&home, "supervisor.lock")? else {
        return Ok(());
    };
    let mut failures = 0;
    loop {
        if home.join(STOPPED).try_exists()? || acquire(&home, "serve.lock")?.is_none() {
            return Ok(());
        }
        let started = std::time::Instant::now();
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(home.join(serve::SERVER_LOG))?;
        let mut cmd = command("--serve")?;
        cmd.stdout(log.try_clone()?).stderr(log);
        let bin = std::env::current_exe()?.with_file_name("bin");
        if bin.join("carbon.exe").is_file() {
            let path = std::env::var_os("PATH").unwrap_or_default();
            cmd.env(
                "PATH",
                std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&path)))?,
            );
        }
        let status = tokio::process::Command::from(cmd).status().await?;
        if status.success() {
            return Ok(());
        }
        if status.code() == Some(75) || started.elapsed() > Duration::from_secs(60) {
            failures = 0;
        } else {
            failures += 1;
            if failures >= 5 {
                bail!(
                    "Carbon server repeatedly failed to start. See {}",
                    home.join(serve::SERVER_LOG).display()
                );
            }
        }
        let retry = tokio::time::Instant::now() + Duration::from_secs(1 << failures);
        while tokio::time::Instant::now() < retry {
            if home.join(STOPPED).try_exists()? {
                return Ok(());
            }
            sleep(Duration::from_millis(100)).await;
        }
    }
}

/// A fresh app launch may restart a server that the CLI explicitly stopped.
pub async fn ensure() -> Result<()> {
    let home = store::get_home_app_dir().await?;
    resume(&home)?;
    recover_if_stopped().await
}

/// A delayed recovery child must check the same marker again before spawning.
pub async fn recover_if_stopped() -> Result<()> {
    let home = store::get_home_app_dir().await?;
    if !home.join(STOPPED).try_exists()? && !running(&home)? {
        command("--recover-server")?
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
    }
    Ok(())
}

async fn request_idle_shutdown() -> Result<bool> {
    let Ok((url, token, _)) = servers::local_address().await else {
        return Ok(false);
    };
    let Ok((mut socket, _)) =
        machines::admit_with(&url, json!({"v":serve::PROTOCOL,"token":token})).await
    else {
        return Ok(false);
    };
    socket
        .send(Message::text(
            json!({"id":1,"cmd":"stop_for_update"}).to_string(),
        ))
        .await?;
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Close(_) => break,
            Message::Text(text) => {
                let frame: Value = serde_json::from_str(&text)?;
                if frame["id"] == 1 {
                    if let Some(reason) = frame["err"].as_str() {
                        bail!("{reason}");
                    }
                }
            }
            _ => {}
        }
    }
    Ok(true)
}

async fn request_full_shutdown() -> Result<bool> {
    let endpoint = crate::orchestration::socket_path().context("No Carbon pipe for this home")?;
    let result = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let mut pipe = carbon_proto::windows::connect(&endpoint.to_string_lossy())?;
        pipe.write_all(carbon_proto::windows::STOP_SERVER.as_bytes())
    })
    .await?;
    match result {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

/// Stop only the server that authenticates for this home, never a PID left by a previous run.
async fn request_stop(home: &Path, updating: bool) -> Result<()> {
    loop {
        // A supervisor in backoff owns no server endpoint. It exits on the marker.
        if acquire(home, "serve.lock")?.is_some() {
            if !running(home)? {
                return Ok(());
            }
            sleep(Duration::from_millis(100)).await;
            continue;
        }
        let sent = if updating {
            request_idle_shutdown().await?
        } else {
            request_full_shutdown().await?
        };
        if sent {
            break;
        }
        sleep(Duration::from_millis(100)).await;
    }
    while running(home)? {
        sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

/// Return whether a failed install should undo this stop, preserving earlier CLI stops.
pub async fn stop_server(updating: bool) -> Result<bool> {
    let home = store::get_home_app_dir().await?;
    let _guard =
        acquire(&home, "server-control.lock")?.context("The server is already stopping")?;
    let created = match store::create_private_file(&home.join(STOPPED)) {
        Ok(_) => true,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(e) => return Err(e.into()),
    };
    let result = timeout(Duration::from_secs(12), request_stop(&home, updating))
        .await
        .context("The local server did not stop in time")
        .and_then(|r| r);
    if result.is_err() && created {
        clear_stop(&home)?;
    }
    result.map(|_| created)
}

/// A complete quit explicitly ends running turns.
pub async fn stop() -> Result<()> {
    stop_server(false).await.map(|_| ())
}
