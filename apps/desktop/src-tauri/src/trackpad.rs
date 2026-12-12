//! Two-finger horizontal swipes, read off AppKit rather than the webview.
//!
//! A DOM `wheel` carries no gesture phase: nothing on it says a swipe began,
//! that the fingers lifted, or that an event is momentum coasting on after
//! them. Every rule built on guessing those from timing and speed misread
//! somewhere — a slow drag that wobbled read as a lift, a quick second swipe
//! read as the first one's coast (#445). `NSEvent` says all three outright.

#[cfg(target_os = "macos")]
pub use macos::watch;
#[cfg(target_os = "windows")]
pub use windows_input::watch;

#[cfg(target_os = "macos")]
mod macos {
    use std::cell::Cell;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventPhase};
    use serde::Serialize;
    use tauri::{AppHandle, Emitter};

    #[derive(Clone, Copy, PartialEq)]
    enum Axis {
        Idle,
        Undecided,
        X,
        Y,
    }

    thread_local! {
        // The monitor runs on the main thread alone.
        static AXIS: Cell<Axis> = const { Cell::new(Axis::Idle) };
    }

    #[derive(Clone, Serialize)]
    struct Swipe {
        /// `began`, `changed`, `ended` or `cancelled`.
        phase: &'static str,
        /// The DOM's sign: positive is fingers moving left under natural scrolling.
        dx: f64,
    }

    /// Emits `trackpad_swipe` for every two-finger gesture whose first movement is
    /// horizontal, fingers only: momentum is never sent, and a vertical scroll
    /// sends nothing at all. Events pass on to the webview untouched.
    pub fn watch(app: &AppHandle) {
        let app = app.clone();
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit hands the monitor a live event for the call.
            let e = unsafe { event.as_ref() };
            // A mouse wheel has no phase, and momentum comes with `phase` None.
            if e.hasPreciseScrollingDeltas() && e.momentumPhase() == NSEventPhase::None {
                on_scroll(&app, e.phase(), -e.scrollingDeltaX(), e.scrollingDeltaY());
            }
            event.as_ptr()
        });
        // SAFETY: called from `setup`, on the main thread.
        let monitor = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &block)
        };
        // Lives as long as the app; nothing ever removes it.
        std::mem::forget(monitor);
    }

    fn on_scroll(app: &AppHandle, phase: NSEventPhase, dx: f64, dy: f64) {
        let send = |phase, dx| {
            let _ = app.emit("trackpad_swipe", Swipe { phase, dx });
        };
        AXIS.with(|axis| {
            if phase.contains(NSEventPhase::Began) {
                axis.set(Axis::Undecided);
            }
            if phase.contains(NSEventPhase::Changed) {
                // Locked on the first movement, so a vertical scroll drifting
                // sideways never becomes a swipe.
                if axis.get() == Axis::Undecided && (dx != 0.0 || dy != 0.0) {
                    let x = dx.abs() > dy.abs();
                    axis.set(if x { Axis::X } else { Axis::Y });
                    if x {
                        send("began", 0.0);
                    }
                }
                if axis.get() == Axis::X {
                    send("changed", dx);
                }
            }
            if phase.intersects(NSEventPhase::Ended | NSEventPhase::Cancelled) {
                if axis.get() == Axis::X {
                    let ended = phase.contains(NSEventPhase::Ended);
                    send(if ended { "ended" } else { "cancelled" }, 0.0);
                }
                axis.set(Axis::Idle);
            }
        });
    }
}

#[cfg(target_os = "windows")]
mod windows_input {
    use serde::Serialize;
    use std::{
        cell::RefCell,
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Emitter, Manager};
    use windows_sys::Win32::{
        Foundation::*,
        System::Threading::GetCurrentThreadId,
        UI::{Input::Touch::*, WindowsAndMessaging::*},
    };

    #[derive(Clone, Serialize)]
    struct Swipe {
        phase: &'static str,
        dx: f64,
    }
    struct Monitor {
        app: AppHandle,
        root: HWND,
        axis: u8,
        last: Instant,
        generation: u64,
        point: Option<(i16, i16)>,
    }
    thread_local! { static MONITOR: RefCell<Option<Monitor>> = const { RefCell::new(None) }; }

    /// Observes this UI thread, including WebView2 child windows, without consuming scroll input.
    pub fn watch(app: &AppHandle) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let Ok(hwnd) = window.hwnd() else { return };
        MONITOR.with(|slot| {
            *slot.borrow_mut() = Some(Monitor {
                app: app.clone(),
                root: hwnd.0.cast(),
                axis: 0,
                last: Instant::now(),
                generation: 0,
                point: None,
            })
        });
        let hook = unsafe {
            SetWindowsHookExW(
                WH_GETMESSAGE,
                Some(messages),
                std::ptr::null_mut(),
                GetCurrentThreadId(),
            )
        };
        if hook.is_null() {
            eprintln!("[trackpad hook err] {}", std::io::Error::last_os_error());
        }
    }

    unsafe extern "system" fn messages(code: i32, removed: usize, data: isize) -> isize {
        if code >= 0 && removed == PM_REMOVE as usize {
            let _ = std::panic::catch_unwind(|| {
                let message = unsafe { &*(data as *const MSG) };
                MONITOR.with(|slot| {
                    let mut slot = slot.borrow_mut();
                    let Some(monitor) = slot.as_mut() else { return };
                    if unsafe { GetAncestor(message.hwnd, GA_ROOT) } != monitor.root {
                        return;
                    }
                    if message.message == WM_GESTURE {
                        let mut gesture = GESTUREINFO {
                            cbSize: std::mem::size_of::<GESTUREINFO>() as u32,
                            ..Default::default()
                        };
                        if unsafe { GetGestureInfo(message.lParam as HGESTUREINFO, &mut gesture) }
                            != 0
                            && gesture.dwID == GID_PAN
                        {
                            pan(monitor, gesture);
                        }
                    } else if matches!(message.message, WM_MOUSEHWHEEL | WM_MOUSEWHEEL) {
                        wheel(monitor, message);
                    }
                });
            });
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, removed, data) }
    }

    fn send(monitor: &Monitor, phase: &'static str, dx: f64) {
        let _ = monitor.app.emit("trackpad_swipe", Swipe { phase, dx });
    }

    fn pan(monitor: &mut Monitor, gesture: GESTUREINFO) {
        if gesture.dwFlags & GF_BEGIN != 0 {
            monitor.axis = 0;
            monitor.point = Some((gesture.ptsLocation.x, gesture.ptsLocation.y));
        }
        if gesture.dwFlags & (GF_INERTIA | GF_END) != 0 {
            if monitor.axis == 1 {
                send(monitor, "ended", 0.0);
            }
            monitor.axis = 0;
            monitor.point = None;
            return;
        }
        let next = (gesture.ptsLocation.x, gesture.ptsLocation.y);
        if let Some((x, y)) = monitor.point.replace(next) {
            let scale = monitor
                .app
                .get_webview_window("main")
                .and_then(|window| window.scale_factor().ok())
                .unwrap_or(1.0);
            let dx = (f64::from(x) - f64::from(next.0)) / scale;
            let dy = (f64::from(y) - f64::from(next.1)) / scale;
            if monitor.axis == 0 && (dx != 0.0 || dy != 0.0) {
                monitor.axis = if dx.abs() > dy.abs() { 1 } else { 2 };
                if monitor.axis == 1 {
                    send(monitor, "began", 0.0);
                }
            }
            if monitor.axis == 1 {
                send(monitor, "changed", dx);
            }
        }
    }

    /// Precision touchpad drivers can emit wheel messages without native begin/end markers.
    fn wheel(monitor: &mut Monitor, message: &MSG) {
        if monitor.point.is_some() {
            return;
        }
        if monitor.last.elapsed() > Duration::from_millis(160) {
            monitor.axis = 0;
        }
        monitor.last = Instant::now();
        let horizontal = message.message == WM_MOUSEHWHEEL;
        if monitor.axis == 0 {
            monitor.axis = if horizontal { 1 } else { 2 };
            if horizontal {
                send(monitor, "began", 0.0);
            }
        }
        if monitor.axis == 1 && horizontal {
            let delta = (message.wParam >> 16) as u16 as i16;
            send(monitor, "changed", f64::from(delta) / 3.0);
        }
        monitor.generation = monitor.generation.wrapping_add(1);
        let generation = monitor.generation;
        let app = monitor.app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(160)).await;
            let _ = app.run_on_main_thread(move || {
                MONITOR.with(|slot| {
                    let mut slot = slot.borrow_mut();
                    let Some(monitor) = slot.as_mut() else { return };
                    if monitor.generation == generation && monitor.point.is_none() {
                        if monitor.axis == 1 {
                            send(monitor, "ended", 0.0);
                        }
                        monitor.axis = 0;
                    }
                })
            });
        });
    }
}
