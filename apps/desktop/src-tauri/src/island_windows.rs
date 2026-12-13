//! Windows Island lives in a separate WebView2 window and shares Carbon's authenticated server connections.

mod native;
mod shortcut;

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
};

use base64::Engine;
use image::ImageEncoder;
use serde::Serialize;
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static HOTKEYS: OnceLock<Result<native::Hotkeys, String>> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
static CAPTURE_BUSY: AtomicBool = AtomicBool::new(false);
static CAPTURE_TAKEN: AtomicBool = AtomicBool::new(false);
static CAPTURE_READY: AtomicBool = AtomicBool::new(false);
static INK_ACTIVE: AtomicBool = AtomicBool::new(false);
static INK_ARMED: AtomicBool = AtomicBool::new(false);
static INK_DRAWING: AtomicBool = AtomicBool::new(false);
static INK_READY: AtomicBool = AtomicBool::new(false);
static INK_SNAPSHOT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CONFIGURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static PREFS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
static PREF_WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static IMAGE: Mutex<Option<CaptureImage>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureImage {
    data: String,
    width: u32,
    height: u32,
}

/// Called during setup, before Settings can launch the companion.
pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

fn app() -> Result<&'static tauri::AppHandle, String> {
    APP.get()
        .ok_or_else(|| "Carbon Island is not ready yet".into())
}

fn preference(name: &str, fallback: &str) -> String {
    PREFS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|p| p.get(name))
        .map_or_else(|| fallback.into(), Clone::clone)
}

/// Keep preferences in the shared configuration home, without invoking Mac's defaults utility.
pub async fn prefs() -> HashMap<String, String> {
    let _guard = PREF_WRITE.lock().await;
    let path = crate::store::config_dir()
        .await
        .ok()
        .map(|dir| dir.join("island-windows.json"));
    let mut prefs: HashMap<String, String> = match path {
        Some(path) => crate::store::read_json(&path).await.unwrap_or_default(),
        None => HashMap::new(),
    };
    *PREFS.lock().unwrap_or_else(|e| e.into_inner()) = Some(prefs.clone());
    if CAPTURE_TAKEN.load(Ordering::Relaxed) {
        prefs.insert(
            "island.captureTaken".into(),
            "1".into(),
        );
    }
    prefs
}

async fn save_pref(name: &str, value: &str) -> Result<(), String> {
    let _guard = PREF_WRITE.lock().await;
    let _across = crate::store::lock_across_processes("island-windows.json").await;
    let path = crate::store::config_dir()
        .await
        .map_err(|e| e.to_string())?
        .join("island-windows.json");
    let mut prefs: HashMap<String, String> = match tokio::fs::read(&path).await {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("could not read Island settings: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
        Err(e) => return Err(format!("could not read Island settings: {e}")),
    };
    prefs.insert(name.into(), value.into());
    let bytes = serde_json::to_vec_pretty(&prefs).map_err(|e| e.to_string())?;
    crate::store::write_atomic(&path, bytes)
        .await
        .map_err(|e| format!("could not save Island settings: {e}"))?;
    *PREFS.lock().unwrap_or_else(|e| e.into_inner()) = Some(prefs);
    Ok(())
}

fn configure_hotkeys() -> Result<(), String> {
    let modifier = if ENABLED.load(Ordering::Acquire) {
        match preference("island.key", "control").as_str() {
            "option" => Some(shortcut::Modifier::Alt),
            "command" => Some(shortcut::Modifier::Windows),
            "off" => None,
            _ => Some(shortcut::Modifier::Control),
        }
    } else {
        None
    };
    HOTKEYS
        .get_or_init(|| native::Hotkeys::start(hotkey))
        .as_ref()
        .map_err(Clone::clone)?
        .configure(native::Config {
            modifier,
            double: preference("island.tap", "single") == "double",
            capture: preference("island.captureKey", "19 4608"),
        })
}

/// Windows keeps a native companion window alive when Carbon's main window is closed.
pub async fn configure(key: String) -> Result<(), String> {
    let _guard = CONFIGURE.lock().await;
    save_pref("island.key", &key).await?;
    ENABLED.store(key != "off", Ordering::Release);
    if key == "off" {
        park_ink()?;
        configure_hotkeys()?;
        if let Some(window) = app()?.get_webview_window("island") {
            let _ = window.emit("island-disabled", ());
            window.hide().map_err(|e| e.to_string())?;
        }
        cancel_capture()?;
        return Ok(());
    }
    if let Err(e) = ensure_windows().and_then(|_| configure_hotkeys()) {
        ENABLED.store(false, Ordering::Release);
        return Err(e);
    }
    Ok(())
}

/// Apply picks to the existing window and its global shortcut without respawning an agent.
pub async fn set_pref(name: String, value: String) -> Result<(), String> {
    if name == "island.captureKey" && value != "none" && shortcut::capture_chord(&value).is_none() {
        return Err(
            "Choose a capture shortcut with Ctrl, Alt or Windows and a supported key".into(),
        );
    }
    save_pref(&name, &value).await?;
    configure_hotkeys()?;
    if let Some(window) = app()?.get_webview_window("island") {
        let _ = window.emit("island-prefs", ());
        if matches!(
            name.as_str(),
            "island.placement" | "island.mode" | "island.transcript"
        ) && running()
        {
            show(true)?;
        }
    }
    Ok(())
}

pub fn running() -> bool {
    ENABLED.load(Ordering::Acquire) && READY.load(Ordering::Acquire)
}

/// Completion is a visual alert even when the shared Sounds preference is off.
pub fn done(session_id: String) -> Result<(), String> {
    if running() {
        app()?
            .emit_to("island", "island-done", session_id)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_windows() -> Result<(), String> {
    let app = app()?;
    if app.get_webview_window("island").is_none() {
        let window =
            WebviewWindowBuilder::new(app, "island", WebviewUrl::App("island-windows.html".into()))
                .title("Carbon Island")
                .inner_size(460.0, 620.0)
                .min_inner_size(340.0, 280.0)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .focused(false)
                .resizable(true)
                .shadow(true)
                .build()
                .map_err(|e| e.to_string())?;
        crate::windows_window::hide_menu_bar(&window);
        let hidden = window.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = hidden.emit("island-hide-request", ());
            }
        });
    }
    if app.get_webview_window("island-capture").is_none() {
        let window = WebviewWindowBuilder::new(
            app,
            "island-capture",
            WebviewUrl::App("island-windows.html?capture".into()),
        )
        .title("Carbon capture")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .resizable(false)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;
        crate::windows_window::hide_menu_bar(&window);
        window.on_window_event(|event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = cancel_capture();
            }
        });
    }
    if app.get_webview_window("island-ink").is_none() {
        let window = WebviewWindowBuilder::new(
            app,
            "island-ink",
            WebviewUrl::App("island-windows.html?ink".into()),
        )
        .title("Carbon live annotation")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .transparent(true)
        .resizable(false)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;
        crate::windows_window::hide_menu_bar(&window);
        window
            .set_ignore_cursor_events(true)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn show(focus: bool) -> Result<(), String> {
    if !ENABLED.load(Ordering::Acquire) {
        return Ok(());
    }
    let window = app()?
        .get_webview_window("island")
        .ok_or("Carbon Island is not loaded")?;
    let compact = preference("island.mode", "expanded") == "compact";
    let area = native::work_area()?;
    let scale = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            area.x >= position.x
                && area.x < position.x + size.width as i32
                && area.y >= position.y
                && area.y < position.y + size.height as i32
        })
        .map_or_else(
            || window.scale_factor().unwrap_or(1.0),
            |monitor| monitor.scale_factor(),
        );
    let margin = (16.0 * scale) as i32;
    let size = PhysicalSize::new(
        (460.0 * scale) as u32,
        (((if compact { 440.0 } else { 680.0 }) * scale) as u32)
            .min(area.height.saturating_sub((margin * 2) as u32)),
    );
    let x = area.x + (area.width as i32 - size.width as i32).max(0) / 2;
    let y = if preference("island.placement", "bottom") == "notch" {
        area.y + margin
    } else {
        area.y + (area.height as i32 - size.height as i32 - margin).max(0)
    };
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    window.set_size(size).map_err(|e| e.to_string())?;
    if focus {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    } else {
        native::show_without_activation(window.hwnd().map_err(|e| e.to_string())?.0 as usize);
    }
    let _ = window.emit("island-opened", focus);
    Ok(())
}

fn hotkey(action: native::Action) {
    if let native::Action::Shift(armed) = action {
        INK_ARMED.store(armed, Ordering::Release);
        if INK_ACTIVE.load(Ordering::Acquire) {
            if let Some(window) = APP
                .get()
                .and_then(|app| app.get_webview_window("island-ink"))
            {
                let _ =
                    window.set_ignore_cursor_events(!armed && !INK_DRAWING.load(Ordering::Acquire));
            }
        }
        return;
    }
    if let native::Action::CaptureUnavailable(taken) = action {
        CAPTURE_TAKEN.store(taken, Ordering::Relaxed);
        if let Some(app) = APP.get() {
            let _ = app.emit("island-prefs", ());
        }
        return;
    }
    if !running() || CAPTURE_BUSY.load(Ordering::Acquire) {
        return;
    }
    let Some(app) = APP.get() else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = match action {
            native::Action::Tap => {
                let visible = app
                    .get_webview_window("island")
                    .is_some_and(|w| w.is_visible().unwrap_or(false));
                if visible {
                    app.emit_to("island", "island-dictate", ())
                        .map_err(|e| e.to_string())
                } else {
                    let over_carbon = app
                        .get_webview_window("main")
                        .and_then(|window| window.hwnd().ok())
                        .is_some_and(|window| window.0 as usize == native::foreground_window());
                    let selection = over_carbon.then(crate::apps::app_selection).flatten();
                    native::remember_foreground();
                    let result = show(true);
                    if let Some(selection) = selection {
                        let _ = app.emit_to("island", "island-adopt", selection);
                    }
                    result
                }
            }
            native::Action::Capture => app
                .emit_to("island", "island-capture-request", ())
                .map_err(|e| e.to_string()),
            _ => Ok(()),
        };
        if let Err(error) = result {
            let _ = app.emit_to("island", "island-error", error);
        }
    });
}

/// The panel keeps dictation cancellation in the renderer before hiding or disabling itself.
#[tauri::command]
pub async fn island_panel(action: String) -> Result<(), String> {
    match action.as_str() {
        "ready" => {
            READY.store(true, Ordering::Release);
            Ok(())
        }
        "capture_ready" => {
            CAPTURE_READY.store(true, Ordering::Release);
            Ok(())
        }
        "ink_drawing" => {
            INK_DRAWING.store(true, Ordering::Release);
            Ok(())
        }
        "ink_idle" => {
            INK_DRAWING.store(false, Ordering::Release);
            if let Some(window) = app()?.get_webview_window("island-ink") {
                let _ = window.set_ignore_cursor_events(!INK_ARMED.load(Ordering::Acquire));
            }
            Ok(())
        }
        "ink_ready" => {
            INK_READY.store(true, Ordering::Release);
            Ok(())
        }
        "show" => {
            native::remember_foreground();
            show(true)
        }
        "notify" => {
            if preference("island.notificationSound", "on") != "off" {
                native::chime();
            }
            show(false)
        }
        "hide" => {
            if let Some(window) = app()?.get_webview_window("island") {
                window.hide().map_err(|e| e.to_string())?;
            }
            native::restore_foreground();
            Ok(())
        }
        _ => Err("unknown Island action".into()),
    }
}

/// A late reply from an old recording must never complete the next one.
async fn flush_ink() -> Result<(), String> {
    use tauri::Listener;
    let app = app()?;
    let reply = format!("island-ink-reply-{}", uuid::Uuid::new_v4());
    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(serde_json::from_str::<serde_json::Value>(event.payload()));
    });
    let result = async {
        app.emit_to(
            "island-ink",
            "island-ink-flush",
            serde_json::json!({ "reply": reply, "request": null }),
        )
        .map_err(|e| e.to_string())?;
        let answer = tokio::time::timeout(std::time::Duration::from_secs(30), rx)
            .await
            .map_err(|_| "The annotation window did not respond.")?
            .map_err(|_| "The annotation window closed.")?
            .map_err(|e| e.to_string())?;
        match answer["error"].as_str() {
            Some(error) => Err(error.to_owned()),
            None => Ok(()),
        }
    }
    .await;
    app.unlisten(listener);
    result
}

/// Island owns its recording separately, so a press cannot stop dictation in Carbon's main window.
#[tauri::command]
pub async fn island_dictation(
    cmd: String,
    path: Option<String>,
) -> Result<serde_json::Value, String> {
    if !matches!(
        cmd.as_str(),
        "start_transcription"
            | "stop_transcription"
            | "cancel_transcription"
            | "retry_transcription"
            | "cut_transcription"
            | "transcription_level"
    ) {
        return Err("unknown Island dictation command".into());
    }
    let args = serde_json::json!({ "via": "island", "path": path });
    let recording = crate::transcription::answer_host(&cmd, &args);
    let result = if cmd == "stop_transcription" && INK_ACTIVE.load(Ordering::Acquire) {
        // Close the microphone even if the overlay is blocked or cannot save.
        let (outcome, saved) = tokio::join!(recording, async {
            let saved = flush_ink().await;
            let _ = park_ink();
            saved
        });
        if let Err(error) = saved {
            let _ = app()?.emit_to(
                "island",
                "island-error",
                format!("Could not attach the annotation. {error}"),
            );
        }
        outcome
    } else {
        recording.await
    }
    .ok_or("dictation is unavailable")?;
    if cmd == "start_transcription" && matches!(&result, Ok(value) if value.is_null()) {
        if let Err(error) = show_ink() {
            let _ =
                crate::transcription::answer_host("cancel_transcription", &serde_json::json!({}))
                    .await;
            return Err(error);
        }
    }
    if cmd == "cut_transcription" {
        match &result {
            Ok(value) => {
                let _ = app()?.emit_to("island", "island-dictation-text", value);
            }
            Err(error) => {
                let _ = app()?.emit_to("island", "island-error", error);
            }
        }
    }
    if cmd == "cancel_transcription" && result.is_ok() {
        park_ink()?;
    }
    result
}

fn show_ink() -> Result<(), String> {
    if !INK_READY.load(Ordering::Acquire) {
        return Err(
            "The annotation window is still loading. Try dictation again in a moment.".into(),
        );
    }
    let window = app()?
        .get_webview_window("island-ink")
        .ok_or("live annotation is not loaded")?;
    let bounds = native::desktop_bounds();
    window
        .set_position(PhysicalPosition::new(bounds.x, bounds.y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(PhysicalSize::new(bounds.width, bounds.height))
        .map_err(|e| e.to_string())?;
    window
        .emit(
            "island-ink-start",
            serde_json::json!({ "width": bounds.width, "height": bounds.height }),
        )
        .map_err(|e| e.to_string())?;
    window
        .set_ignore_cursor_events(!INK_ARMED.load(Ordering::Acquire))
        .map_err(|e| e.to_string())?;
    INK_ACTIVE.store(true, Ordering::Release);
    native::show_without_activation(window.hwnd().map_err(|e| e.to_string())?.0 as usize);
    Ok(())
}

fn park_ink() -> Result<(), String> {
    INK_ACTIVE.store(false, Ordering::Release);
    INK_DRAWING.store(false, Ordering::Release);
    if let Some(window) = app()?.get_webview_window("island-ink") {
        let _ = window.set_ignore_cursor_events(true);
        let _ = window.hide();
        let _ = window.emit("island-ink-clear", ());
    }
    Ok(())
}

/// Leave the transparent pen out of the screenshot, then restore it without stealing keyboard focus.
#[tauri::command]
pub async fn island_ink_snapshot() -> Result<CaptureImage, String> {
    let _guard = INK_SNAPSHOT.lock().await;
    if !INK_ACTIVE.load(Ordering::Acquire) {
        return Err("Live annotation is not open".into());
    }
    let window = app()?
        .get_webview_window("island-ink")
        .ok_or("live annotation is not loaded")?;
    let panel = app()?.get_webview_window("island");
    let panel_visible = panel
        .as_ref()
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    if panel_visible {
        if let Some(window) = &panel {
            let _ = window.hide();
        }
    }
    window.hide().map_err(|e| e.to_string())?;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let result = tokio::task::spawn_blocking(capture_image)
        .await
        .map_err(|e| e.to_string())?;
    if INK_ACTIVE.load(Ordering::Acquire) {
        native::show_without_activation(window.hwnd().map_err(|e| e.to_string())?.0 as usize);
    }
    if panel_visible {
        if let Some(window) = &panel {
            native::show_without_activation(window.hwnd().map_err(|e| e.to_string())?.0 as usize);
        }
    }
    result.map(|(_, image)| image)
}

/// A live annotation uses the normal attachment inbox while dictation keeps recording.
#[tauri::command]
pub async fn island_ink_save(png: String) -> Result<String, String> {
    save_png(png, "island-ink-attachment").await
}

fn capture_image() -> Result<(native::Bounds, CaptureImage), String> {
    let capture = native::capture()?;
    let mut png = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(
            &capture.rgba,
            capture.bounds.width,
            capture.bounds.height,
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| e.to_string())?;
    Ok((
        capture.bounds,
        CaptureImage {
            data: base64::engine::general_purpose::STANDARD.encode(png),
            width: capture.bounds.width,
            height: capture.bounds.height,
        },
    ))
}

/// Hide Carbon's companion before capturing, then cover the virtual desktop with a native selection window.
#[tauri::command]
pub async fn island_capture_start() -> Result<(), String> {
    if !running() {
        return Err("Turn on Carbon Island first".into());
    }
    if CAPTURE_BUSY.swap(true, Ordering::AcqRel) {
        return Err("A capture is already open".into());
    }
    let result = async {
        if !CAPTURE_READY.load(Ordering::Acquire) {
            return Err("The capture window is still loading. Try again in a moment.".into());
        }
        if let Some(window) = app()?.get_webview_window("island") {
            if !window.is_visible().unwrap_or(false) {
                native::remember_foreground();
            }
            window.hide().map_err(|e| e.to_string())?;
        }
        tokio::time::sleep(std::time::Duration::from_millis(160)).await;
        let (bounds, image) = tokio::task::spawn_blocking(capture_image)
            .await
            .map_err(|e| e.to_string())??;
        if !CAPTURE_BUSY.load(Ordering::Acquire) || !ENABLED.load(Ordering::Acquire) {
            return Ok(());
        }
        *IMAGE.lock().unwrap_or_else(|e| e.into_inner()) = Some(image);
        let window = app()?
            .get_webview_window("island-capture")
            .ok_or("capture window is not loaded")?;
        window
            .set_position(PhysicalPosition::new(bounds.x, bounds.y))
            .map_err(|e| e.to_string())?;
        window
            .set_size(PhysicalSize::new(bounds.width, bounds.height))
            .map_err(|e| e.to_string())?;
        window
            .emit("island-capture", ())
            .map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())
    }
    .await;
    if result.is_err() {
        let _ = cancel_capture();
    }
    result
}

/// A hidden overlay fetches only the current capture; no arbitrary file path crosses this command.
#[tauri::command]
pub fn island_capture_image() -> Result<CaptureImage, String> {
    IMAGE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| "No capture is open".into())
}

/// Store an annotated PNG in the attachment inbox, which also makes remote upload use the normal path.
#[tauri::command]
pub async fn island_capture_save(png: String) -> Result<String, String> {
    if !CAPTURE_BUSY.load(Ordering::Acquire) {
        return Err("No capture is open".into());
    }
    let path = save_png(png, "island-attachment").await?;
    cancel_capture()?;
    Ok(path)
}

async fn save_png(png: String, event: &str) -> Result<String, String> {
    if png.len() > 48 * 1024 * 1024 {
        return Err("The capture is too large to attach".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png)
        .map_err(|e| e.to_string())?;
    let size = tokio::task::spawn_blocking(move || {
        let mut reader =
            image::ImageReader::with_format(std::io::Cursor::new(&bytes), image::ImageFormat::Png);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(32768);
        limits.max_image_height = Some(32768);
        limits.max_alloc = Some(256 * 1024 * 1024);
        reader.limits(limits);
        reader
            .decode()
            .map_err(|e| format!("could not read the capture: {e}"))?;
        Ok::<_, String>(bytes)
    })
    .await
    .map_err(|e| e.to_string())??;
    let path = crate::attachments::upload_path("Carbon capture.png")
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::write(&path, size)
        .await
        .map_err(|e| e.to_string())?;
    let path = path.to_string_lossy().into_owned();
    app()?
        .emit_to("island", event, &path)
        .map_err(|e| e.to_string())?;
    Ok(path)
}

fn cancel_capture() -> Result<(), String> {
    if let Some(window) = app()?.get_webview_window("island-capture") {
        let _ = window.hide();
        let _ = window.emit("island-capture-clear", ());
    }
    *IMAGE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    if CAPTURE_BUSY.swap(false, Ordering::AcqRel) {
        show(true)?;
    }
    Ok(())
}

#[tauri::command]
pub fn island_capture_cancel() -> Result<(), String> {
    cancel_capture()
}
