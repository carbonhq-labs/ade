//! Quitting is confirmed in-app, so every route out has to reach the frontend
//! first.
//!
//! There are two, and only one of them is an ordinary window event. Closing the
//! window fires `CloseRequested`, which can be prevented. ⌘Q does not: macOS
//! sends the predefined Quit item straight to `NSApplication.terminate`, and
//! Tauri emits no `ExitRequested` for it — so the app menu is rebuilt here with
//! a *custom* Quit item carrying the same accelerator, which does arrive as a
//! menu event.
//!
//! One route stays unguarded and cannot be closed: Quit from the Dock's context
//! menu bypasses the menu bar entirely.

use std::sync::Mutex;

#[cfg(target_os = "macos")]
use tauri::menu::{MenuItem, PredefinedMenuItem, Submenu};
use tauri::{
    menu::{Menu, MenuEvent},
    AppHandle, Emitter, Manager, Runtime,
};

pub const QUIT_ID: &str = "quit";
#[cfg(target_os = "macos")]
pub const ABOUT_ID: &str = "about-carbon";

/// Whether a quit is on screen unanswered. It is the escape hatch as much as
/// the bookkeeping: with every exit route intercepted, a frontend that never
/// painted would leave the app unquittable, so a *second* request arriving
/// while the first is still unanswered exits outright. Cancelling clears the
/// flag, so the hatch never opens for someone who simply changed their mind
/// twice.
#[derive(Default)]
pub struct PendingQuit(Mutex<bool>);

/// The event the confirmation dialog listens for. Carries nothing — the dialog
/// asks the same question however the quit was asked for.
pub const QUIT_REQUESTED: &str = "quit_requested";

/// Only the Carbon menu may present About. AppKit also accepts direct requests
/// without a menu selection, even while a local agent is running.
#[cfg(target_os = "macos")]
fn about_item<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<MenuItem<R>> {
    use objc2::{
        ffi::class_addMethod,
        runtime::{AnyClass, AnyObject, Imp, Sel},
        sel, MainThreadMarker,
    };
    use objc2_app_kit::NSApplication;

    extern "C-unwind" fn ignore(_: &NSApplication, _: Sel, _: *const AnyObject) {}

    let mtm = MainThreadMarker::new().expect("macOS menus are built on the main thread");
    let ns_app = NSApplication::sharedApplication(mtm);
    let class = AnyObject::class(&ns_app) as *const AnyClass;
    // Both actions take one object and return void. Override them on TaoApp
    // alone, leaving NSApplication's implementation for the menu to call.
    let ignore: Imp = unsafe { std::mem::transmute(ignore as *const ()) };
    for action in [
        sel!(orderFrontStandardAboutPanel:),
        sel!(orderFrontStandardAboutPanelWithOptions:),
    ] {
        let added = unsafe { class_addMethod(class.cast_mut(), action, ignore, c"v@:@".as_ptr()) };
        if !added.as_bool() {
            eprintln!("[about] could not override {action}");
        }
    }

    MenuItem::with_id(app, ABOUT_ID, "About Carbon", true, None::<&str>)
}

/// Route native menu selections through the same handlers in Carbon and the menu check.
pub fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id() == QUIT_ID {
        request(app);
    } else if event.id() == crate::updater::CHECK_UPDATE_ID {
        if let Err(e) = app.emit(crate::updater::CHECK_UPDATE_REQUESTED, ()) {
            eprintln!("[check update emit err] {e}");
        }
    }
    #[cfg(target_os = "macos")]
    if event.id() == ABOUT_ID {
        use objc2::{msg_send, runtime::AnyObject, ClassType, MainThreadMarker};
        use objc2_app_kit::NSApplication;
        use objc2_foundation::{NSDictionary, NSString};

        let mtm = MainThreadMarker::new().expect("menu events run on the main thread");
        let app = NSApplication::sharedApplication(mtm);
        let options = NSDictionary::<NSString, AnyObject>::new();
        let _: () = unsafe {
            msg_send![super(&*app, NSApplication::class()), orderFrontStandardAboutPanelWithOptions: &*options]
        };
    }
}

/// Quit is a custom item so ⌘Q arrives as a menu event instead of terminating
/// the process.
///
/// The Edit submenu is not decoration — without its items macOS gives the
/// webview no ⌘C/⌘V at all.
#[cfg(target_os = "macos")]
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let quit = MenuItem::with_id(app, QUIT_ID, "Quit Carbon", true, Some("CmdOrCtrl+Q"))?;

    // No accelerator: it is reached rarely and on purpose, and every key this
    // could take is one the webview wants.
    let check_update = MenuItem::with_id(
        app,
        crate::updater::CHECK_UPDATE_ID,
        "Check for Updates…",
        true,
        None::<&str>,
    )?;

    let app_menu = Submenu::with_items(
        app,
        "Carbon",
        true,
        &[
            &about_item(app)?,
            // Directly under About, where macOS apps have put this since
            // Sparkle — it answers the same question the About box opens with.
            &PredefinedMenuItem::separator(app)?,
            &check_update,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[&PredefinedMenuItem::fullscreen(app, None)?],
    )?;

    // No Close Window item, and its absence is what frees ⌘W. The predefined
    // one carries that accelerator built in, and a menu key equivalent is
    // matched before the responder chain — so with it here ⌘W closed the only
    // window there is, which arrives as `CloseRequested` and raises the quit
    // dialog. The app binds ⌘W to closing a tab or a pane instead, and the
    // window's own close button still asks the question.
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;

    Menu::with_items(app, &[&app_menu, &edit_menu, &view_menu, &window_menu])
}

/// Route Ctrl+Q through the same confirmation as the window close button.
#[cfg(not(target_os = "macos"))]
pub fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;
    let carbon = tauri::menu::Submenu::new(app, "Carbon", true)?;
    carbon.append(&tauri::menu::MenuItem::with_id(
        app, crate::updater::CHECK_UPDATE_ID, "Check for Updates…", true, None::<&str>,
    )?)?;
    carbon.append(&tauri::menu::MenuItem::with_id(
        app, QUIT_ID, "Quit Carbon", true, Some("Ctrl+Q"),
    )?)?;
    menu.append(&carbon)?;
    Ok(menu)
}

pub fn request<R: Runtime>(app: &AppHandle<R>) {
    let pending = app.state::<PendingQuit>();
    let mut asked = match pending.0.lock() {
        Ok(guard) => guard,
        // A poisoned lock is no reason to trap someone in the app.
        Err(_) => {
            app.exit(0);
            return;
        }
    };

    if *asked {
        app.exit(0);
        return;
    }

    *asked = true;
    if let Err(e) = app.emit(QUIT_REQUESTED, ()) {
        // Nothing is listening, so nothing will ever confirm.
        eprintln!("[quit request emit err] {e}");
        app.exit(0);
    }
}

/// The answer to the confirmation dialog. Nothing else may call `exit` — every
/// other route out is intercepted so that this one is the only one. Sessions
/// run in the background server and outlive the app unless `stop_sessions`
/// stops it too; it comes back at the next launch or login.
#[tauri::command]
pub async fn confirm_quit<R: Runtime>(app: AppHandle<R>, stop_sessions: bool) -> Result<(), String> {
    if stop_sessions {
        if let Err(e) = crate::terminal_client::quit_completely().await {
            eprintln!("[quit] could not stop remote terminals: {e:#}");
        }
        if let Err(e) = crate::desktop_service::stop().await {
            #[cfg(target_os = "linux")]
            return Err(format!("Could not stop sessions. {e:#}"));
            #[cfg(not(target_os = "linux"))]
            eprintln!("[quit] could not stop the server: {e:#}");
        }
    }
    app.exit(0);
    Ok(())
}

/// The other answer. Clears the flag so the next ⌘Q asks again rather than
/// taking itself for the escape hatch.
#[tauri::command]
pub fn dismiss_quit<R: Runtime>(app: AppHandle<R>) {
    if let Ok(mut asked) = app.state::<PendingQuit>().0.lock() {
        *asked = false;
    }
}
