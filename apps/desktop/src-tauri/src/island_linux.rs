//! Linux companion launcher. The Python source travels inside the desktop binary.
use std::collections::HashMap;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn home() -> PathBuf {
    crate::store::home_override()
        .unwrap_or_else(|| std::env::home_dir().unwrap_or_default().join(".carbon"))
}

pub(super) fn script() -> PathBuf {
    home().join("island-linux.py")
}

/// The private control socket proves the companion is alive, rather than a stale pid file.
async fn control(message: &str) -> bool {
    let request = async {
        let mut socket = tokio::net::UnixStream::connect(home().join("island.sock"))
            .await
            .ok()?;
        socket.write_all(message.as_bytes()).await.ok()?;
        let mut reply = [0; 2];
        socket.read_exact(&mut reply).await.ok()?;
        (reply == *b"ok").then_some(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), request)
        .await
        .is_ok_and(|r| r.is_some())
}

/// Read the same preferences as the companion, scoped to this server's home.
pub async fn prefs() -> HashMap<String, String> {
    tokio::fs::read(home().join("island-prefs.json"))
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Serialize preference writes so two controls cannot overwrite each other's choice.
pub async fn set_pref(name: String, value: String) -> Result<(), String> {
    static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = WRITE.lock().await;
    let mut picks = prefs().await;
    picks.insert(name, value);
    let dir = home();
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let pending = dir.join("island-prefs.json.tmp");
    let bytes = serde_json::to_vec(&picks).map_err(|e| e.to_string())?;
    tokio::fs::write(&pending, bytes)
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::rename(pending, dir.join("island-prefs.json"))
        .await
        .map_err(|e| e.to_string())
}

/// Start the embedded GTK companion only after verifying its runtime dependencies.
pub async fn configure(key: String) -> Result<(), String> {
    static CONFIGURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = CONFIGURE.lock().await;
    set_pref("island.key".into(), key.clone()).await?;
    if key == "off" {
        control("quit").await;
        return Ok(());
    }
    let source = include_str!("../../../island/linux/island.py");
    let script = script();
    let running = running().await;
    if running && tokio::fs::read_to_string(&script).await.as_deref().ok() == Some(source) {
        return Ok(());
    }
    let check = tokio::process::Command::new("/usr/bin/python3")
        .args(["-c", "import gi; gi.require_version('Gtk', '3.0'); gi.require_foreign('cairo'); from gi.repository import Gtk; import cairo; import websocket"])
        .output().await.map_err(|e| format!("Carbon Island needs Python 3: {e}"))?;
    if !check.status.success() {
        return Err("Carbon Island needs python3-gi, gir1.2-gtk-3.0, python3-gi-cairo and python3-websocket. Install them with your distribution's package manager.".into());
    }
    crate::store::write_atomic(&script, source.to_string())
        .await
        .map_err(|e| e.to_string())?;
    if running {
        control("reload").await;
        return Ok(());
    }
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home().join("island.log"))
        .map_err(|e| e.to_string())?;
    let child = tokio::process::Command::new("/usr/bin/python3")
        .arg(&script)
        .env("CARBON_HOME", home())
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log)
        .spawn()
        .map_err(|e| format!("could not start Carbon Island: {e}"))?;
    // Reap the child without tying its lifetime to Carbon's window.
    tokio::spawn(async move {
        let mut child = child;
        let _ = child.wait().await;
    });
    Ok(())
}

/// Only an answering companion can take requests away from desktop banners.
pub async fn running() -> bool {
    control("ping").await
}

/// Finished-session delivery shares the companion's local inbox.
pub async fn done(session: String) -> Result<(), String> {
    if std::path::Path::new(&session).file_name() != Some(std::ffi::OsStr::new(&session)) {
        return Err("Invalid session id".into());
    }
    let dir = home().join("island-done");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::write(dir.join(session), b"")
        .await
        .map_err(|e| e.to_string())
}
