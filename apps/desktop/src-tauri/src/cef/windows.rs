//! HWND hosting. Regions cut through both painting and hit testing to the webview below.

use super::*;
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    CombineRgn, CreateEllipticRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF, RGN_OR,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetFocus;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DestroyWindow, GetClientRect, GetWindowLongW, IsChild, IsWindowVisible, SetWindowLongW, SetWindowPos,
    ShowWindow, GWL_STYLE, HWND_TOP, SWP_NOACTIVATE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, WS_CLIPSIBLINGS,
    WS_VISIBLE,
};

pub(super) fn paths() -> Option<Paths> {
    let bundle = std::env::current_exe().ok()?.parent()?.to_path_buf();
    if !bundle.join("carbon-helper.exe").is_file() {
        return None;
    }
    Some(Paths {
        framework: crate::chromium::installed_framework()?,
        helpers: bundle.clone(),
        bundle,
    })
}

/// Delay-loaded imports let the app open and repair Chromium before mapping the DLL.
pub(super) fn start() -> Option<bool> {
    let app = APP.get()?;
    let paths = paths()?;
    let mut loaded = crate::chromium::load_guard();
    if let Err(error) = super::windows_loader::load(&paths.framework) {
        eprintln!("cef: could not load {}: {error}", paths.framework.display());
        return Some(false);
    }
    *loaded = true;
    drop(loaded);
    let _ = api_hash(cef::sys::CEF_API_VERSION_LAST, 0);
    let args = Args::new();
    let settings = Settings {
        no_sandbox: 1,
        external_message_pump: 1,
        browser_subprocess_path: path_str(&paths.helpers.join("carbon-helper.exe")),
        resources_dir_path: path_str(&paths.framework),
        locales_dir_path: path_str(&paths.framework.join("locales")),
        root_cache_path: path_str(&browser_dir()),
        cache_path: path_str(&browser_dir().join("default")),
        ..Default::default()
    };
    let mut cef_app = CarbonApp::new();
    if initialize(
        Some(args.as_main_args()),
        Some(&settings),
        Some(&mut cef_app),
        std::ptr::null_mut(),
    ) != 1
    {
        eprintln!("cef: initialize failed");
        return Some(false);
    }
    // Wry's host can paint over the CEF sibling even when Chromium is first in the Z order.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(|webview| unsafe {
            let mut host = Default::default();
            if webview.controller().ParentWindow(&mut host).is_ok() && !host.0.is_null() {
                let style = GetWindowLongW(host.0, GWL_STYLE);
                SetWindowLongW(host.0, GWL_STYLE, style | WS_CLIPSIBLINGS as i32);
            }
        });
    }
    start_pump(app.clone());
    let sweeper = app.clone();
    std::thread::Builder::new()
        .name("cef-sweep".into())
        .spawn(move || loop {
            std::thread::sleep(SWEEP_EVERY);
            let _ = sweeper.run_on_main_thread(sweep);
        })
        .expect("cef sweep thread");
    Some(true)
}

fn scale() -> f64 {
    APP.get()
        .and_then(|app| app.get_webview_window("main"))
        .and_then(|window| window.scale_factor().ok())
        .unwrap_or(1.0)
}

fn pixel(value: f64, scale: f64) -> i32 {
    (value * scale).round().clamp(i32::MIN as f64, i32::MAX as f64) as i32
}

pub(super) fn child_window_info() -> Result<WindowInfo, String> {
    let app = APP.get().ok_or("Chromium is not available in this build")?;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let parent = window.hwnd().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let bounds = LAYOUT
        .lock()
        .unwrap()
        .as_ref()
        .map(|(_, l)| Rect {
            x: pixel(l.x, scale),
            y: pixel(l.y, scale),
            width: pixel(l.width, scale).max(1),
            height: pixel(l.height, scale).max(1),
        })
        .unwrap_or(Rect {
            x: 0,
            y: 0,
            width: 800,
            height: 600,
        });
    let mut info = WindowInfo::default().set_as_child(sys::HWND(parent.0.cast()), &bounds);
    info.style &= !WS_VISIBLE;
    info.runtime_style = RuntimeStyle::ALLOY;
    Ok(info)
}

pub(super) fn view_of(browser: &Browser) -> usize {
    browser.host().map(|h| h.window_handle().0 as usize).unwrap_or(0)
}

fn holds_focus(view: HWND) -> bool {
    let focus = unsafe { GetFocus() };
    focus == view || unsafe { IsChild(view, focus) != 0 }
}

fn refocus_webview(view: HWND) {
    if !holds_focus(view) {
        return;
    }
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("main")) {
        let webview: &tauri::Webview = window.as_ref();
        let _ = webview.set_focus();
    }
}

pub(super) fn browser_holds_focus(session: &str) -> bool {
    let views: Vec<usize> = TABS
        .lock()
        .unwrap()
        .iter()
        .filter(|t| t.session == session && t.view != 0)
        .map(|t| t.view)
        .collect();
    views.into_iter().any(|view| holds_focus(view as HWND))
}

pub(super) fn apply_layout() {
    let shown = shown_tab();
    if let Some(id) = shown {
        touch(id);
        wake(id);
    }
    let layout = LAYOUT.lock().unwrap().as_ref().map(|(_, l)| l.clone());
    let views: Vec<(i32, usize, Browser)> = TABS
        .lock()
        .unwrap()
        .iter()
        .filter(|t| t.view != 0)
        .filter_map(|t| Some((t.id, t.view, t.browser.clone()?)))
        .collect();
    let warm: Vec<i32> = {
        let mut warm = WARM.lock().unwrap();
        warm.retain(|w| views.iter().any(|(id, ..)| id == w));
        if let Some(id) = shown {
            warm.retain(|&w| w != id);
            warm.push_front(id);
            warm.truncate(WARM_TABS);
        }
        warm.iter().copied().collect()
    };
    let scale = scale();
    for (id, view, browser) in views {
        let view = view as HWND;
        let show = shown == Some(id) && !automation::covered(id);
        if show {
            if let Some(layout) = layout.as_ref() {
                unsafe {
                    SetWindowPos(
                        view,
                        HWND_TOP,
                        pixel(layout.x, scale),
                        pixel(layout.y, scale),
                        pixel(layout.width, scale).max(1),
                        pixel(layout.height, scale).max(1),
                        SWP_NOACTIVATE,
                    );
                }
                cut_hole(view, layout, scale);
            }
            unsafe {
                ShowWindow(view, SW_SHOWNOACTIVATE);
            }
        } else {
            refocus_webview(view);
            let parked = automation::parked(id);
            if parked.is_some() || warm.contains(&id) {
                let mut rect = RECT::default();
                unsafe {
                    GetClientRect(view, &mut rect);
                    SetWindowRgn(view, std::ptr::null_mut(), 0);
                }
                let (w, h) = parked
                    .map(|(w, h)| (pixel(w as f64, scale), pixel(h as f64, scale)))
                    .unwrap_or(((rect.right - rect.left).max(1), (rect.bottom - rect.top).max(1)));
                unsafe {
                    SetWindowPos(view, HWND_TOP, -20000, 0, w.max(1), h.max(1), SWP_NOACTIVATE);
                    ShowWindow(view, SW_SHOWNOACTIVATE);
                }
            } else {
                unsafe {
                    ShowWindow(view, SW_HIDE);
                }
            }
        }
        if let Some(host) = browser.host() {
            host.notify_move_or_resize_started();
        }
    }
}

/// SetWindowRgn owns the final region only on success; temporary shapes always remain ours.
fn cut_hole(view: HWND, layout: &Layout, scale: f64) {
    let width = pixel(layout.width, scale).max(1);
    let height = pixel(layout.height, scale).max(1);
    let radius = pixel(8.0, scale).max(1);
    unsafe {
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
        if region.is_null() {
            return;
        }
        let top = CreateRectRgn(0, 0, width, radius);
        if !top.is_null() {
            CombineRgn(region, region, top, RGN_OR);
            DeleteObject(top);
        }
        let subtract = |x: f64, y: f64, w: f64, h: f64, r: f64, ellipse: bool| {
            let (x, y) = (pixel(x - layout.x, scale), pixel(y - layout.y, scale));
            let (right, bottom) = (x.saturating_add(pixel(w, scale)), y.saturating_add(pixel(h, scale)));
            let radius = pixel(r, scale).max(0).saturating_mul(2);
            let shape = if ellipse {
                CreateEllipticRgn(x, y, right, bottom)
            } else {
                CreateRoundRectRgn(x, y, right, bottom, radius, radius)
            };
            if !shape.is_null() {
                CombineRgn(region, region, shape, RGN_DIFF);
                DeleteObject(shape);
            }
        };
        if let Some(hole) = layout.hole {
            subtract(hole.x, hole.y, hole.width, hole.height, hole.radius, false);
            if let Some(orb) = hole.orb {
                subtract(orb.x, orb.y, orb.diameter, orb.diameter, 0.0, true);
            }
        }
        for cut in &layout.cuts {
            subtract(cut.x, cut.y, cut.width, cut.height, cut.radius, false);
        }
        if SetWindowRgn(view, region, 1) == 0 {
            DeleteObject(region);
        }
    }
}

pub(super) fn reveal(id: i32) {
    let view = TABS
        .lock()
        .unwrap()
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.view)
        .unwrap_or(0) as HWND;
    if view.is_null() || unsafe { IsWindowVisible(view) != 0 } {
        return;
    }
    unsafe {
        SetWindowPos(view, HWND_TOP, -20000, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE);
        SetWindowRgn(view, std::ptr::null_mut(), 0);
        ShowWindow(view, SW_SHOWNOACTIVATE);
    }
}

pub(super) fn close_view(tab: i32, browser: Option<&mut Browser>) -> i32 {
    let view = browser.as_deref().map(view_of).unwrap_or(0);
    if view != 0 {
        downloads::close_after_downloads(tab, move || {
            let view = view as HWND;
            refocus_webview(view);
            unsafe {
                DestroyWindow(view);
            }
        });
    }
    1
}

pub(super) fn devtools_window_info() -> WindowInfo {
    WindowInfo::default().set_as_popup(sys::HWND(std::ptr::null_mut()), "Carbon DevTools")
}
