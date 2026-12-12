use tauri::{AppHandle, Emitter, Manager};

/// Show a desktop notification that clicks back into the session it came from.
///
/// Deliberately not `tauri-plugin-notification`, for two reasons that each rule
/// it out on their own. It drops the handle `show` returns, and that handle is
/// the only thing a click is reported through. And it posts through
/// `NSUserNotificationCenter`, which current macOS does not deliver for an app
/// at all — see the notifications section of CLAUDE.md for what was measured.
///
/// Waiting on the handle blocks until the reader acts or the banner times out,
/// hence `spawn_blocking`: one parked thread per banner, and the timeout is the
/// only thing bounding it — without one the wait polls forever (#458, CLAUDE.md).
#[tauri::command]
pub async fn notify_session(
    app: AppHandle,
    session_id: String,
    kind: String,
    title: String,
    body: String,
) -> Result<(), String> {
    // `UNUserNotificationCenter` reaches for the running process's bundle and
    // raises an **uncaught** `NSInternalInconsistencyException` when there
    // isn't one — not an error it returns, an abort that takes the app with it.
    // A `tauri dev` binary is exactly that case: it runs from `target/debug`
    // rather than a `.app`, so it has no bundle to find. Hence the early return,
    // and hence no desktop banners while developing; the in-app notice and the
    // sidebar rail are the whole signal there.
    //
    // `notify_rust::check_bundle` is *not* the guard to use. It only asks
    // whether a bundle identifier exists, which an embedded `Info.plist` is
    // enough to satisfy — it answered `Ok` for the dev binary right up to the
    // frame that crashed it.
    #[cfg(target_os = "macos")]
    if tauri::is_dev() {
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = windows_toast(&app, &session_id, &kind, &title, &body) {
                eprintln!("[notify err] {error}");
            }
        });
    }

    #[cfg(not(target_os = "windows"))]
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        request_auth_once();

        let mut notification = notify_rust::Notification::new();
        // A banner is there to be clicked now; after a minute it is taken out of
        // Notification Center and the wait ends — the in-app notice and the rail
        // carry the signal from there.
        notification
            .summary(&title)
            .body(&body)
            .auto_icon()
            .timeout(notify_rust::Timeout::Milliseconds(60_000));

        #[cfg(target_os = "macos")]
        notification.sound_name(sound_for(&kind));

        #[cfg(target_os = "linux")]
        notification
            .appname("Carbon")
            .action("default", "Open session")
            .hint(notify_rust::Hint::Category(
                if kind == "asking" {
                    "im.received"
                } else {
                    "transfer.complete"
                }
                .into(),
            ));

        let handle = match notification.show() {
            Ok(handle) => handle,
            // Best-effort by design: the in-app notice and the sidebar rail both
            // survive this, so a failure must never reach the reader as an error.
            Err(e) => return eprintln!("[notify err] {e}"),
        };

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        handle.wait_for_action(|action| {
            // Only a tap on the body asks to look. A dismissal is `"__closed"`
            // but the timeout's expiry is `""`, so `!= "__closed"` would raise
            // the window on every banner that timed out.
            if action == "default" {
                activate(&app, &session_id);
            }
        });
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = (handle, &app, &session_id, &kind);
        }
    });

    Ok(())
}

/// Pick the banner's sound from what the session wants.
///
/// A banner with no sound at all is delivered silently — notify-rust only calls
/// `setSound` when a name is set — and silence is worst on exactly this channel,
/// which fires when the reader is in another app and can neither see the in-app
/// notice nor hear the sound it plays.
///
/// The two kinds are told apart because only one of them is a request: a
/// question left unanswered holds the session open, so it gets a sound that
/// stands out from the OS default the reader hears all day. `""` reads like "no
/// sound" and is the opposite — it is the name `UNNotificationSound.soundNamed:`
/// resolves to the system default, verified by ear against a named one.
#[cfg(target_os = "macos")]
fn sound_for(kind: &str) -> &'static str {
    match kind {
        "asking" => "Ping",
        _ => "",
    }
}

/// Ask the OS for permission, once for the life of the process.
///
/// The first call is what raises the system prompt, and it **blocks until the
/// reader answers it** — so this must not be per-banner, or a stack of parked
/// threads all waits on one dialog. Posting before the answer lands is refused
/// outright, which is why the ask is here rather than at startup: it is the
/// first notification that needs it, and asking then is also what puts the
/// dialog in front of someone who has just seen why the app wants it.
///
/// A denial is silent and permanent. Nothing branches on the result because
/// there is nothing useful to do with it — a refused post already logs, and the
/// in-app notice covers the reader either way.
#[cfg(target_os = "macos")]
fn request_auth_once() {
    static ASKED: std::sync::Once = std::sync::Once::new();
    ASKED.call_once(|| {
        if let Err(e) = notify_rust::request_auth_blocking() {
            eprintln!("[notify auth err] {e}");
        }
    });
}

/// Bring the window forward and tell the frontend which session was asked for.
///
/// Both halves are needed and neither implies the other: the OS raises the app
/// on its own, but nothing about being frontmost selects a session.
/// Also the Island's way into a session, through the server's `show_session`.
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
pub fn activate(app: &AppHandle, session_id: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Err(e) = app.emit("notification_activated", session_id) {
        eprintln!("[notify emit err] {e}");
    }
}

/// The toast and its handlers stay alive until a click, dismissal, failure or expiry.
#[cfg(target_os = "windows")]
fn windows_toast(
    app: &AppHandle,
    session: &str,
    kind: &str,
    title: &str,
    body: &str,
) -> windows::core::Result<()> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        Win32::{
            System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
            UI::Shell::SetCurrentProcessExplicitAppUserModelID,
        },
        UI::Notifications::{
            ToastDismissalReason, ToastDismissedEventArgs, ToastNotification,
            ToastNotificationManager,
        },
    };
    struct Apartment(bool);
    impl Drop for Apartment {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() }
            }
        }
    }
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if initialized.is_err() && initialized.0 != 0x80010106u32 as i32 {
        initialized.ok()?;
    }
    let _apartment = Apartment(initialized.is_ok());
    let id = HSTRING::from(&app.config().identifier);
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(&id)?;
    }
    let document = XmlDocument::new()?;
    let sound = if kind == "asking" {
        "ms-winsoundevent:Notification.Reminder"
    } else {
        "ms-winsoundevent:Notification.Default"
    };
    document.LoadXml(&HSTRING::from(format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual><audio src=\"{sound}\"/></toast>",
        xml_text(title), xml_text(body)
    )))?;
    let toast = ToastNotification::CreateToastNotification(&document)?;
    let (send, receive) = std::sync::mpsc::channel();
    let clicked = send.clone();
    let dismissed = send.clone();
    let activation = toast.Activated(&TypedEventHandler::new(move |_, _| {
        let _ = clicked.send(true);
        Ok(())
    }))?;
    let dismissal = toast.Dismissed(&TypedEventHandler::<
        ToastNotification,
        ToastDismissedEventArgs,
    >::new(move |_, args| {
        // A timed-out banner stays clickable in Notification Center until our sixty-second expiry.
        if args.as_ref().and_then(|args| args.Reason().ok()) != Some(ToastDismissalReason::TimedOut)
        {
            let _ = dismissed.send(false);
        }
        Ok(())
    }))?;
    let failure = toast.Failed(&TypedEventHandler::new(move |_, _| {
        let _ = send.send(false);
        Ok(())
    }))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&id)?;
    notifier.Show(&toast)?;
    if receive
        .recv_timeout(std::time::Duration::from_secs(60))
        .unwrap_or(false)
    {
        let app = app.clone();
        let session = session.to_owned();
        let main = app.clone();
        let _ = app.run_on_main_thread(move || activate(&main, &session));
    }
    let _ = notifier.Hide(&toast);
    let _ = toast.RemoveActivated(activation);
    let _ = toast.RemoveDismissed(dismissal);
    let _ = toast.RemoveFailed(failure);
    Ok(())
}

/// Notification copy must stay text rather than becoming part of the toast XML.
#[cfg(any(target_os = "windows", test))]
fn xml_text(text: &str) -> String {
    text.chars()
        .filter(|c| matches!(*c, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}'))
        .flat_map(|c| match c {
            '&' => "&amp;".chars().collect::<Vec<_>>(),
            '<' => "&lt;".chars().collect(),
            '>' => "&gt;".chars().collect(),
            _ => vec![c],
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn toast_text_cannot_change_xml() {
        assert_eq!(super::xml_text("A & <B>\0\n"), "A &amp; &lt;B&gt;\n");
    }
}
