//! Linux ships its runtime with the package; the package manager owns updates.
use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum ChromiumStatus {
    Ready {
        version: String,
        #[serde(rename = "sizeBytes")]
        size_bytes: u64,
    },
    Failed {
        message: String,
    },
}

pub(crate) fn check_sandbox(root: &std::path::Path) -> Result<(), String> {
    static CHECK: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
    CHECK.get_or_init(|| {
        let status = std::process::Command::new(root.join("carbon-helper"))
            .arg("--check-user-namespace")
            .status().map_err(|e| format!("Cannot start the Chromium helper. {e}"))?;
        if !status.success() {
            return Err("Chromium needs permission to create user namespaces. Check your distribution’s sandbox policy for carbon-helper.".into());
        }
        Ok(())
    }).clone()
}

/// Reports the runtime installed with the Linux package.
#[tauri::command]
pub fn chromium_status() -> ChromiumStatus {
    let root = std::env::var_os("CARBON_CEF_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join("../lib/carbon/cef")))
        });
    if let Some(size) = root
        .as_ref()
        .and_then(|p| std::fs::metadata(p.join("libcef.so")).ok())
        .map(|m| m.len())
    {
        if let Err(message) = check_sandbox(root.as_ref().unwrap()) {
            return ChromiumStatus::Failed { message };
        }
        ChromiumStatus::Ready {
            version: "154.0.34".into(),
            size_bytes: size,
        }
    } else {
        ChromiumStatus::Failed {
            message: "Reinstall the Carbon package to restore its Chromium runtime".into(),
        }
    }
}

/// Package-managed files must be repaired through the installer.
#[tauri::command]
pub fn chromium_download() -> Result<(), String> {
    Err("Chromium is included in the Linux Carbon package; reinstall Carbon to repair it".into())
}

/// Prevents removing files owned by the Linux package manager.
#[tauri::command]
pub fn chromium_remove() -> Result<(), String> {
    Err("Chromium is part of the Linux Carbon package".into())
}
