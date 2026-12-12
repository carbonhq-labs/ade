//! X11 child windows also run under Xwayland. Native Wayland cannot embed an XID.
use super::*;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::ffi::{c_int, c_uint, c_ulong, c_void};

#[link(name = "X11")]
extern "C" {
    fn XOpenDisplay(name: *const i8) -> *mut c_void;
    fn XDefaultRootWindow(d: *mut c_void) -> c_ulong;
    fn XCreateSimpleWindow(
        d: *mut c_void,
        parent: c_ulong,
        x: c_int,
        y: c_int,
        width: c_uint,
        height: c_uint,
        border: c_uint,
        pixel: c_ulong,
        bg: c_ulong,
    ) -> c_ulong;
    fn XReparentWindow(
        d: *mut c_void,
        window: c_ulong,
        parent: c_ulong,
        x: c_int,
        y: c_int,
    ) -> c_int;
    fn XSync(d: *mut c_void, discard: c_int) -> c_int;
    fn XMoveResizeWindow(
        d: *mut c_void,
        w: c_ulong,
        x: c_int,
        y: c_int,
        width: c_uint,
        height: c_uint,
    ) -> c_int;
    fn XMapWindow(d: *mut c_void, w: c_ulong) -> c_int;
    fn XUnmapWindow(d: *mut c_void, w: c_ulong) -> c_int;
    fn XFlush(d: *mut c_void) -> c_int;
    fn XQueryTree(
        d: *mut c_void,
        w: c_ulong,
        root: *mut c_ulong,
        parent: *mut c_ulong,
        children: *mut *mut c_ulong,
        count: *mut c_uint,
    ) -> c_int;
    fn XFree(data: *mut c_void) -> c_int;
    fn XGetInputFocus(d: *mut c_void, w: *mut c_ulong, revert: *mut c_int) -> c_int;
}

#[repr(C)]
struct XRectangle {
    x: i16,
    y: i16,
    width: u16,
    height: u16,
}

#[link(name = "Xext")]
extern "C" {
    fn XShapeCombineMask(
        d: *mut c_void,
        w: c_ulong,
        kind: c_int,
        x: c_int,
        y: c_int,
        mask: c_ulong,
        operation: c_int,
    );
    fn XShapeCombineRectangles(
        d: *mut c_void,
        w: c_ulong,
        kind: c_int,
        x: c_int,
        y: c_int,
        rectangles: *mut XRectangle,
        count: c_int,
        operation: c_int,
        ordering: c_int,
    );
}

/// XShape clips both painting and pointer input so DOM overlays remain usable.
fn clip(d: *mut c_void, view: usize, layout: &Layout, scale: f64, width: u32, height: u32) {
    let mut full = XRectangle {
        x: 0,
        y: 0,
        width: width as u16,
        height: height as u16,
    };
    unsafe {
        XShapeCombineRectangles(d, view as _, 0, 0, 0, &mut full, 1, 0, 0);
    }
    let mut cuts: Vec<(f64, f64, f64, f64, f64)> = layout
        .cuts
        .iter()
        .map(|c| (c.x, c.y, c.width, c.height, c.radius))
        .collect();
    if let Some(h) = layout.hole {
        cuts.push((h.x, h.y, h.width, h.height, h.radius));
        if let Some(o) = h.orb {
            cuts.push((o.x, o.y, o.diameter, o.diameter, o.diameter / 2.0));
        }
    }
    let mut rows = Vec::new();
    for (x, y, w, h, r) in cuts {
        let x = (x - layout.x) * scale;
        let y = (y - layout.y) * scale;
        let w = w * scale;
        let h = h * scale;
        rows.extend(
            coordinates::cut_rows(x, y, w, h, r * scale, width, height)
                .into_iter()
                .map(|(x, y, width)| XRectangle {
                    x,
                    y,
                    width,
                    height: 1,
                }),
        );
    }
    if !rows.is_empty() {
        unsafe {
            XShapeCombineRectangles(
                d,
                view as _,
                0,
                0,
                0,
                rows.as_mut_ptr(),
                rows.len() as _,
                3,
                0,
            );
        }
    }
}

fn display() -> *mut c_void {
    static DISPLAY: OnceLock<usize> = OnceLock::new();
    *DISPLAY.get_or_init(|| unsafe { XOpenDisplay(std::ptr::null()) as usize }) as *mut c_void
}

pub(super) static READY: AtomicBool = AtomicBool::new(false);

type UiCallback = std::sync::Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>;

wrap_task! {
    struct UiTask { callback: UiCallback }
    impl Task {
        fn execute(&self) {
            let callback = self.callback.lock().unwrap().take();
            if let Some(run) = callback { run(); }
        }
    }
}

/// Sharing GTK's GLib context with Chromium keeps the main thread spinning when idle.
pub(super) fn on_ui(f: impl FnOnce() + Send + 'static) -> Result<(), String> {
    if currently_on(ThreadId::UI) != 0 {
        f();
        return Ok(());
    }
    let mut task = UiTask::new(std::sync::Arc::new(Mutex::new(Some(Box::new(f)))));
    if post_task(ThreadId::UI, Some(&mut task)) == 0 {
        return Err("Chromium is shutting down".into());
    }
    Ok(())
}

/// Read the native handle on GTK's thread before CEF starts its own UI thread.
pub(super) fn main_xid() -> Result<c_ulong, String> {
    static MAIN: OnceLock<c_ulong> = OnceLock::new();
    if let Some(id) = MAIN.get() {
        return Ok(*id);
    }
    let window = APP
        .get()
        .and_then(|a| a.get_webview_window("main"))
        .ok_or("no main window")?;
    let handle = window.window_handle().map_err(|e| e.to_string())?;
    let parent = match handle.as_raw() {
        RawWindowHandle::Xlib(h) => h.window,
        RawWindowHandle::Xcb(h) => h.window.get().into(),
        _ => return Err("Embedded Chromium needs X11: start Carbon with GDK_BACKEND=x11 (Xwayland on Wayland desktops)".into()),
    };
    let _ = MAIN.set(parent);
    Ok(parent)
}

/// Chromium requests the root visual with its parent's colormap. GTK's
/// visual can differ, so create under an unmapped root-visual window first.
pub(super) fn child_window_info() -> Result<WindowInfo, String> {
    main_xid()?;
    let d = display();
    if d.is_null() {
        return Err("cannot connect to X11 display".into());
    }
    static HOST: OnceLock<c_ulong> = OnceLock::new();
    let parent = *HOST.get_or_init(|| unsafe {
        let xid = XCreateSimpleWindow(d, XDefaultRootWindow(d), 0, 0, 800, 600, 0, 0, 0);
        XSync(d, 0);
        xid
    });
    let bounds = Rect {
        x: -20000,
        y: 0,
        width: 800,
        height: 600,
    };
    Ok(WindowInfo {
        runtime_style: RuntimeStyle::ALLOY,
        ..Default::default()
    }
    .set_as_child(parent, &bounds))
}

/// Once created, the Chromium window keeps its own colormap under GTK.
pub(super) fn attach(view: usize) {
    if view == 0 {
        return;
    }
    if let Ok(parent) = main_xid() {
        let d = display();
        unsafe {
            XReparentWindow(d, view as _, parent, -20000, 0);
            XSync(d, 0);
        }
    }
}

fn scale() -> f64 {
    APP.get()
        .and_then(|a| a.get_webview_window("main"))
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0)
}

#[path = "linux_geometry.rs"]
mod coordinates;

/// Keeps covered tabs mapped offscreen so CDP input and captures still work.
pub(super) fn apply_layout() {
    let shown = shown_tab();
    if let Some(id) = shown {
        touch(id);
        wake(id);
    }
    let layout = LAYOUT.lock().unwrap().as_ref().map(|(_, l)| l.clone());
    let views: Vec<_> = TABS
        .lock()
        .unwrap()
        .iter()
        .filter(|t| t.view != 0)
        .map(|t| (t.id, t.view))
        .collect();
    let d = display();
    if d.is_null() {
        return;
    }
    for (id, view) in views {
        let show = shown == Some(id) && !automation::covered(id);
        let parked = automation::parked(id);
        unsafe {
            if show {
                if let Some(l) = &layout {
                    let (x, y, w, h) = coordinates::geometry(l.x, l.y, l.width, l.height, scale());
                    XMoveResizeWindow(d, view as _, x, y, w, h);
                    clip(d, view, l, scale(), w, h);
                    XMapWindow(d, view as _);
                }
            } else if let Some((w, h)) = parked {
                XShapeCombineMask(d, view as _, 0, 0, 0, 0, 0);
                XMoveResizeWindow(d, view as _, -20000, 0, w.max(1) as _, h.max(1) as _);
                XMapWindow(d, view as _);
            } else {
                if browser_holds_focus(&session_of(id).unwrap_or_default()) {
                    if let Some(window) = APP.get().and_then(|a| a.get_webview_window("main")) {
                        let _ = window.set_focus();
                    }
                }
                XUnmapWindow(d, view as _);
            }
        }
    }
    unsafe {
        XFlush(d);
    }
}

pub(super) fn browser_holds_focus(session: &str) -> bool {
    let d = display();
    if d.is_null() {
        return false;
    }
    let mut focus = 0;
    let mut revert = 0;
    unsafe {
        XGetInputFocus(d, &mut focus, &mut revert);
    }
    let views: Vec<_> = TABS
        .lock()
        .unwrap()
        .iter()
        .filter(|t| t.session == session)
        .map(|t| t.view as c_ulong)
        .collect();
    // Chromium focuses a descendant of the browser host, rather than the host XID.
    for _ in 0..64 {
        if views.contains(&focus) {
            return true;
        }
        if focus <= 1 {
            break;
        }
        let mut root = 0;
        let mut parent = 0;
        let mut children = std::ptr::null_mut();
        let mut count = 0;
        let ok = unsafe { XQueryTree(d, focus, &mut root, &mut parent, &mut children, &mut count) };
        if !children.is_null() {
            unsafe {
                XFree(children.cast());
            }
        }
        if ok == 0 || parent == focus || parent == root {
            break;
        }
        focus = parent;
    }
    false
}

/// Maps an offscreen widget before CDP sends input to it.
pub(super) fn reveal(id: i32) {
    let view = TABS
        .lock()
        .unwrap()
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.view)
        .unwrap_or(0);
    let d = display();
    if view == 0 || d.is_null() {
        return;
    }
    if shown_tab() == Some(id) {
        return;
    }
    unsafe {
        XMoveResizeWindow(d, view as _, -20000, 0, 800, 600);
        XShapeCombineMask(d, view as _, 0, 0, 0, 0, 0);
        XMapWindow(d, view as _);
        XFlush(d);
    }
}
