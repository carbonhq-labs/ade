//! Run with `cargo run --example verify_about` on macOS. AppKit requires the
//! main thread, and the positive check briefly shows the real panel.

#[cfg(not(all(target_os = "macos", feature = "desktop")))]
fn main() {
    eprintln!("This check requires the macOS desktop build.");
}

#[cfg(all(target_os = "macos", feature = "desktop"))]
fn main() {
    use ade_lib::{quit, updater};
    use objc2::{sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSEventModifierFlags};
    use objc2_foundation::{NSDictionary, NSString};
    use tauri::{Listener, RunEvent};

    let mut context = tauri::generate_context!(test = true);
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .manage(quit::PendingQuit::default())
        .menu(quit::menu)
        .on_menu_event(quit::on_menu_event)
        .build(context)
        .unwrap();
    let ns = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
    let (observed, events) = std::sync::mpsc::channel();
    for name in [updater::CHECK_UPDATE_REQUESTED, quit::QUIT_REQUESTED] {
        let observed = observed.clone();
        app.listen(name, move |_| observed.send(name).unwrap());
    }

    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(10));
        eprintln!("Timed out waiting for menu events");
        std::process::exit(1);
    });
    let result = app.run_return(move |handle, event| match event {
        RunEvent::Ready => {
            let bar = ns.mainMenu().unwrap();
            let edit = bar.itemAtIndex(1).unwrap().submenu().unwrap();
            for (key, action) in [
                ("x", sel!(cut:)),
                ("c", sel!(copy:)),
                ("v", sel!(paste:)),
                ("a", sel!(selectAll:)),
            ] {
                let item = edit
                    .itemArray()
                    .iter()
                    .find(|item| item.action() == Some(action))
                    .unwrap();
                assert_eq!(item.keyEquivalent().to_string(), key);
                assert_eq!(
                    item.keyEquivalentModifierMask(),
                    NSEventModifierFlags::Command
                );
            }
            let menu = bar.itemAtIndex(0).unwrap().submenu().unwrap();
            for title in [
                "Check for Updates…",
                "About Carbon",
                "About Carbon",
                "Quit Carbon",
            ] {
                let index = menu.indexOfItemWithTitle(&NSString::from_str(title));
                assert!(index >= 0, "missing {title}");
                menu.performActionForItemAtIndex(index);
            }
        }
        RunEvent::MenuEvent(event) => {
            let visible = || {
                ns.windows()
                    .iter()
                    .filter(|w| w.isVisible())
                    .collect::<Vec<_>>()
            };
            if event.id() == quit::QUIT_ID {
                handle.exit(0);
            } else if event.id() == quit::ABOUT_ID {
                let panels = visible();
                assert_eq!(panels.len(), 1);
                panels[0].orderOut(None);
                observed.send(quit::ABOUT_ID).unwrap();
            }
            ns.orderFrontStandardAboutPanel(None);
            assert!(visible().is_empty(), "unsolicited About");
            unsafe { ns.orderFrontStandardAboutPanelWithOptions(&NSDictionary::new()) };
            assert!(visible().is_empty(), "unsolicited About with options");
        }
        _ => {}
    });
    assert_eq!(result, 0);
    assert_eq!(
        events.try_iter().collect::<Vec<_>>(),
        [
            updater::CHECK_UPDATE_REQUESTED,
            quit::ABOUT_ID,
            quit::ABOUT_ID,
            quit::QUIT_REQUESTED,
        ]
    );
}
