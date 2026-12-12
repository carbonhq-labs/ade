//! Getting the matching Chromium runtime onto disk after install.
//!
//! The in-app browser is CEF, and the framework it loads is ~330MB unpacked.
//! Shipped in the bundle it would ride every download and every update, so the
//! bundle carries only the five helper apps and this fetches the framework a
//! few seconds after the window first opens. GodwinMix builds the same CEF
//! revision as the Rust bindings with H.264 and AAC enabled. Same shape as the
//! transcription models: `.part` + rename, size and hash checked before
//! anything is unpacked, progress as an event every few megabytes.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::{fs, sync::Notify};
use ts_rs::TS;

#[cfg(windows)]
#[path = "cef/windows_archive.rs"]
mod windows_archive;

/// The CEF version the `cef` crate in Cargo.toml binds. Framework and
/// bindings have to agree, so bumping the crate means re-pinning [`ARM64`]
/// and [`X64`] below from the matching GodwinMix release as well.
pub const VERSION: &str = "154.0.34";
const BUILD: &str = "154.0.34+g14c5a08+chromium-154.0.8037.98";
const RELEASES: &str = "https://github.com/psmux/godwinmix-cef/releases/download";
const CDN: &str = "https://cef-builds.spotifycdn.com";
#[cfg(target_os = "macos")]
pub const FRAMEWORK: &str = "Chromium Embedded Framework.framework";
#[cfg(target_os = "macos")]
const LIBRARY: &str = "Chromium Embedded Framework";
#[cfg(windows)]
pub const FRAMEWORK: &str = "runtime";
#[cfg(windows)]
const LIBRARY: &str = "libcef.dll";

/// Size and SHA-256 cover the compressed release asset.
struct Tarball {
    platform: &'static str,
    size: u64,
    sha256: &'static str,
}

const ARM64: Tarball = Tarball {
    platform: "macosarm64",
    size: 132_991_086,
    sha256: "c81e0ad863984d5f7e48705400e39bc3af52d272c3cc3c83a72a9307e5bd3b8a",
};

const X64: Tarball = Tarball {
    platform: "macosx64",
    size: 139_508_309,
    sha256: "1f5e0a900470f0e7ba09dc3c0002db6d7a7b57775ed5bb04d74b9b31d5ab144a",
};

const WINDOWS_X64: Tarball = Tarball {
    platform: "windows64",
    size: 172_752_666,
    sha256: "c81c34d048d87276f4a18f0b000206710a1709bb67dd658948b87100e1a538da",
};

fn tarball() -> Option<&'static Tarball> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some(&WINDOWS_X64),
        ("macos", "aarch64") => Some(&ARM64),
        ("macos", "x86_64") => Some(&X64),
        _ => None,
    }
}

impl Tarball {
    /// The archive's top-level directory, which is also its file stem.
    fn root(&self) -> String {
        format!("cef_binary_{BUILD}_{}_minimal", self.platform)
    }

    fn name(&self) -> String {
        format!("{}.tar.bz2", self.root())
    }

    fn url(&self) -> String {
        let name = self.name().replace('+', "%2B");
        if self.platform == "windows64" {
            format!("{CDN}/{name}")
        } else {
            format!("{RELEASES}/cef-{VERSION}/{name}")
        }
    }
}

/// Where the download stands, for the settings row and the browser pane.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum ChromiumStatus {
    /// Not on disk and nothing fetching it: before the first attempt, or
    /// after Remove.
    Absent,
    Downloading { received: u64, total: u64 },
    /// The tarball is verified and being unpacked, ~10s.
    Extracting,
    #[serde(rename_all = "camelCase")]
    Ready { version: String, size_bytes: u64 },
    Failed { message: String },
}

static STATUS: Mutex<Option<ChromiumStatus>> = Mutex::new(None);
/// One download loop at a time; a second request wakes the one in backoff.
static RUNNING: AtomicBool = AtomicBool::new(false);
static WAKE: Notify = Notify::const_new();

/// Current runtime setup state, shared by the browser pane and settings.
pub fn status() -> ChromiumStatus {
    STATUS.lock().unwrap().clone().unwrap_or(ChromiumStatus::Absent)
}

fn set(app: &AppHandle, status: ChromiumStatus) {
    *STATUS.lock().unwrap() = Some(status.clone());
    let _ = app.emit("chromium_status", status);
}

/// A running app still needs its framework on disk when it spawns a new helper.
/// Stock CEF sweeps all of ~/.carbon/cef, so keep these downloads outside it.
fn cache_dir(home: &Path, dev_home: Option<&Path>, arch: &str) -> PathBuf {
    let root = match dev_home {
        Some(dir) => dir.join("cef-dev"),
        None => home.join(".carbon/cef-h264"),
    };
    root.join(arch)
}

fn cef_dir() -> PathBuf {
    let home = std::env::home_dir().unwrap_or_default();
    let dev_home = crate::store::home_override().filter(|_| tauri::is_dev());
    #[cfg(windows)]
    return dev_home.map(|dir| dir.join("cef-dev")).unwrap_or_else(|| home.join(".carbon/cef"));
    #[cfg(target_os = "macos")]
    cache_dir(&home, dev_home.as_deref(), std::env::consts::ARCH)
}

fn version_dir() -> PathBuf {
    cef_dir().join(VERSION)
}

/// The downloaded framework, if its library is there. The directory only
/// ever holds one that unpacked whole, since it lands by rename.
pub fn installed_framework() -> Option<PathBuf> {
    let framework = version_dir().join(FRAMEWORK);
    framework.join(LIBRARY).is_file().then_some(framework)
}

/// Why a tab cannot open right now, worded for the pane and `carbon browser`.
pub fn not_ready_reason() -> String {
    match status() {
        ChromiumStatus::Downloading { received, total } => {
            format!("Chromium is still downloading ({}%)", (received * 100).checked_div(total).unwrap_or(0))
        }
        ChromiumStatus::Extracting => "Chromium is still downloading (unpacking)".into(),
        ChromiumStatus::Failed { message } => {
            format!("Chromium could not be downloaded: {message}. Retry it from Settings.")
        }
        ChromiumStatus::Absent => {
            "Chromium isn't downloaded. Download it from Settings › Integrations.".into()
        }
        ChromiumStatus::Ready { .. } => "Chromium could not start".into(),
    }
}

/// Start the download after the window opens, unless this build is cached.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Some(framework) = installed_framework() {
            set(&app, ready(&framework).await);
            return;
        }
        // Said before the wait, or a tab asked for in these seconds is told
        // to go and press Download in Settings for a download about to start.
        if let Some(tarball) = tarball() {
            set(&app, ChromiumStatus::Downloading { received: 0, total: tarball.size });
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
        run(app).await;
    });
}

/// Download with backoff. Each failure is reported as it happens, so the
/// settings row reads "failed" with Retry through the wait, and Retry cuts
/// the wait short rather than starting a second loop.
async fn run(app: AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        // `notify_one`, not `notify_waiters`: Failed is published before the
        // loop reaches `notified()`, and a Retry pressed in that gap would
        // otherwise wake nobody and leave the reader sitting out the backoff.
        // With no waiter the permit is stored and taken by the next wait.
        WAKE.notify_one();
        return;
    }
    let backoff = [10, 30, 120, 600];
    let mut attempt = 0;
    loop {
        match download(&app).await {
            Ok(()) => break,
            Err(e) => {
                eprintln!("[chromium download err] {e:#}");
                set(&app, ChromiumStatus::Failed { message: format!("{e:#}") });
                let Some(secs) = backoff.get(attempt) else { break };
                attempt += 1;
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(*secs)) => {}
                    _ = WAKE.notified() => {}
                }
            }
        }
    }
    RUNNING.store(false, Ordering::SeqCst);
}

/// Tarball to `.part`, verified, unpacked into a `.part` directory, renamed
/// into place. The real path only ever holds a framework that passed every
/// check, so a killed process leaves nothing [`installed_framework`] believes.
async fn download(app: &AppHandle) -> Result<()> {
    let tarball = tarball().context("no Chromium build for this architecture")?;
    let dir = cef_dir();
    fs::create_dir_all(&dir).await.context("could not create the Chromium cache")?;
    let part = dir.join(format!("{}.part", tarball.name()));

    let total = tarball.size;
    set(app, ChromiumStatus::Downloading { received: 0, total });
    let fetched = crate::download::download_verified(
        &tarball.url(),
        &part,
        total,
        tarball.sha256,
        // Nothing cancels this one: no prompt, no opt-out.
        || false,
        |received| set(app, ChromiumStatus::Downloading { received, total }),
    )
    .await;
    if let Err(e) = fetched {
        let _ = fs::remove_file(&part).await;
        return Err(e);
    }

    set(app, ChromiumStatus::Extracting);
    let stage = dir.join(format!("{VERSION}.part"));
    let _ = fs::remove_dir_all(&stage).await;
    fs::create_dir_all(&stage).await?;
    let unpacked = unpack_runtime(&part, &stage, tarball).await;
    let _ = fs::remove_file(&part).await;
    unpacked?;
    let framework = stage.join(FRAMEWORK);
    if !framework.join(LIBRARY).is_file() {
        bail!("the archive did not contain the framework");
    }

    let _ = fs::remove_dir_all(version_dir()).await;
    fs::rename(&stage, version_dir())
        .await
        .context("could not move Chromium into place")?;
    sweep(&dir).await;

    set(app, ready(&version_dir().join(FRAMEWORK)).await);
    Ok(())
}

#[cfg(target_os = "macos")]
async fn unpack_runtime(part: &Path, stage: &Path, tarball: &Tarball) -> Result<()> {
    let out = tokio::process::Command::new("/usr/bin/tar")
        .arg("-xjf").arg(part).arg("-C").arg(stage).arg("--strip-components=2")
        .arg(format!("{}/Release/{FRAMEWORK}", tarball.root())).output().await.context("could not run tar")?;
    if !out.status.success() {
        bail!("could not unpack the archive: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(())
}

#[cfg(windows)]
async fn unpack_runtime(part: &Path, stage: &Path, tarball: &Tarball) -> Result<()> {
    let (part, runtime, root) = (part.to_path_buf(), stage.join(FRAMEWORK), tarball.root());
    tokio::task::spawn_blocking(move || windows_archive::unpack(&part, &runtime, &root))
        .await.context("unpack task failed")?
}

/// Clear older versions and partial downloads for this architecture only.
async fn sweep(dir: &Path) {
    let Ok(mut entries) = fs::read_dir(dir).await else { return };
    let keep = dir.join(VERSION);
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path == keep {
            continue;
        }
        if path.is_dir() {
            let _ = fs::remove_dir_all(&path).await;
        } else {
            let _ = fs::remove_file(&path).await;
        }
    }
}

async fn ready(framework: &Path) -> ChromiumStatus {
    let path = framework.to_path_buf();
    let size_bytes = tokio::task::spawn_blocking(move || dir_size(&path))
        .await
        .unwrap_or(0);
    ChromiumStatus::Ready { version: VERSION.into(), size_bytes }
}

fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else { return 0 };
    entries
        .flatten()
        .map(|e| {
            let p = e.path();
            if p.is_dir() {
                dir_size(&p)
            } else {
                std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0)
            }
        })
        .sum()
}

/// Whether the framework is mapped into this process. `cef::start` holds
/// the lock from finding the framework to loading it and leaves `true`
/// behind, never cleared: CEF cannot be shut down and started again in one
/// process. [`remove`] holds it across its check and delete, so neither can
/// slip between the other's two halves.
static LOADED: Mutex<bool> = Mutex::new(false);

/// Excludes runtime removal while CEF maps its library.
pub fn load_guard() -> std::sync::MutexGuard<'static, bool> {
    LOADED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Takes the framework off disk. Refused once CEF has loaded it: the
/// browser process would carry on, but Chromium spawns fresh renderer and
/// GPU helpers for the life of a tab, and each of those loads the framework
/// from disk anew.
pub async fn remove(app: &AppHandle) -> Result<()> {
    if RUNNING.load(Ordering::SeqCst) {
        bail!("Chromium is still downloading");
    }
    // Blocking, since the guard is a std mutex `cef::start` takes on the
    // main thread and cannot be held across an await.
    tokio::task::spawn_blocking(|| {
        let loaded = load_guard();
        if *loaded {
            bail!("Chromium is in use. Quit and reopen Carbon, then remove it.");
        }
        match std::fs::remove_dir_all(version_dir()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e).context("could not remove Chromium"),
        }
    })
    .await
    .context("remove task failed")??;
    set(app, ChromiumStatus::Absent);
    Ok(())
}

#[tauri::command]
pub fn chromium_status() -> ChromiumStatus {
    status()
}

/// Fetches now, or wakes a loop already waiting out a failure.
#[tauri::command]
pub fn chromium_download(app: AppHandle) {
    tauri::async_runtime::spawn(run(app));
}

#[tauri::command]
pub async fn chromium_remove(app: AppHandle) -> Result<(), String> {
    remove(&app).await.map_err(|e| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tarball_urls_match_the_codec_release() {
        assert_eq!(
            ARM64.url(),
            "https://github.com/psmux/godwinmix-cef/releases/download/cef-154.0.34/cef_binary_154.0.34%2Bg14c5a08%2Bchromium-154.0.8037.98_macosarm64_minimal.tar.bz2"
        );
        assert_eq!(
            X64.url(),
            "https://github.com/psmux/godwinmix-cef/releases/download/cef-154.0.34/cef_binary_154.0.34%2Bg14c5a08%2Bchromium-154.0.8037.98_macosx64_minimal.tar.bz2"
        );
        assert_eq!(WINDOWS_X64.name(),
            "cef_binary_154.0.34+g14c5a08+chromium-154.0.8037.98_windows64_minimal.tar.bz2");
        assert!(WINDOWS_X64.url().starts_with("https://cef-builds.spotifycdn.com/cef_binary_154.0.34%2B"));
        assert!(!WINDOWS_X64.url().contains('+'));
    }

    #[test]
    fn version_is_the_crate_build_prefix() {
        assert!(BUILD.starts_with(VERSION));
    }

    #[test]
    fn dev_worktrees_do_not_share_downloads() {
        let home = Path::new("/home");
        let dev = |name: &str| cache_dir(home, Some(&home.join(name)), "aarch64");
        assert_ne!(dev("first"), dev("second"));
        assert_ne!(dev("first"), cache_dir(home, None, "aarch64"));
    }

    #[tokio::test]
    async fn upgrade_preserves_stock_and_other_architecture_helpers() {
        let home = std::env::temp_dir().join(format!("carbon-cef-{}", uuid::Uuid::new_v4()));
        let dir = cache_dir(&home, None, "aarch64");
        let stock = home.join(".carbon/cef").join(VERSION);
        let intel = cache_dir(&home, None, "x86_64").join(VERSION);
        let current = dir.join(VERSION);
        let stale = dir.join("old.part");
        assert_ne!(intel, current);
        assert!(!current.starts_with(home.join(".carbon/cef")));
        for path in [&stock, &intel, &current, &stale] {
            fs::create_dir_all(path).await.unwrap();
        }
        sweep(&dir).await;
        assert!(stock.is_dir() && intel.is_dir() && current.is_dir());
        assert!(!stale.exists());
        fs::remove_dir_all(home).await.unwrap();
    }

    #[test]
    fn hashes_are_sha256_hex() {
        for t in [&ARM64, &X64, &WINDOWS_X64] {
            assert_eq!(t.sha256.len(), 64);
            assert!(t.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
        }
    }
}
