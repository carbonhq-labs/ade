use crate::binpath;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use zeroize::Zeroizing;

const KEYCHAIN: &str = "Couldn’t access the Mac Keychain. Unlock it and try again.";
const VERIFY: &str =
    "Claude Code couldn’t verify this token. Check your connection and try a new token.";

#[derive(Serialize, Deserialize)]
struct Connection {
    token: String,
    label: String,
}

#[cfg(not(test))]
mod vault {
    use super::KEYCHAIN;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = if cfg!(debug_assertions) {
        "Carbon Dev Cloud"
    } else {
        "Carbon Cloud"
    };
    const ACCOUNT: &str = "Claude Code";
    const ITEM_NOT_FOUND: i32 = -25300;

    pub(super) fn read() -> Result<Option<Vec<u8>>, String> {
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(data) => Ok(Some(data)),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
            Err(_) => Err(KEYCHAIN.into()),
        }
    }

    pub(super) fn write(data: Option<&[u8]>) -> Result<(), String> {
        match data {
            Some(bytes) => set_generic_password(SERVICE, ACCOUNT, bytes),
            None => delete_generic_password(SERVICE, ACCOUNT),
        }
        .map_err(|_| KEYCHAIN.into())
    }
}

#[cfg(test)]
mod vault {
    use std::sync::Mutex;
    static ENTRY: Mutex<Option<Vec<u8>>> = Mutex::new(None);
    pub(super) fn read() -> Result<Option<Vec<u8>>, String> {
        Ok(ENTRY.lock().unwrap().clone())
    }
    pub(super) fn write(data: Option<&[u8]>) -> Result<(), String> {
        *ENTRY.lock().unwrap() = data.map(<[u8]>::to_vec);
        Ok(())
    }
}

async fn read() -> Result<Option<Connection>, String> {
    let data = tokio::task::spawn_blocking(vault::read)
        .await
        .map_err(|_| KEYCHAIN)??;
    data.map(|bytes| serde_json::from_slice(&Zeroizing::new(bytes)).map_err(|_| KEYCHAIN.into()))
        .transpose()
}

pub(super) async fn saved_login() -> Result<Option<Value>, String> {
    Ok(read()
        .await?
        .map(|c| json!({"CLAUDE_CODE_OAUTH_TOKEN":c.token})))
}

/// A saved token never goes back to the webview.
#[tauri::command]
pub async fn cloud_claude_label() -> Result<Option<String>, String> {
    Ok(read().await?.map(|c| c.label))
}

/// A separate config and environment prevent another account or project hooks from answering.
async fn verify(token: &str) -> Result<(), String> {
    let bin = binpath::claude().await;
    if !bin.is_absolute() {
        return Err("Install Claude Code on this Mac first.".into());
    }
    let dir = tempfile::tempdir().map_err(|_| VERIFY)?;
    let mut cmd = binpath::command(&bin);
    cmd.env_clear()
        .env("PATH", crate::harness::agent_path(&bin))
        .env("HOME", dir.path())
        .env("CLAUDE_CONFIG_DIR", dir.path().join(".claude"))
        .env("CLAUDE_CODE_OAUTH_TOKEN", token)
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .current_dir(dir.path())
        .args([
            "-p",
            "--safe-mode",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--tools",
            "",
            "--max-turns",
            "1",
            "--model",
            "haiku",
            "--output-format",
            "json",
            "Reply with OK.",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(45), cmd.output())
        .await
        .map_err(|_| "Claude Code timed out. Try again.")?
        .map_err(|_| VERIFY)?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| VERIFY)?;
    if !output.status.success() || result["is_error"] != false || result["subtype"] != "success" {
        return Err(VERIFY.into());
    }
    Ok(())
}

/// Replace the Cloud account only after Claude Code accepts the new token.
#[tauri::command]
pub async fn connect_cloud_claude(token: String, label: String) -> Result<String, String> {
    let token = Zeroizing::new(token);
    let value = token.trim();
    if value.is_empty() || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Paste the token printed by claude setup-token.".into());
    }
    let label = label.trim();
    if label.chars().count() > 64 || label.contains(value) {
        return Err("Choose a short label without the token.".into());
    }
    let label = if label.is_empty() {
        "Claude subscription"
    } else {
        label
    };
    verify(value).await?;
    let data = Zeroizing::new(
        serde_json::to_vec(&Connection {
            token: value.into(),
            label: label.into(),
        })
        .map_err(|_| KEYCHAIN)?,
    );
    tokio::task::spawn_blocking(move || vault::write(Some(&data)))
        .await
        .map_err(|_| KEYCHAIN)??;
    Ok(label.into())
}

/// Removing this Mac’s saved connection cannot revoke copies on existing machines.
#[tauri::command]
pub async fn forget_cloud_claude() -> Result<(), String> {
    tokio::task::spawn_blocking(|| vault::write(None))
        .await
        .map_err(|_| KEYCHAIN)?
}
