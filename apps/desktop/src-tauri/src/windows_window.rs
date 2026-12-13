use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
};

/// A second Start menu launch restores the first window, even while Island is active.
pub fn claim() -> io::Result<Option<OwnedHandle>> {
    let path =
        crate::orchestration::socket_path().ok_or_else(|| io::Error::other("No Carbon home"))?;
    let suffix = path
        .file_name()
        .ok_or_else(|| io::Error::other("No Carbon instance name"))?;
    let name: Vec<u16> = format!(r"Local\{}-show", suffix.to_string_lossy())
        .encode_utf16()
        .chain([0])
        .collect();
    let raw = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let existing = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let event = unsafe { OwnedHandle::from_raw_handle(raw) };
    if !existing {
        return Ok(Some(event));
    }
    if unsafe { SetEvent(raw) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(None)
}

fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Drop the native menu bar row Tauri gives every window built without a menu of its own.
/// Ctrl+Q no longer reaches the menu after this, so `QuitDialog` binds it itself.
pub fn hide_menu_bar(window: &WebviewWindow) {
    if let Err(e) = window.hide_menu() {
        eprintln!("[menu] could not hide the menu bar on {}: {e}", window.label());
    }
}

/// Keep a way back to Carbon when the main window is hidden.
pub fn install(app: &AppHandle, event: OwnedHandle) -> anyhow::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        hide_menu_bar(&window);
    }
    let open = MenuItem::with_id(app, "tray-open", "Open Carbon", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit Carbon…", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::new()
        .icon(
            app.default_window_icon()
                .ok_or_else(|| anyhow::anyhow!("Missing Carbon icon"))?
                .clone(),
        )
        .tooltip("Carbon")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            if event.id() == "tray-open" || event.id() == "tray-quit" {
                restore(app);
                if event.id() == "tray-quit" {
                    crate::quit::request(app);
                }
            }
        })
        .on_tray_icon_event(|icon, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(icon.app_handle());
            }
        })
        .build(app)?;
    let handle = app.clone();
    std::thread::Builder::new()
        .name("carbon-activate".into())
        .spawn(move || {
            while unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0 {
                restore(&handle);
            }
        })?;
    Ok(())
}
