//! Which apps on this machine can open a path — a session's working directory
//! from the right panel's split button, or one file from a transcript row.
//!
//! External apps are discovered and opened through the host platform.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{LazyLock, Mutex},
};

use serde::Serialize;
use ts_rs::TS;

use crate::harness::Harness;

/// Which run of the menu an app belongs to. Not cosmetic: "open in Cursor" and
/// "open in Ghostty" are different asks, and a flat list of both reads as one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "snake_case")]
pub enum ExternalAppKind {
    Editor,
    Terminal,
    /// Finder. Its own kind rather than an editor, because it is the entry
    /// every machine has and the one the reader falls back to.
    Files,
}

/// An installed app a path can be handed to.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct ExternalApp {
    /// The bundle or executable's absolute path, used to open this exact installation.
    ///
    /// Deliberately not a bundle identifier. `open -b` hands the id to Launch
    /// Services, which picks whichever copy it has indexed — so a second
    /// install of an editor, or a stale index, silently opens the wrong one.
    /// The scan found this bundle by path; the path is what it knows.
    pub path: String,
    pub name: String,
    pub kind: ExternalAppKind,
    /// The app's own icon as a `data:` PNG, or `None` where none could be read.
    /// Absent is ordinary — a bundle can keep its icon in an asset catalog with
    /// no `.icns` beside it — so the button falls back to a glyph rather than
    /// treating this as a failure.
    pub icon: Option<String>,
}

/// One row of the curated table: the bundle's file name, what to call it, and
/// which run it sits in.
struct Known {
    /// Matched on the bundle's file name **exactly**, never as a substring.
    /// `Cloudflare WARP.app` is not `Warp.app`, and a contains-check lists it
    /// as a terminal that then ignores the directory.
    bundle: &'static str,
    name: &'static str,
    kind: ExternalAppKind,
}

const fn editor(bundle: &'static str, name: &'static str) -> Known {
    Known {
        bundle,
        name,
        kind: ExternalAppKind::Editor,
    }
}

const fn terminal(bundle: &'static str, name: &'static str) -> Known {
    Known {
        bundle,
        name,
        kind: ExternalAppKind::Terminal,
    }
}

/// The apps this menu knows how to hand a path to, in the order drawn.
///
/// Curated rather than discovered, and the curation *is* the guarantee: every
/// entry here takes a directory as `open -a <bundle> <dir>`, and every
/// [`ExternalAppKind::Editor`] takes a single file the same way — which is what
/// a filename in the transcript is handed to. Reading each found
/// bundle's `CFBundleDocumentTypes` for `public.folder` was the alternative and
/// it is the wrong gate — `open -a` names the app outright rather than asking
/// Launch Services to rank handlers, so it reaches apps that declare nothing
/// (MacVim declares no folder type and opens one fine). Gating on the
/// declaration would hide apps that work.
///
/// An app absent from this table costs one entry, never the list.
const KNOWN: &[Known] = &[
    editor("Visual Studio Code.app", "VS Code"),
    editor("Visual Studio Code - Insiders.app", "VS Code Insiders"),
    editor("Cursor.app", "Cursor"),
    editor("Windsurf.app", "Windsurf"),
    editor("Zed.app", "Zed"),
    editor("Zed Preview.app", "Zed Preview"),
    editor("Sublime Text.app", "Sublime Text"),
    editor("Nova.app", "Nova"),
    editor("BBEdit.app", "BBEdit"),
    editor("Xcode.app", "Xcode"),
    editor("IntelliJ IDEA.app", "IntelliJ IDEA"),
    editor("IntelliJ IDEA CE.app", "IntelliJ IDEA CE"),
    editor("WebStorm.app", "WebStorm"),
    editor("PyCharm.app", "PyCharm"),
    editor("PyCharm CE.app", "PyCharm CE"),
    editor("GoLand.app", "GoLand"),
    editor("RustRover.app", "RustRover"),
    editor("CLion.app", "CLion"),
    editor("PhpStorm.app", "PhpStorm"),
    editor("RubyMine.app", "RubyMine"),
    editor("DataGrip.app", "DataGrip"),
    editor("Android Studio.app", "Android Studio"),
    editor("VimR.app", "VimR"),
    editor("MacVim.app", "MacVim"),
    terminal("Ghostty.app", "Ghostty"),
    terminal("iTerm.app", "iTerm"),
    terminal("Warp.app", "Warp"),
    terminal("WezTerm.app", "WezTerm"),
    terminal("Terminal.app", "Terminal"),
];

/// Finder, which is in none of the scanned directories and on every mac.
const FINDER: &str = "/System/Library/CoreServices/Finder.app";

/// Where a `.app` bundle lives. One `read_dir` each and no `mdfind`: Spotlight
/// can be off or still indexing, and the common case is an app that is not
/// installed at all — where a per-app query is a spawn that answers nothing.
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/Applications/Utilities"),
        // Setapp keeps its own subfolder under /Applications.
        PathBuf::from("/Applications/Setapp"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
    ];
    // Where JetBrains Toolbox and per-user installs land.
    if let Some(home) = std::env::home_dir() {
        dirs.push(home.join("Applications"));
    }
    dirs
}

/// Bundle file name to its path, for every `.app` in `dirs`.
fn installed(dirs: &[PathBuf]) -> HashMap<String, PathBuf> {
    let mut found = HashMap::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".app") {
                continue;
            }
            // First directory wins, so a machine-wide install outranks the
            // user's own copy — the order Launch Services itself prefers.
            found.entry(name).or_insert_with(|| entry.path());
        }
    }
    found
}

/// Icons cost two spawns each, so they are read once per bundle path and held
/// for the life of the process. Keyed by path, so an app that moves is read
/// again rather than drawn with the old one.
static ICONS: LazyLock<Mutex<HashMap<PathBuf, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The `.icns` a bundle names as its icon.
///
/// `CFBundleIconFile` may or may not carry the extension, so both spellings are
/// tried; `AppIcon` is the fallback for a bundle that names none.
fn icns_path(bundle: &Path) -> Option<PathBuf> {
    let resources = bundle.join("Contents/Resources");

    let named = Command::new("plutil")
        .args(["-extract", "CFBundleIconFile", "raw", "-o", "-"])
        .arg(bundle.join("Contents/Info.plist"))
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|name| !name.is_empty());

    named
        .into_iter()
        .chain(std::iter::once("AppIcon".to_string()))
        .flat_map(|name| {
            let with_ext = if name.ends_with(".icns") {
                name.clone()
            } else {
                format!("{name}.icns")
            };
            [resources.join(with_ext), resources.join(name)]
        })
        .find(|path| path.is_file())
}

/// The bundle's icon as a `data:` PNG, read through `sips` — on every mac, and
/// the only thing here that turns an `.icns` into something a webview draws.
fn read_icon(bundle: &Path) -> Option<String> {
    if let Ok(cache) = ICONS.lock() {
        if let Some(hit) = cache.get(bundle) {
            return hit.clone();
        }
    }

    let icon = icns_path(bundle).and_then(|icns| {
        // A temp file rather than stdout: `sips` writes the paths it worked on
        // to stdout and only ever writes the image to a path.
        let out = std::env::temp_dir().join(format!("carbon-appicon-{}.png", uuid::Uuid::now_v7()));
        let ok = Command::new("sips")
            .args(["-s", "format", "png", "-Z", "64"])
            .arg(&icns)
            .arg("--out")
            .arg(&out)
            .output()
            .is_ok_and(|done| done.status.success());

        let bytes = ok.then(|| std::fs::read(&out).ok()).flatten();
        let _ = std::fs::remove_file(&out);

        bytes.map(|bytes| {
            use base64::Engine as _;
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )
        })
    });

    if let Ok(mut cache) = ICONS.lock() {
        cache.insert(bundle.to_path_buf(), icon.clone());
    }
    icon
}

/// Every known app in `installed`, in [`KNOWN`]'s order, then Finder — with no
/// icons yet. Split from [`detect`] so the order can be pinned by a test that
/// spawns nothing.
///
/// Finder sits at the end rather than the front on purpose: it is the entry
/// every machine has, so leading with it puts the least specific answer where
/// the eye lands first.
fn resolve(installed: &HashMap<String, PathBuf>, finder: &Path) -> Vec<ExternalApp> {
    let mut apps: Vec<ExternalApp> = KNOWN
        .iter()
        .filter_map(|known| {
            let path = installed.get(known.bundle)?;
            Some(ExternalApp {
                path: path.to_string_lossy().into_owned(),
                name: known.name.to_string(),
                kind: known.kind,
                icon: None,
            })
        })
        .collect();

    if finder.is_dir() {
        apps.push(ExternalApp {
            path: finder.to_string_lossy().into_owned(),
            name: "Finder".to_string(),
            kind: ExternalAppKind::Files,
            icon: None,
        });
    }

    apps
}

#[cfg(not(target_os = "windows"))]
fn detect() -> Vec<ExternalApp> {
    let mut apps = resolve(&installed(&search_dirs()), Path::new(FINDER));
    for app in &mut apps {
        app.icon = read_icon(Path::new(&app.path));
    }
    apps
}

/// The apps that can open a path on this machine.
///
/// Re-scanned on every call rather than held for the process: the walk is a
/// handful of `read_dir`s, and only the icons are dear enough to cache — so an
/// editor installed while Carbon is running shows up the next time the panel
/// asks, instead of needing a restart the way the slash-command cache does.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_open_apps() -> Vec<ExternalApp> {
    #[cfg(target_os = "linux")]
    return tokio::task::spawn_blocking(linux_apps)
        .await
        .unwrap_or_default();
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return Vec::new();
    }
    tokio::task::spawn_blocking(detect)
        .await
        .unwrap_or_default()
}

/// Hands `path` to the app at `app_path`.
///
/// `open -a <bundle> <path>` and not `open -b <id>`, for [`ExternalApp::path`]'s
/// reason. A directory or a file alike: `open -a` names the app outright, and
/// Launch Services hands it whichever the path is. Nothing here reaches a
/// shell, so injection is not the risk — but a path whose name opens with `-`
/// parses as a flag, which `--` ends.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_in_app(app_path: String, path: String, line: Option<u32>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    return tokio::task::spawn_blocking(move || windows_apps::open(&app_path, &path, line))
        .await
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "linux")]
    return linux_open(&app_path, &path).await;
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = line;
        let out = tokio::process::Command::new("open")
            .arg("-a")
            .arg(&app_path)
            .arg("--")
            .arg(&path)
            .output()
            .await
            .map_err(|err| format!("could not run open: {err}"))?;

        if out.status.success() {
            return Ok(());
        }

        // `open`'s own sentence names the cure — a moved bundle, a directory that
        // is gone — where the exit code names nothing.
        Err(crate::git::stderr_or(&out, || {
            format!("could not open {path}")
        }))
    }
}

/// During an in-place update two processes can share the installed path. Keep the newer one.
#[cfg(target_os = "macos")]
fn installed_island(installed: &Path, running: impl Iterator<Item = (Option<PathBuf>, f64)>) -> Option<usize> {
    running
        .enumerate()
        .filter_map(|(index, (path, launched))| {
            (path?.canonicalize().ok()? == installed).then_some((index, launched))
        })
        .max_by(|(_, a), (_, b)| a.total_cmp(b))
        .map(|(index, _)| index)
}

#[cfg(target_os = "linux")]
#[path = "island_linux.rs"]
mod island_linux;

const ISLAND_BUNDLE_ID: &str = "com.yogesh.carbon.island";

/// Return the processes asked to quit so the launcher can wait for their shortcuts to be released.
#[cfg(target_os = "macos")]
fn quit_other_islands(app: &Path) -> Result<Vec<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>>, String> {
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;

    let installed = app.canonicalize().map_err(|err| format!("could not locate Carbon Island: {err}"))?;
    let mut islands = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ISLAND_BUNDLE_ID))
        .to_vec();
    let instances = islands.iter().map(|island| {
        let path = island.bundleURL().and_then(|url| url.to_file_path());
        let launched = island.launchDate().map_or(0.0, |date| date.timeIntervalSince1970());
        (path, launched)
    });
    if let Some(index) = installed_island(&installed, instances) {
        islands.swap_remove(index);
    }
    for island in &islands {
        if !island.terminate() && !island.isTerminated() {
            return Err("could not quit the previous Carbon Island".into());
        }
    }
    Ok(islands)
}

/// Dictation can delay a graceful quit. Only the latest configuration should finish the handoff.
#[cfg(target_os = "macos")]
async fn wait_for_island_handoff(still_running: impl Fn() -> bool, superseded: impl Fn() -> bool) -> bool {
    while !superseded() {
        if !still_running() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    false
}

/// Writes the modifier that opens Carbon Island (`control`, `option`, `command`)
/// into the island's own preferences, which it reads at every tap, and starts it
/// to match — or quits it, for `off`.
///
/// Its own defaults domain rather than `settings.json`, since the island is the
/// one that reads it. `open` without `-n` is a no-op for an island already up,
/// and it outlives Carbon on purpose: it talks to the background server, which
/// does too — so the launch also pings it, and an island left on a binary an
/// update replaced restarts onto the new one. A dev build with no island built
/// into `apps/island/out` only writes the pick.
#[cfg_attr(feature = "desktop", tauri::command)]
#[cfg(not(target_os = "windows"))]
pub async fn configure_island(key: String) -> Result<(), String> {
    if !matches!(key.as_str(), "control" | "option" | "command" | "off") {
        return Err(format!("unknown island key {key}"));
    }
    #[cfg(target_os = "linux")]
    { island_linux::configure(key).await }
    #[cfg(not(target_os = "linux"))]
    {
        use std::sync::atomic::{AtomicU64, Ordering};
        use tokio::process::Command;
        // A new pick supersedes a handoff still waiting for dictation to finish.
        static REVISION: AtomicU64 = AtomicU64::new(0);
        static CONFIGURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let revision = REVISION.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let superseded = || REVISION.load(Ordering::Relaxed) != revision;
        let _guard = CONFIGURE.lock().await;
        if superseded() {
            return Ok(());
        }
        async fn run(cmd: &mut Command) -> Result<std::process::Output, String> {
            cmd.output().await.map_err(|err| format!("could not configure the island: {err}"))
        }
        run(Command::new("defaults").args(["write", ISLAND_BUNDLE_ID, "island.key", "-string", &key])).await?;
        if key == "off" {
            // Exit 1 is "nothing running", which is what was asked for.
            run(Command::new("pkill").args(["-x", "Carbon Island"])).await?;
            return Ok(());
        }
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.parent()?.join("Helpers/Carbon Island.app")));
        // `tauri dev` bundles no island, so a debug build falls back to the one
        // `apps/island/build.sh apps/island/out` leaves in the tree.
        let local = cfg!(debug_assertions)
            .then(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../island/out/Carbon Island.app")));
        let Some(app) = bundled.into_iter().chain(local).find(|app| app.exists())
        else {
            return Ok(());
        };
        #[cfg(target_os = "macos")]
        let retiring = quit_other_islands(&app)?;
        #[cfg(target_os = "macos")]
        if !wait_for_island_handoff(|| retiring.iter().any(|island| !island.isTerminated()), superseded).await {
            return Ok(());
        }
        let mut open = Command::new("open");
        open.arg("-g");
        // The island finds its server through the home, so a moved one must ride along.
        if let Some(home) = crate::store::home_override() {
            open.arg("--env").arg(format!("CARBON_HOME={}", home.display()));
        }
        let out = run(open.arg(&app)).await?;
        if out.status.success() {
            run(Command::new("notifyutil").args(["-p", "com.yogesh.carbon.island.update"])).await?;
            return Ok(());
        }
        Err(crate::git::stderr_or(&out, || "could not start Carbon Island".into()))
    }
}

/// Configure the native Windows companion without starting a Mac helper.
#[cfg(all(target_os = "windows", feature = "desktop"))]
#[tauri::command]
pub async fn configure_island(key: String) -> Result<(), String> {
    if !matches!(key.as_str(), "control" | "option" | "command" | "off") {
        return Err(format!("unknown island key {key}"));
    }
    crate::island_windows::configure(key).await
}

/// The session Carbon's window has open, which the island opens on when tapped
/// over a frontmost Carbon. Held here since the island asks through the server,
/// and the server can only ask the app's Rust side.
static APP_SELECTION: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The frontend reports its selection on every change; `None` is no session open.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_app_selection(session_id: Option<String>) {
    *APP_SELECTION.lock().unwrap_or_else(|e| e.into_inner()) = session_id;
}

pub fn app_selection() -> Option<String> {
    APP_SELECTION.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Whether Carbon Island is running, asked at each permission or question so a
/// island the reader quit never swallows the banner that would have replaced it.
#[cfg_attr(feature = "desktop", tauri::command)]
#[cfg(not(target_os = "windows"))]
pub async fn island_running() -> bool {
    #[cfg(target_os = "linux")]
    { island_linux::running().await }
    #[cfg(not(target_os = "linux"))]
    {
        tokio::process::Command::new("pgrep")
            .args(["-x", "Carbon Island"])
            .output()
            .await
            .is_ok_and(|out| out.status.success())
    }
}

/// Only a loaded Windows companion can replace a notification banner.
#[cfg(all(target_os = "windows", feature = "desktop"))]
#[tauri::command]
pub async fn island_running() -> bool {
    crate::island_windows::running()
}

/// Hands a finished session to Carbon Island, which shows it in place of the
/// banner. A Darwin notification carries no payload, so each session is an
/// empty file named for it in `island_done_dir`: the island deletes only the
/// files it read, where a shared list read and then cleared would drop one
/// written between the two.
#[cfg_attr(feature = "desktop", tauri::command)]
#[cfg(not(target_os = "windows"))]
pub async fn island_done(session_id: String) -> Result<(), String> {
    // The id names a file, so nothing that could step out of the directory.
    if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("not a session id".into());
    }
    #[cfg(target_os = "linux")]
    { island_linux::done(session_id).await }
    #[cfg(not(target_os = "linux"))]
    {
        let dir = island_done_dir().ok_or("no home directory")?;
        tokio::fs::create_dir_all(&dir).await.map_err(|err| format!("could not reach the island: {err}"))?;
        tokio::fs::write(dir.join(&session_id), b"").await.map_err(|err| format!("could not reach the island: {err}"))?;
        tokio::process::Command::new("notifyutil").args(["-p", "com.yogesh.carbon.island.done"]).output().await.ok();
        Ok(())
    }
}

/// Send completion directly to the Windows companion, which shares the app's lifetime.
#[cfg(all(target_os = "windows", feature = "desktop"))]
#[tauri::command]
pub async fn island_done(session_id: String) -> Result<(), String> {
    crate::island_windows::done(session_id)
}

/// The island's inbox for finished sessions; `Delegate.doneDir` in the island names it too.
fn island_done_dir() -> Option<std::path::PathBuf> {
    Some(std::env::home_dir()?.join("Library/Caches/com.yogesh.carbon.island/done"))
}

/// The island preferences Settings draws. The island's own right-click menu
/// writes the first three as well (a pinch writes the transcript too), so they
/// are read back rather than kept here, and `captureTaken` is the island's
/// alone: the chord it could not register.
const ISLAND_PREFS: [&str; 6] =
    ["island.placement", "island.mode", "island.transcript", "island.tap", "island.captureKey", "island.captureTaken"];

fn island_pref_valid(name: &str, value: &str) -> bool {
    match name {
        "island.placement" => matches!(value, "notch" | "bottom"),
        "island.mode" => matches!(value, "compact" | "expanded"),
        "island.transcript" => matches!(value, "shown" | "hidden"),
        "island.notificationSound" => matches!(value, "on" | "off"),
        "island.tap" => matches!(value, "single" | "double"),
        // A Carbon key code and modifier mask, or none.
        "island.captureKey" => {
            value == "none" || matches!(value.split_once(' '), Some((k, m)) if k.parse::<u32>().is_ok() && m.parse::<u32>().is_ok())
        }
        _ => false,
    }
}

/// The island's stored picks, by name; an absent one is the island's default.
#[cfg_attr(feature = "desktop", tauri::command)]
#[cfg(not(target_os = "windows"))]
pub async fn island_prefs() -> std::collections::HashMap<String, String> {
    #[cfg(target_os = "linux")]
    {
        let mut prefs = island_linux::prefs().await;
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            prefs.insert("island.wayland".into(), island_linux::script().to_string_lossy().into_owned());
        }
        prefs
    }
    #[cfg(not(target_os = "linux"))]
    {
        let reads = ISLAND_PREFS.map(|name| async move {
            let out = tokio::process::Command::new("defaults")
                .args(["read", ISLAND_BUNDLE_ID, name])
                .output()
                .await
                .ok()
                .filter(|out| out.status.success())?;
            Some((name.to_string(), String::from_utf8_lossy(&out.stdout).trim().to_string()))
        });
        futures_util::future::join_all(reads).await.into_iter().flatten().collect()
    }
}

/// Read Windows picks from the shared configuration home.
#[cfg(all(target_os = "windows", feature = "desktop"))]
#[tauri::command]
pub async fn island_prefs() -> std::collections::HashMap<String, String> {
    crate::island_windows::prefs().await
}

/// Writes one island pick and tells a running island to read it again, through a
/// Darwin notification: it caches the picks, and holds its capture key.
#[cfg_attr(feature = "desktop", tauri::command)]
#[cfg(not(target_os = "windows"))]
pub async fn set_island_pref(name: String, value: String) -> Result<(), String> {
    if !island_pref_valid(&name, &value) {
        return Err(format!("not an island setting: {name} = {value}"));
    }
    #[cfg(target_os = "linux")]
    { island_linux::set_pref(name, value).await }
    #[cfg(not(target_os = "linux"))]
    {
        use tokio::process::Command;
        let out = Command::new("defaults")
            .args(["write", ISLAND_BUNDLE_ID, &name, "-string", &value])
            .output()
            .await
            .map_err(|err| format!("could not save the island setting: {err}"))?;
        if !out.status.success() {
            return Err(crate::git::stderr_or(&out, || "could not save the island setting".into()));
        }
        // An island that is not running reads the file when it starts. Position and
        // layout, and the transcript, are only judged on screen, so those open the panel to show them.
        let ping = match name.as_str() {
            "island.notificationSound" => return Ok(()), // Read at each chime.
            "island.placement" | "island.mode" | "island.transcript" => "com.yogesh.carbon.island.show",
            _ => "com.yogesh.carbon.island.prefs",
        };
        Command::new("notifyutil").args(["-p", ping]).output().await.ok();
        Ok(())
    }
}

/// Apply the same preference vocabulary to Windows without changing Mac storage.
#[cfg(all(target_os = "windows", feature = "desktop"))]
#[tauri::command]
pub async fn set_island_pref(name: String, value: String) -> Result<(), String> {
    if !island_pref_valid(&name, &value) {
        return Err(format!("not an island setting: {name} = {value}"));
    }
    crate::island_windows::set_pref(name, value).await
}

#[cfg(test)]
mod island_pref_tests {
    use super::island_pref_valid;

    #[cfg(target_os = "macos")]
    #[test]
    fn only_keeps_the_latest_instance_of_the_installed_bundle() {
        let installed = std::env::current_exe().unwrap().canonicalize().unwrap();
        let other_install = installed.parent().unwrap().to_owned();
        let gone = other_install.join(uuid::Uuid::new_v4().to_string());
        let stale = [(Some(gone), 4.0), (Some(other_install), 5.0), (None, 6.0)];
        assert_eq!(super::installed_island(&installed, stale.clone().into_iter()), None);
        let running = [(Some(installed.clone()), 2.0), (Some(installed.clone()), 1.0)];
        assert_eq!(super::installed_island(&installed, stale.into_iter().chain(running)), Some(3));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test(start_paused = true)]
    async fn a_slow_quit_can_finish_or_be_superseded() {
        use tokio::time::{Duration, Instant};

        let started = Instant::now();
        let still_running = || started.elapsed() < Duration::from_secs(10);
        assert!(super::wait_for_island_handoff(still_running, || false).await);

        let started = Instant::now();
        let switch_off = || started.elapsed() >= Duration::from_secs(1);
        assert!(!super::wait_for_island_handoff(|| true, switch_off).await);
    }

    #[test]
    fn takes_only_what_the_island_can_read() {
        assert!(island_pref_valid("island.notificationSound", "on"));
        assert!(island_pref_valid("island.notificationSound", "off"));
        assert!(!island_pref_valid("island.notificationSound", "false"));
        assert!(island_pref_valid("island.placement", "bottom"));
        assert!(island_pref_valid("island.captureKey", "19 768"));
        assert!(island_pref_valid("island.captureKey", "none"));
        assert!(!island_pref_valid("island.captureKey", "19"));
        assert!(!island_pref_valid("island.mode", "voice"));
        assert!(!island_pref_valid("island.tap", "triple"));
        assert!(!island_pref_valid("island.key", "control"));
    }
}

/// Terminal.app, and never the terminal the reader picked in the panel beside
/// this.
///
/// Measured, because `open` reports nothing either way: handed a `.command`
/// file, Terminal.app runs it, while Ghostty and Warp accept the open, exit 0
/// and run nothing at all. Ghostty wants `open -na <bundle> --args -e <cmd>`
/// and every other terminal its own argv, so honouring the pick means a second
/// table — and the [`KNOWN`] one above promises only `open -a <bundle> <dir>`,
/// which is a different shape from this. A button that silently does nothing
/// on two of the five terminals that table lists is worse than one that always
/// works, the same reading `pick_file_opener` takes with Finder.
///
/// Every mac has it, so there is no case where this resolves to nothing.
const TERMINAL: &str = "/System/Applications/Utilities/Terminal.app";

/// Opens a terminal at `cwd` running the harness's login command.
///
/// No shell string crosses the bridge: the caller names a [`Harness`] and the
/// command is composed here, from the resolved binary and
/// [`Harness::login_args`]. Same reading `permissions.rs` takes — the rule
/// never leaves Rust, so nothing the frontend holds can widen it.
///
/// The mechanism is a throwaway `.command` script rather than
/// `osascript -e 'tell application "Terminal" to do script …'`, which needs
/// macOS Automation permission: that prompts, can be denied, and a denial is
/// silent. A `.command` file needs no permission at all.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_login_terminal(harness: Harness, cwd: String) -> Result<(), String> {
    run_agent_in_terminal(harness, harness.login_args(), &cwd).await
}

/// Use the same executable as the session even when the terminal cannot find it.
pub(crate) async fn run_agent_in_terminal(
    harness: Harness,
    args: &[&str],
    cwd: &str,
) -> Result<(), String> {
    if !harness.names_a_cli() {
        return Err(format!("{} is unavailable on this platform.", harness.label()));
    }
    let binary = crate::binpath::agent_binary(harness).await;
    #[cfg(windows)]
    if !binary.is_absolute() {
        return Err(format!("Could not find {}. Check its installation.", harness.label()));
    }
    let line = terminal_line(&binary, args);
    run_in_terminal(&line, cwd).await
}

/// Give interactive commands the same executable and search path as background probes.
pub(crate) fn terminal_line(binary: &Path, args: &[&str]) -> String {
    let path = sh_quote(&crate::harness::agent_path(binary));
    let executable = sh_quote(&binary.to_string_lossy());
    #[cfg(windows)]
    let mut line = format!("$env:PATH = {path}; & {executable}");
    #[cfg(not(windows))]
    let mut line = format!("PATH={path} {executable}");
    for arg in args {
        line.push(' ');
        line.push_str(&sh_quote(arg));
    }
    line
}

#[cfg(windows)]
fn encoded_powershell(command: &str, cwd: &str) -> String {
    use base64::Engine;
    let enter = if cwd.is_empty() {
        String::new()
    } else {
        format!(
            "Set-Location -LiteralPath {} -ErrorAction Stop\n",
            sh_quote(cwd)
        )
    };
    let script = format!("{enter}{command}");
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Runs a trusted shell line in Terminal.app or Windows PowerShell at `cwd`.
///
/// **The caller owns what is in that line**, and every one of them composes it
/// from a closed set — this harness's [`Harness::login_args`], or an
/// [`crate::accounts::AuthOption`] whose command is a literal in that table,
/// or an agent's own updater from `agent_updates::update_args`.
/// Nothing a frontend typed may reach here: the string is written into a shell
/// script, so the safety is in where it came from and not in any escaping this
/// could do to it.
pub(crate) async fn run_in_terminal(command: &str, cwd: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let encoded = encoded_powershell(command, cwd);
        let shell = windows_apps::powershell();
        Command::new(shell)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NoExit",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(0x00000010) // CREATE_NEW_CONSOLE keeps the interactive login visible.
            .spawn()
            .map_err(|error| format!("could not open PowerShell: {error}"))?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    return linux_terminal(command, cwd).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    return Err("Opening a terminal is unsupported. Copy the command instead.".into());
    #[cfg(target_os = "macos")]
    {
        // Terminal runs a `.command` from the reader's home, not from the script's
        // own directory, so the `cd` is what puts the login in the session's tree.
        // Omitted where there is no directory to name — the Accounts tab is reached
        // with no session selected — since `cd ''` fails and would take the command
        // with it. Self-delete last: a reader who closes the window mid-login leaks
        // one file into a temp dir macOS reaps on its own.
        let enter = if cwd.is_empty() {
            String::new()
        } else {
            format!("cd {} || exit 1\n", sh_quote(cwd))
        };
        let script = format!("#!/bin/sh\n{enter}{command}\nrm -f -- \"$0\"\n");

        let path =
            std::env::temp_dir().join(format!("carbon-login-{}.command", uuid::Uuid::now_v7()));
        write_script(&path, &script)
            .map_err(|err| format!("could not write the login script: {err}"))?;

        let opened = open_in_app(TERMINAL.to_string(), path.to_string_lossy().into_owned(), None).await;
        if opened.is_err() {
            let _ = std::fs::remove_file(&path);
        }
        opened
    }
}

/// Writes the script at `0700` on the *create*, never by a `chmod` after.
///
/// Same reading the tracker key's own write records (`issues.rs`): `fs::write`
/// creates at the process umask, so any other order leaves a window where the
/// file is world-readable — and this one is also world-*executable*, which is a
/// file Terminal will run. `create_new` beside it because a leftover from a
/// crashed write could be somebody else's at whatever mode they chose. `0700`
/// is what makes it executable at all, which `.command` needs.
fn write_script(path: &Path, body: &str) -> std::io::Result<()> {
    use std::io::Write;

    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o700);

    options.open(path)?.write_all(body.as_bytes())
}

/// Quotes one literal for the platform's interactive shell.
///
/// The cwd is a real path from the index and can hold a space, a quote or a
/// dollar sign, and it is being written into a file that gets executed — so
/// single quotes, with the only character they cannot carry spliced in from
/// outside them.
pub(crate) fn sh_quote(word: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        powershell_quote(word)
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

/// PowerShell single quotes keep dollar signs and subexpressions literal.
#[cfg(any(target_os = "windows", test))]
fn powershell_quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', "''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The quoted word is written into a file that gets executed, so a cwd
    /// holding a quote must stay one argument rather than becoming a command.
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn sh_quote_contains_a_quote() {
        assert_eq!(sh_quote("/tmp/plain"), "'/tmp/plain'");
        assert_eq!(sh_quote("/tmp/my project"), "'/tmp/my project'");
        assert_eq!(sh_quote("/tmp/$HOME"), "'/tmp/$HOME'");
        assert_eq!(sh_quote("/tmp/it's"), r"'/tmp/it'\''s'");
        assert_eq!(
            sh_quote("/tmp/a'; rm -rf /; echo '"),
            r"'/tmp/a'\''; rm -rf /; echo '\'''"
        );
    }

    #[test]
    fn powershell_paths_stay_literal() {
        assert_eq!(powershell_quote(r"C:\Users\O'Brien\$project"), r"'C:\Users\O''Brien\$project'");
        assert_eq!(powershell_quote("'; $(throw 'bad'); '"), "'''; $(throw ''bad''); '''");
    }

    #[cfg(windows)]
    #[test]
    fn powershell_runs_the_selected_login_outside_path() {
        let dir = std::env::temp_dir().join(format!("O'Brien $agent {}", uuid::Uuid::now_v7()));
        std::fs::create_dir(&dir).unwrap();
        let binary = dir.join("claude.cmd");
        std::fs::write(&binary, "@echo off\r\ncarbon-test-helper.cmd %*\r\n").unwrap();
        std::fs::write(dir.join("carbon-test-helper.cmd"), "@echo %*\r\n").unwrap();
        let command = crate::accounts::login_command(Harness::ClaudeCode, None, "console").unwrap();
        let args = command.split_ascii_whitespace().skip(1).collect::<Vec<_>>();
        let encoded = encoded_powershell(&terminal_line(&binary, &args), "");
        let output = Command::new(windows_apps::powershell())
            .args(["-NoProfile", "-EncodedCommand", &encoded])
            .output()
            .unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "auth login --console");
    }

    /// The table is matched on exact file names, so an extension-less entry is
    /// one that can never be found and nothing else would say so.
    #[test]
    fn every_known_bundle_names_an_app() {
        for known in KNOWN {
            assert!(
                known.bundle.ends_with(".app"),
                "{} is not a bundle name",
                known.bundle
            );
            assert!(!known.name.is_empty());
        }
    }

    /// Two entries resolving to one bundle would draw the same app twice.
    #[test]
    fn known_bundles_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for known in KNOWN {
            assert!(seen.insert(known.bundle), "{} listed twice", known.bundle);
        }
    }

    fn bundle(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    /// One scan over a directory of fake bundles pins the three things worth
    /// pinning: the match is exact (`Cloudflare WARP.app` is not `Warp.app`,
    /// and a substring match would list it as a terminal that ignores the
    /// directory it is handed), the order is the table's, and Finder comes
    /// last. Icons are not read, so nothing spawns.
    #[test]
    fn resolves_in_table_order_with_finder_last() {
        let tmp = std::env::temp_dir().join(format!("carbon-apps-{}", uuid::Uuid::now_v7()));
        let apps_dir = bundle(&tmp, "Applications");
        // Deliberately created in the order that would be wrong if read_dir
        // order leaked through.
        bundle(&apps_dir, "Ghostty.app");
        bundle(&apps_dir, "Cloudflare WARP.app");
        bundle(&apps_dir, "Cursor.app");
        bundle(&apps_dir, "Not An App");
        let finder = bundle(&tmp, "Finder.app");

        let found = resolve(&installed(&[apps_dir]), &finder);
        let names: Vec<&str> = found.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["Cursor", "Ghostty", "Finder"]);
        assert_eq!(found[2].kind, ExternalAppKind::Files);

        std::fs::remove_dir_all(&tmp).unwrap();
    }

    /// A bundle present in two searched directories resolves to the first —
    /// the machine-wide install over the user's own copy, matching Launch
    /// Services. A `HashMap` insert in the other order would silently flip it.
    #[test]
    fn first_directory_wins() {
        let tmp = std::env::temp_dir().join(format!("carbon-apps-{}", uuid::Uuid::now_v7()));
        let system = bundle(&tmp, "Applications");
        let user = bundle(&tmp, "home/Applications");
        let expected = bundle(&system, "Zed.app");
        bundle(&user, "Zed.app");

        let found = installed(&[system, user]);
        assert_eq!(found["Zed.app"], expected);

        std::fs::remove_dir_all(&tmp).unwrap();
    }

    /// What this machine actually resolves, printed rather than asserted:
    /// which apps are installed is a fact about the machine, so there is no
    /// count to pin. Kept because detection failing silently — an empty menu —
    /// is the one failure here that looks exactly like "nothing is installed".
    ///
    /// `cargo test -p carbon --lib apps -- --ignored --nocapture`
    #[test]
    #[ignore = "reports what is installed; asserts nothing"]
    fn report_detected_apps() {
        for app in detect() {
            println!(
                "{:?}\t{}\t{}\ticon={}",
                app.kind,
                app.name,
                app.path,
                app.icon
                    .map_or("none".into(), |icon| format!("{}b", icon.len()))
            );
        }
    }
}

#[cfg(target_os = "windows")]
fn detect() -> Vec<ExternalApp> {
    windows_apps::detect()
}

#[cfg(target_os = "windows")]
mod windows_apps {
    use super::*;
    use windows_sys::Win32::System::Registry::*;

    fn system_path(relative: &str) -> PathBuf {
        std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join(relative)
    }

    pub(super) fn powershell() -> PathBuf {
        system_path(r"System32\WindowsPowerShell\v1.0\powershell.exe")
    }

    fn app_path(name: &str) -> Option<PathBuf> {
        let key: Vec<u16> = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{name}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for view in [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY] {
                let mut data = vec![0u16; 32768];
                let mut size = (data.len() * 2) as u32;
                let status = unsafe {
                    RegGetValueW(
                        hive,
                        key.as_ptr(),
                        std::ptr::null(),
                        RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | view,
                        std::ptr::null_mut(),
                        data.as_mut_ptr().cast(),
                        &mut size,
                    )
                };
                if status == 0 {
                    let len = data.iter().position(|c| *c == 0).unwrap_or(data.len());
                    let path =
                        PathBuf::from(String::from_utf16_lossy(&data[..len]).trim_matches('"'));
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
        }
        None
    }

    /// Only list executables whose directory-opening arguments are known.
    pub(super) fn detect() -> Vec<ExternalApp> {
        let mut dirs = Vec::new();
        for variable in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(root) = std::env::var_os(variable).map(PathBuf::from) {
                dirs.push(root.clone());
                for sub in [
                    "Microsoft VS Code",
                    "Microsoft VS Code Insiders",
                    "Cursor",
                    "Windsurf",
                    "Zed",
                    "Sublime Text",
                    "Notepad++",
                    "WezTerm",
                    "Alacritty",
                    "Warp",
                    "Git/bin",
                    "Programs/Microsoft VS Code",
                    "Programs/Microsoft VS Code Insiders",
                    "Programs/cursor",
                    "Programs/Windsurf",
                    "Programs/Zed",
                    "Microsoft/WindowsApps",
                ] {
                    dirs.push(root.join(sub));
                }
                for sub in ["JetBrains", "Programs", "JetBrains/Toolbox/apps"] {
                    if let Ok(entries) = std::fs::read_dir(root.join(sub)) {
                        for entry in entries.flatten().filter(|entry| entry.path().is_dir()) {
                            dirs.push(entry.path());
                            dirs.push(entry.path().join("bin"));
                        }
                    }
                }
            }
        }
        dirs.push(system_path("System32"));
        dirs.push(powershell().parent().unwrap().to_path_buf());
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        let known = [
            ("Code.exe", "VS Code", ExternalAppKind::Editor),
            (
                "Code - Insiders.exe",
                "VS Code Insiders",
                ExternalAppKind::Editor,
            ),
            ("Cursor.exe", "Cursor", ExternalAppKind::Editor),
            ("Windsurf.exe", "Windsurf", ExternalAppKind::Editor),
            ("zed.exe", "Zed", ExternalAppKind::Editor),
            ("sublime_text.exe", "Sublime Text", ExternalAppKind::Editor),
            ("notepad++.exe", "Notepad++", ExternalAppKind::Editor),
            ("idea64.exe", "IntelliJ IDEA", ExternalAppKind::Editor),
            ("webstorm64.exe", "WebStorm", ExternalAppKind::Editor),
            ("pycharm64.exe", "PyCharm", ExternalAppKind::Editor),
            ("goland64.exe", "GoLand", ExternalAppKind::Editor),
            ("rustrover64.exe", "RustRover", ExternalAppKind::Editor),
            ("clion64.exe", "CLion", ExternalAppKind::Editor),
            ("phpstorm64.exe", "PhpStorm", ExternalAppKind::Editor),
            ("rider64.exe", "Rider", ExternalAppKind::Editor),
            ("studio64.exe", "Android Studio", ExternalAppKind::Editor),
            ("wt.exe", "Windows Terminal", ExternalAppKind::Terminal),
            ("wezterm-gui.exe", "WezTerm", ExternalAppKind::Terminal),
            ("alacritty.exe", "Alacritty", ExternalAppKind::Terminal),
            ("warp.exe", "Warp", ExternalAppKind::Terminal),
            ("pwsh.exe", "PowerShell", ExternalAppKind::Terminal),
            (
                "powershell.exe",
                "Windows PowerShell",
                ExternalAppKind::Terminal,
            ),
            ("cmd.exe", "Command Prompt", ExternalAppKind::Terminal),
        ];
        let mut apps = Vec::new();
        for (exe, name, kind) in known {
            if let Some(path) = app_path(exe).or_else(|| {
                dirs.iter()
                    .map(|dir| dir.join(exe))
                    .find(|path| path.is_file())
            }) {
                apps.push(ExternalApp {
                    icon: icon(&path),
                    path: path.to_string_lossy().into_owned(),
                    name: name.into(),
                    kind,
                });
            }
        }
        let explorer = system_path("explorer.exe");
        if explorer.is_file() {
            apps.push(ExternalApp {
                icon: icon(&explorer),
                path: explorer.to_string_lossy().into_owned(),
                name: "File Explorer".into(),
                kind: ExternalAppKind::Files,
            });
        }
        apps
    }

    /// Recheck the menu entry before allowing it to launch a process.
    pub(super) fn open(app: &str, path: &str, line: Option<u32>) -> Result<(), String> {
        let destination = Path::new(path)
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let found = detect()
            .into_iter()
            .find(|candidate| candidate.path.eq_ignore_ascii_case(app))
            .ok_or("Choose an installed app from the menu")?;
        let mut command = Command::new(&found.path);
        let exe = Path::new(&found.path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let dir = if destination.is_dir() {
            &destination
        } else {
            destination.parent().ok_or("No parent directory")?
        };
        // Win32 tools do not all accept the extended-length path prefix Rust's canonicalize adds.
        let path = destination.display().to_string();
        let path = path
            .strip_prefix(r"\\?\UNC\")
            .map(|rest| format!(r"\\{rest}"))
            .unwrap_or_else(|| path.strip_prefix(r"\\?\").unwrap_or(&path).to_string());
        match (found.kind, exe.as_str()) {
            (ExternalAppKind::Editor, "code.exe" | "code - insiders.exe" | "cursor.exe" | "windsurf.exe" | "zed.exe") => {
                if let Some(line) = line.filter(|&n| n > 0 && destination.is_file()) {
                    if exe != "zed.exe" {
                        command.arg("--goto");
                    }
                    command.arg(format!("{path}:{line}"));
                } else {
                    command.arg(&path);
                }
            }
            (ExternalAppKind::Files, _) if destination.is_file() => {
                command.arg(format!("/select,{path}"));
            }
            (ExternalAppKind::Terminal, "wt.exe") => {
                command.args(["-d", &path]);
            }
            (ExternalAppKind::Terminal, "wezterm-gui.exe") => {
                command.args(["start", "--cwd", &path]);
            }
            (ExternalAppKind::Terminal, "alacritty.exe") => {
                command.args(["--working-directory", &path]);
            }
            (ExternalAppKind::Terminal, "warp.exe") => {
                command.arg(&path);
            }
            (ExternalAppKind::Terminal, "powershell.exe" | "pwsh.exe") => {
                command.args([
                    "-NoExit",
                    "-Command",
                    &format!("Set-Location -LiteralPath {}", sh_quote(&path)),
                ]);
            }
            (ExternalAppKind::Terminal, "cmd.exe") => {
                command.current_dir(dir);
            }
            _ => {
                command.arg(&path);
            }
        }
        use std::os::windows::process::CommandExt;
        if found.kind == ExternalAppKind::Terminal {
            command.creation_flags(0x00000010);
        }
        command
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("could not open {}: {error}", found.name))
    }

    fn icon(path: &Path) -> Option<String> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::{
            Graphics::Gdi::*,
            UI::{Shell::*, WindowsAndMessaging::*},
        };
        if let Ok(cache) = ICONS.lock() {
            if let Some(hit) = cache.get(path) {
                return hit.clone();
            }
        }
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let icon = unsafe {
            let mut info = SHFILEINFOW::default();
            if SHGetFileInfoW(
                wide.as_ptr(),
                0,
                &mut info,
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            ) == 0
            {
                return None;
            }
            let dc = CreateCompatibleDC(std::ptr::null_mut());
            let mut bitmap_info = BITMAPINFO::default();
            bitmap_info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: 32,
                biHeight: -32,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(
                dc,
                &bitmap_info,
                DIB_RGB_COLORS,
                &mut bits,
                std::ptr::null_mut(),
                0,
            );
            let result = if !dc.is_null() && !bitmap.is_null() && !bits.is_null() {
                let previous = SelectObject(dc, bitmap);
                std::ptr::write_bytes(bits, 0, 32 * 32 * 4);
                let drawn = DrawIconEx(
                    dc,
                    0,
                    0,
                    info.hIcon,
                    32,
                    32,
                    0,
                    std::ptr::null_mut(),
                    DI_NORMAL,
                ) != 0;
                GdiFlush();
                let mut pixels =
                    std::slice::from_raw_parts(bits.cast::<u8>(), 32 * 32 * 4).to_vec();
                SelectObject(dc, previous);
                if drawn {
                    for pixel in pixels.chunks_exact_mut(4) {
                        pixel.swap(0, 2);
                        let alpha = u32::from(pixel[3]);
                        if alpha > 0 && alpha < 255 {
                            for channel in &mut pixel[..3] {
                                *channel = (u32::from(*channel) * 255 / alpha).min(255) as u8;
                            }
                        }
                    }
                    use image::ImageEncoder;
                    let mut png = Vec::new();
                    image::codecs::png::PngEncoder::new(&mut png)
                        .write_image(&pixels, 32, 32, image::ExtendedColorType::Rgba8)
                        .ok()
                        .map(|_| {
                            use base64::Engine;
                            format!(
                                "data:image/png;base64,{}",
                                base64::engine::general_purpose::STANDARD.encode(png)
                            )
                        })
                } else {
                    None
                }
            } else {
                None
            };
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            if !dc.is_null() {
                DeleteDC(dc);
            }
            DestroyIcon(info.hIcon);
            result
        };
        if let Ok(mut cache) = ICONS.lock() {
            cache.insert(path.to_owned(), icon.clone());
        }
        icon
    }
}

#[cfg(target_os = "linux")]
const LINUX_APPS: &[(&str, &str, ExternalAppKind)] = &[
    ("code", "VS Code", ExternalAppKind::Editor),
    ("code-insiders", "VS Code Insiders", ExternalAppKind::Editor),
    ("cursor", "Cursor", ExternalAppKind::Editor),
    ("windsurf", "Windsurf", ExternalAppKind::Editor),
    ("zed", "Zed", ExternalAppKind::Editor),
    ("subl", "Sublime Text", ExternalAppKind::Editor),
    ("ghostty", "Ghostty", ExternalAppKind::Terminal),
    ("wezterm", "WezTerm", ExternalAppKind::Terminal),
    ("kitty", "Kitty", ExternalAppKind::Terminal),
    ("alacritty", "Alacritty", ExternalAppKind::Terminal),
    (
        "gnome-terminal",
        "GNOME Terminal",
        ExternalAppKind::Terminal,
    ),
    ("konsole", "Konsole", ExternalAppKind::Terminal),
    ("xfce4-terminal", "Xfce Terminal", ExternalAppKind::Terminal),
    ("xterm", "XTerm", ExternalAppKind::Terminal),
    ("xdg-open", "Files", ExternalAppKind::Files),
];

#[cfg(target_os = "linux")]
fn linux_apps() -> Vec<ExternalApp> {
    use std::os::unix::fs::PermissionsExt;
    let paths = std::env::var_os("PATH").unwrap_or_default();
    LINUX_APPS
        .iter()
        .filter_map(|(binary, name, kind)| {
            let path = std::env::split_paths(&paths)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(binary))
                .find(|path| {
                    path.metadata()
                        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                })?;
            Some(ExternalApp {
                path: path.to_string_lossy().into_owned(),
                name: (*name).into(),
                kind: *kind,
                icon: None,
            })
        })
        .collect()
}

/// Each terminal has its own directory flag; none takes a directory as a document.
#[cfg(target_os = "linux")]
fn linux_terminal_args(binary: &str, cwd: &str) -> Vec<String> {
    match binary {
        "ghostty" => vec![format!("--working-directory={cwd}")],
        "wezterm" => vec!["start".into(), "--cwd".into(), cwd.into()],
        "kitty" => vec!["--directory".into(), cwd.into()],
        "alacritty" => vec!["--working-directory".into(), cwd.into()],
        "konsole" => vec!["--workdir".into(), cwd.into()],
        "xterm" => vec![],
        _ => vec![format!("--working-directory={cwd}")],
    }
}

#[cfg(target_os = "linux")]
async fn linux_open(app_path: &str, path: &str) -> Result<(), String> {
    let app = linux_apps()
        .into_iter()
        .find(|app| app.path == app_path)
        .ok_or("The selected app is no longer installed")?;
    let path = std::fs::canonicalize(path).map_err(|e| format!("could not locate path: {e}"))?;
    let mut command = tokio::process::Command::new(&app.path);
    if app.kind == ExternalAppKind::Terminal {
        if !path.is_dir() {
            return Err("A terminal needs a directory".into());
        }
        command.args(linux_terminal_args(
            Path::new(&app.path)
                .file_name()
                .unwrap()
                .to_str()
                .unwrap_or(""),
            &path.to_string_lossy(),
        ));
        command.current_dir(&path);
    } else {
        command.arg(&path);
    }
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|e| format!("could not launch {}: {e}", app.name))?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(target_os = "linux")]
async fn linux_terminal(command: &str, cwd: &str) -> Result<(), String> {
    let app = linux_apps()
        .into_iter()
        .find(|app| app.kind == ExternalAppKind::Terminal)
        .ok_or("Install a supported terminal to run this command")?;
    let cwd = if cwd.is_empty() {
        std::env::home_dir().unwrap_or_else(|| PathBuf::from("/"))
    } else {
        PathBuf::from(cwd)
    };
    let binary = Path::new(&app.path)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap_or("");
    let mut launch = tokio::process::Command::new(&app.path);
    launch
        .args(linux_terminal_args(binary, &cwd.to_string_lossy()))
        .current_dir(&cwd);
    launch.arg(match binary {
        "gnome-terminal" | "wezterm" => "--",
        "xfce4-terminal" => "--execute",
        _ => "-e",
    });
    launch.args([
        "sh",
        "-c",
        &format!("{command}; printf '\nPress Enter to close'; read answer"),
    ]);
    let mut child = launch
        .spawn()
        .map_err(|e| format!("could not open terminal: {e}"))?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::*;

    #[test]
    fn terminal_directory_arguments_keep_paths_as_one_argument() {
        let cwd = "/tmp/a b;$(no)";
        assert_eq!(linux_terminal_args("wezterm", cwd), vec!["start", "--cwd", cwd]);
        assert_eq!(linux_terminal_args("kitty", cwd), vec!["--directory", cwd]);
        assert_eq!(linux_terminal_args("ghostty", cwd), vec![format!("--working-directory={cwd}")]);
        assert!(linux_terminal_args("xterm", cwd).is_empty());
    }
}
