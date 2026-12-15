//! Embedded Chromium: CEF browsers hosted as native views inside the main
//! window, one set of tabs per session.
//!
//! Platform hosts load CEF and attach its native child view to Tauri's window.
//! The shared pump runs CEF work on the main thread while Tao owns the loop.
//!
//! **One native view is ever visible: the presented session's active tab.**
//! The frontend says which session is presented and where (`browser_layout`),
//! from whichever pane is on screen — the Browser tab or the right panel's
//! Live slot — and every other tab's view is hidden. A tab is a CEF browser
//! under an id Carbon mints, carried on its client, so the id outlives the
//! browser: a discarded tab (`sweep`) is a browser closed and made again. A
//! session's tabs share one `RequestContext` with its own cache path, so
//! cookies are the session's and survive a discard.

// Glob import on purpose: the `wrap_*!` macros name the `Impl*`/`Wrap*`
// traits unqualified, so this is the one place a glob is load-bearing.
use cef::args::Args;
use cef::*;
#[cfg(target_os = "macos")]
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObjectProtocol, Sel};
#[cfg(target_os = "macos")]
use objc2::{msg_send, sel};
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSApplication, NSEvent, NSView};
#[cfg(target_os = "macos")]
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows_loader.rs"]
mod windows_loader;
#[cfg(windows)]
use platform::{apply_layout, browser_holds_focus, child_window_info, paths, reveal, start};

#[path = "../browser/automation.rs"]
pub mod automation;
#[path = "history.rs"]
mod history;
#[path = "annotate.rs"]
mod annotate;
#[path = "downloads.rs"]
mod downloads;

#[cfg(target_os = "macos")]
const HELPER: &str = "Carbon Helper.app/Contents/MacOS/Carbon Helper";

static APP: OnceLock<AppHandle> = OnceLock::new();
/// Never held across a call into CEF. Every `ImplBrowser`/`ImplFrame` call
/// can fire a handler synchronously — `load_url` fires
/// `on_loading_state_change` before it returns — and that handler takes this
/// lock. Clone what the call needs out, drop the guard, then call.
static TABS: Mutex<Vec<Tab>> = Mutex::new(Vec::new());
/// Session → its active tab id.
static ACTIVE: Mutex<Option<HashMap<String, i32>>> = Mutex::new(None);
static CONTEXTS: Mutex<Option<HashMap<String, RequestContext>>> = Mutex::new(None);
/// Sessions settled or deleted while their browsers were still closing, so
/// the last close removes the profile again (`purge_later`).
static PURGING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// Sessions whose `purge_later` has not fired yet, by the token of the
/// newest one, so an older timer cannot spend a newer purge's turn early.
static PURGE_DUE: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());
static PURGE_TOKEN: AtomicU64 = AtomicU64::new(0);
/// Long enough for Chromium's closing writes to land.
const PURGE_AFTER: Duration = Duration::from_secs(5);
/// Which session is on screen and where. `None` shows nothing.
static LAYOUT: Mutex<Option<(String, Layout)>> = Mutex::new(None);
/// Tab ids. Not CEF's `identifier()`, which a woken tab would come back
/// under a new one of, renaming it under the strip and `carbon browser tab`.
static NEXT_TAB: AtomicI32 = AtomicI32::new(1);

/// A tab not seen for this long gives its renderer back. Measured: one tab
/// on a page failing against a dead server reached 5.7GB in 20h.
const DISCARD_AFTER: Duration = Duration::from_secs(30 * 60);
const SWEEP_EVERY: Duration = Duration::from_secs(60);

/// The tabs shown most recently, newest first. Their views are parked
/// off-screen rather than hidden, because a hidden view drops its painted
/// frame and draws white until Chromium paints again — the flash on every tab
/// switch. Parked, the frame is still there and coming back is a move.
/// Capped, since a parked tab keeps running as if on screen.
static WARM: Mutex<VecDeque<i32>> = Mutex::new(VecDeque::new());
const WARM_TABS: usize = 4;

struct Tab {
    id: i32,
    session: String,
    /// `None` while discarded, or while a woken one is being made.
    browser: Option<Browser>,
    /// Keeps `carbon browser`'s DevTools observer attached for the tab's life.
    _devtools: Option<Registration>,
    /// The native view CEF created, as a pointer or HWND. Main thread only.
    view: usize,
    url: String,
    title: String,
    favicon: String,
    /// The colour at the top of the page, as `rgb(r, g, b)`, so the URL row
    /// can wear it. Kept across a navigation until the next page reports.
    background: Option<String>,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    /// The main frame's last load failure, cleared when a new load starts.
    error: Option<String>,
    /// Last drawn on screen or acted on by `carbon browser`.
    seen: Instant,
    /// Set by `sweep` before the close, cleared by `wake`. `on_before_close`
    /// reads it to keep the entry rather than drop it.
    discarded: bool,
    /// The tab whose `window.open` made this one. Neither half of a live
    /// pair is discarded: the popup posts back through `window.opener`.
    opener: Option<i32>,
    /// Woken and not yet finished loading, so a verb waits for the page
    /// even when the pane started the wake.
    waking: bool,
    /// Closed by the reader or the session going. A close landing while the
    /// tab is mid-discard or mid-wake has no browser to act on, so the
    /// callbacks read this instead: `on_before_close` drops the entry rather
    /// than keep a ghost, and `on_after_created` closes what it was handed.
    closing: bool,
}

#[derive(Clone)]
struct Layout {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    hole: Option<Hole>,
    cuts: Vec<Cut>,
}

/// A surface open over the page from outside the pane — the usage card off
/// the rail, a notice card. Cut away like the composer, so the page stays
/// live rather than freezing behind a still under a modal lock.
#[derive(Clone, Copy, Deserialize)]
pub struct Cut {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
}

/// What floats over the page — the session's composer card — in the same
/// window points as the layout. The page is cut away there and lets the
/// pointer through, since a native view draws over every DOM element.
#[derive(Clone, Copy, Deserialize)]
pub struct Hole {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    orb: Option<OrbHole>,
}

#[derive(Clone, Copy, Deserialize)]
struct OrbHole {
    x: f64,
    y: f64,
    diameter: f64,
}

/// One tab as the frontend sees it.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    #[serde(skip)]
    pub busy: bool,
    pub id: i32,
    pub url: String,
    pub title: String,
    pub favicon: String,
    pub loading: bool,
    pub active: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub error: Option<String>,
    pub discarded: bool,
    pub background: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TabsEvent {
    session_id: String,
    tabs: Vec<TabInfo>,
}

// --- Setup -----------------------------------------------------------------

/// Where the helpers and the framework live. The helpers ship in the bundle's
/// `Contents/Frameworks`, or in the dev layout `scripts/cef-dev-bundle.sh`
/// assembles beside the debug binary. Both load the verified download
/// because the SDK framework lacks H.264 even at the same CEF version.
struct Paths {
    framework: PathBuf,
    helpers: PathBuf,
    bundle: PathBuf,
}

#[cfg(target_os = "macos")]
fn paths() -> Option<Paths> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let dev = exe_dir.join("cef/Carbon.app");
    let bundle = if dev.join("Contents/Frameworks").is_dir() {
        dev
    } else {
        exe_dir.join("../..").canonicalize().ok()?
    };
    let helpers = bundle.join("Contents/Frameworks");
    let framework = crate::chromium::installed_framework()?;
    Some(Paths { framework, helpers, bundle })
}

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod linux;

#[cfg(target_os = "linux")]
use linux::{apply_layout, browser_holds_focus, child_window_info, reveal};

#[cfg(target_os = "linux")]
fn paths() -> Option<Paths> {
    let exe = std::env::current_exe().ok()?;
    let root = std::env::var_os("CARBON_CEF_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| exe.parent().unwrap().join("../lib/carbon/cef"));
    let root = root.canonicalize().ok()?;
    root.join("libcef.so").is_file().then(|| Paths {
        framework: root.clone(),
        helpers: root.clone(),
        bundle: root,
    })
}

fn not_ready_reason() -> String {
    #[cfg(any(windows, target_os = "macos"))]
    return crate::chromium::not_ready_reason();
    #[cfg(target_os = "linux")]
    return "Chromium runtime missing; install Carbon's CEF runtime or set CARBON_CEF_DIR".into();
}

/// A dev build's profile root is in its own home, as its socket is:
/// Chromium holds a singleton lock on the root, so a dev build sharing the
/// release app's, or another worktree's, would fail to initialize and exit
/// the process.
fn browser_dir() -> PathBuf {
    match crate::store::home_override().filter(|_| tauri::is_dev()) {
        Some(home) => home.join("browser"),
        None => std::env::home_dir().unwrap_or_default().join(".carbon/browser"),
    }
}

/// Call once from Tauri's `setup`. Chromium itself is not started here: it
/// is several processes and a few hundred megabytes, so it waits for the
/// first tab (`ensure_started`) and a reader who never opens one pays nothing.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    #[cfg(any(windows, target_os = "macos"))]
    crate::chromium::start(app.clone());
}

static STARTED: Mutex<Option<bool>> = Mutex::new(None);

/// Loads the framework and initializes CEF, once. Main thread. `false` means
/// it could not, and every later call answers the same without retrying —
/// CEF cannot be initialized twice in one process, failed or not.
fn ensure_started() -> bool {
    let mut started = STARTED.lock().unwrap();
    if let Some(ok) = *started {
        return ok;
    }
    // A missing framework is the one outcome not remembered: Remove can take
    // it between a caller's preflight and here, and a download can put it
    // back, so that is "not yet" rather than "never".
    let outcome = start();
    if outcome.is_some() {
        *started = outcome;
    }
    outcome.unwrap_or(false)
}

#[cfg(unix)]
fn start() -> Option<bool> {
    #[cfg(target_os = "macos")]
    let Some(app) = APP.get() else { return Some(false) };
    #[cfg(target_os = "linux")]
    if linux::main_xid().is_err() { return Some(false); }
    // Held from finding the framework to loading it, so `chromium::remove`
    // cannot take it off disk in between and leave this process's one
    // chance at starting CEF spent on a path that is no longer there.
    #[cfg(target_os = "macos")]
    let mut loaded = crate::chromium::load_guard();
    let Some(paths) = paths() else {
        eprintln!("cef: no Chromium framework on disk yet");
        return None;
    };
    let framework = paths.framework;
    #[cfg(target_os = "macos")]
    {
        let library = framework.join("Chromium Embedded Framework");
        let c_path = std::ffi::CString::new(library.as_os_str().as_encoded_bytes()).expect("path");
        if cef::load_library(Some(unsafe { &*c_path.as_ptr() })) != 1 {
            eprintln!("cef: could not load {}", library.display());
            return Some(false);
        }
        *loaded = true;
        drop(loaded);
    }
    let _ = api_hash(cef::sys::CEF_API_VERSION_LAST, 0);

    let args = Args::new();
    // Returns -1 for the browser process; helpers are a separate binary, so
    // this process is never anything else.
    let ret = keeping_signal(libc::SIGCHLD, || {
        execute_process(Some(args.as_main_args()), None::<&mut App>, std::ptr::null_mut())
    });
    if ret >= 0 {
        eprintln!("cef: execute_process answered {ret} in the browser process");
        return Some(false);
    }

    #[cfg(target_os = "macos")]
    {
        let mtm = MainThreadMarker::new().expect("cef::start off the main thread");
        unsafe { patch_nsapp(&NSApplication::sharedApplication(mtm)) };
    }

    let settings = Settings {
        no_sandbox: i32::from(cfg!(target_os = "macos")),
        #[cfg(target_os = "macos")]
        external_message_pump: 1,
        #[cfg(target_os = "linux")]
        multi_threaded_message_loop: 1,
        #[cfg(target_os = "macos")]
        browser_subprocess_path: path_str(&paths.helpers.join(HELPER)),
        #[cfg(target_os = "linux")]
        browser_subprocess_path: path_str(&paths.helpers.join("carbon-helper")),
        #[cfg(target_os = "linux")]
        resources_dir_path: path_str(&framework),
        #[cfg(target_os = "linux")]
        locales_dir_path: path_str(&framework.join("locales")),
        #[cfg(target_os = "macos")]
        framework_dir_path: path_str(&framework),
        #[cfg(target_os = "macos")]
        main_bundle_path: path_str(&paths.bundle),
        // Every session's cache path must sit under this one; CEF refuses
        // otherwise.
        root_cache_path: path_str(&browser_dir()),
        cache_path: path_str(&browser_dir().join("default")),
        ..Default::default()
    };
    let mut cef_app = CarbonApp::new();
    let ok = keeping_signal(libc::SIGCHLD, || {
        initialize(Some(args.as_main_args()), Some(&settings), Some(&mut cef_app), std::ptr::null_mut()) == 1
    });
    if !ok {
        eprintln!("cef: initialize failed");
        return Some(false);
    }
    #[cfg(target_os = "macos")]
    start_pump(app.clone());
    #[cfg(target_os = "linux")]
    linux::READY.store(true, Ordering::Release);
    std::thread::Builder::new()
        .name("cef-sweep".into())
        .spawn(move || loop {
            std::thread::sleep(SWEEP_EVERY);
            let _ = on_main(sweep);
        })
        .expect("cef sweep thread");
    eprintln!("cef: initialized");
    Some(true)
}

fn path_str(path: &Path) -> CefString {
    CefString::from(path.to_string_lossy().as_ref())
}

#[cfg(unix)]
/// Chromium's browser-process init resets SIGCHLD to `SIG_DFL`, which wipes
/// the handler tokio reaps children through: every later `git` spawn then
/// waits forever, and `send_msg` holds the sessions lock across one, so one
/// tab opened made every session unsendable and unstoppable until restart.
/// Chromium clears the thread's signal mask in the same breath, so that is
/// put back too. A child exiting *during* `f` raised its signal into
/// `SIG_DFL`, where it was discarded — and its waiter may be the one holding
/// the sessions lock, so waiting for the next spawn's signal is not enough.
/// A synthetic one after the restore makes every tokio waiter re-check now.
fn keeping_signal<T>(signal: libc::c_int, f: impl FnOnce() -> T) -> T {
    let mut saved: libc::sigaction = unsafe { std::mem::zeroed() };
    let mut mask: libc::sigset_t = unsafe { std::mem::zeroed() };
    unsafe {
        libc::sigaction(signal, std::ptr::null(), &mut saved);
        libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut mask);
    }
    let out = f();
    unsafe {
        libc::sigaction(signal, &saved, std::ptr::null_mut());
        libc::pthread_sigmask(libc::SIG_SETMASK, &mask, std::ptr::null_mut());
        // `raise`, not `kill(getpid())`: it targets this thread and lands
        // before returning, where a process-directed one may go to another
        // thread later.
        libc::raise(signal);
    }
    out
}

#[cfg(all(test, unix))]
mod signal_tests {
    use super::keeping_signal;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static DELIVERED: AtomicUsize = AtomicUsize::new(0);

    extern "C" fn count(_: libc::c_int) {
        DELIVERED.fetch_add(1, Ordering::SeqCst);
    }

    fn action_of(signal: libc::c_int) -> libc::sigaction {
        let mut current: libc::sigaction = unsafe { std::mem::zeroed() };
        unsafe { libc::sigaction(signal, std::ptr::null(), &mut current) };
        current
    }

    fn blocked(signal: libc::c_int) -> bool {
        let mut mask: libc::sigset_t = unsafe { std::mem::zeroed() };
        unsafe { libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut mask) };
        unsafe { libc::sigismember(&mask, signal) == 1 }
    }

    /// SIGUSR2, not SIGCHLD: tests share one process, and a window on the
    /// real signal could strand a git test's child exiting at that moment.
    #[test]
    fn a_handler_reset_inside_is_put_back_and_kicked() {
        let before = action_of(libc::SIGUSR2);
        let mut ours: libc::sigaction = unsafe { std::mem::zeroed() };
        ours.sa_sigaction = count as extern "C" fn(libc::c_int) as libc::sighandler_t;
        unsafe { libc::sigaction(libc::SIGUSR2, &ours, std::ptr::null_mut()) };

        keeping_signal(libc::SIGUSR2, || {
            // What Chromium does: disposition to default, mask cleared. The
            // mask here goes the other way to prove it is restored, not
            // merely left empty.
            let dfl: libc::sigaction = unsafe { std::mem::zeroed() };
            let mut set: libc::sigset_t = unsafe { std::mem::zeroed() };
            unsafe {
                libc::sigaction(libc::SIGUSR2, &dfl, std::ptr::null_mut());
                libc::sigemptyset(&mut set);
                libc::sigaddset(&mut set, libc::SIGUSR2);
                libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
            }
            assert_eq!(action_of(libc::SIGUSR2).sa_sigaction, libc::SIG_DFL);
            assert!(blocked(libc::SIGUSR2));
        });

        assert_eq!(action_of(libc::SIGUSR2).sa_sigaction, ours.sa_sigaction);
        assert!(!blocked(libc::SIGUSR2));
        assert_eq!(DELIVERED.load(Ordering::SeqCst), 1, "the synthetic signal reached the restored handler");

        unsafe { libc::sigaction(libc::SIGUSR2, &before, std::ptr::null_mut()) };
    }
}

fn on_main(f: impl FnOnce() + Send + 'static) -> Result<(), String> {
    let app = APP.get().ok_or("Chromium is not available in this build")?;
    #[cfg(target_os = "linux")]
    if linux::READY.load(Ordering::Acquire) {
        return linux::on_ui(f);
    }
    app.run_on_main_thread(f).map_err(|e| e.to_string())
}

// --- NSApplication ---------------------------------------------------------

#[cfg(target_os = "macos")]
static HANDLING_SEND_EVENT: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
extern "C" fn is_handling_send_event(_this: &AnyObject, _sel: Sel) -> Bool {
    Bool::new(HANDLING_SEND_EVENT.load(Ordering::Relaxed))
}

#[cfg(target_os = "macos")]
extern "C" fn set_handling_send_event(_this: &AnyObject, _sel: Sel, value: Bool) {
    HANDLING_SEND_EVENT.store(value.as_bool(), Ordering::Relaxed);
}

/// The swapped-in `sendEvent:`. Marks the flag around the original, which is
/// reachable under the selector this was registered as before the swap.
#[cfg(target_os = "macos")]
extern "C" fn carbon_send_event(this: &AnyObject, _sel: Sel, event: &NSEvent) {
    let was = HANDLING_SEND_EVENT.swap(true, Ordering::Relaxed);
    let _: () = unsafe { msg_send![this, carbonSendEvent: event] };
    HANDLING_SEND_EVENT.store(was, Ordering::Relaxed);
}

/// Chromium calls `isHandlingSendEvent` / `setHandlingSendEvent:` on `NSApp`
/// and expects `sendEvent:` to keep that flag; cefsimple subclasses
/// `NSApplication` for it. Tao already subclassed it (`TaoApp`), and the
/// class is registered before anything here runs, so the methods are added
/// to that class at runtime and `sendEvent:` is swizzled to wrap Tao's.
#[cfg(target_os = "macos")]
unsafe fn patch_nsapp(app: &NSApplication) {
    use objc2::ffi::{
        class_addMethod, class_addProtocol, class_getInstanceMethod, method_exchangeImplementations,
        objc_getProtocol,
    };
    let cls: *const AnyClass = app.class();
    let cls = cls as *mut AnyClass;
    let add = |sel: Sel, imp: *const (), types: &std::ffi::CStr| {
        let imp: objc2::runtime::Imp = std::mem::transmute(imp);
        class_addMethod(cls, sel, imp, types.as_ptr());
    };
    add(sel!(isHandlingSendEvent), is_handling_send_event as *const (), c"B@:");
    add(sel!(setHandlingSendEvent:), set_handling_send_event as *const (), c"v@:B");
    add(sel!(carbonSendEvent:), carbon_send_event as *const (), c"v@:@");
    let original = class_getInstanceMethod(cls, sel!(sendEvent:));
    let ours = class_getInstanceMethod(cls, sel!(carbonSendEvent:));
    if !original.is_null() && !ours.is_null() {
        method_exchangeImplementations(original as *mut _, ours as *mut _);
    }
    for name in [c"CrAppProtocol", c"CrAppControlProtocol", c"CefAppProtocol"] {
        let proto = objc_getProtocol(name.as_ptr());
        if !proto.is_null() {
            class_addProtocol(cls, proto);
        }
    }
}

// --- Message pump ----------------------------------------------------------

static PUMP: OnceLock<mpsc::Sender<i64>> = OnceLock::new();

/// Browsers asked for and not yet handed back by `on_after_created`. Creating
/// one leaves work Chromium never asks for again — measured: without the
/// pump's safety net, not one tab opened — so the net runs while any is out.
/// Counted rather than timed, since a create under load has no upper bound.
static CREATING: AtomicUsize = AtomicUsize::new(0);

/// Counts a browser creation in, and wakes the pump in case it is asleep with
/// nothing alive.
fn creation_started() {
    CREATING.fetch_add(1, Ordering::SeqCst);
    if let Some(tx) = PUMP.get() {
        let _ = tx.send(0);
    }
}

/// Counts one out: handed back, or refused before it began.
fn creation_ended() {
    let _ = CREATING.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
}

/// CEF asks for work through `on_schedule_message_pump_work(delay)`. A thread
/// holds the latest request — each one replaces the last, as that callback's
/// contract says — and runs `do_message_loop_work` on the main thread when it
/// comes due.
///
/// While a browser is alive or being made it also runs one 33ms after the
/// last, which is cefclient's own safety net: a work call stops at its time
/// slice without asking again for what it left. With no browser nothing left
/// over is anything the reader could see, so the thread sleeps until CEF asks
/// — once every few seconds, measured idle. It used to tick at 30Hz from the
/// first tab to quit, tabs or none.
#[cfg(any(windows, target_os = "macos"))]
fn start_pump(app: AppHandle) {
    const NET: Duration = Duration::from_millis(33);
    let (tx, rx) = mpsc::channel::<i64>();
    let _ = PUMP.set(tx);
    std::thread::Builder::new()
        .name("cef-pump".into())
        .spawn(move || {
            let mut due: Option<Instant> = None;
            let mut ran = Instant::now();
            loop {
                let live = CREATING.load(Ordering::SeqCst) > 0
                    || TABS.lock().unwrap().iter().any(|t| t.browser.is_some());
                let net = live.then(|| ran + NET);
                let wake = match (due, net) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
                let asked = match wake {
                    Some(at) => rx.recv_timeout(at.saturating_duration_since(Instant::now())),
                    None => rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
                };
                match asked {
                    Ok(delay) => {
                        // A delayed request replaces the pending one; an
                        // immediate one runs now, before a later request can
                        // replace it — cefclient does the same.
                        due = (delay > 0).then(|| Instant::now() + Duration::from_millis(delay as u64));
                        if due.is_some() {
                            continue;
                        }
                    }
                    // The net firing first leaves a later request standing.
                    Err(mpsc::RecvTimeoutError::Timeout) => due = due.filter(|at| *at > Instant::now()),
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
                ran = Instant::now();
                let _ = app.run_on_main_thread(do_message_loop_work);
            }
        })
        .expect("cef pump thread");
}

wrap_app! {
    struct CarbonApp;

    impl App {
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(CarbonBrowserProcessHandler::new())
        }

        /// Dev builds are unsigned and rebuilt constantly, and macOS grants
        /// keychain access per code signature — so Chromium's cookie key in
        /// "Chromium Safe Storage" raised a password prompt on every launch.
        /// The mock keychain is what Chromium's own tests run with.
        ///
        /// Occluded windows are not backgrounded: Chromium stops painting a
        /// page whose window is covered, and a `carbon browser record` then
        /// records nothing — measured, zero frames with Carbon behind another
        /// app. Recording is done while the reader is elsewhere, so that is
        /// the case that matters. Only the presented tab is affected; the
        /// others are hidden views and stay throttled.
        fn on_before_command_line_processing(&self, process_type: Option<&CefString>, command_line: Option<&mut CommandLine>) {
            let is_browser = process_type.map(|p| p.to_string().is_empty()).unwrap_or(true);
            let Some(command_line) = command_line.filter(|_| is_browser) else { return };
            let enable_features = CefString::from("enable-features");
            let features = CefString::from(&command_line.switch_value(Some(&enable_features))).to_string();
            let features = if features.is_empty() {
                "WebMCP".to_owned()
            } else {
                format!("{features},WebMCP")
            };
            command_line.append_switch_with_value(Some(&enable_features), Some(&CefString::from(features.as_str())));
            command_line.append_switch(Some(&CefString::from("disable-backgrounding-occluded-windows")));
            // DirectComposition crashes the GPU process on some Windows hosts.
            #[cfg(windows)]
            command_line.append_switch(Some(&CefString::from("disable-direct-composition")));
            #[cfg(target_os = "linux")]
            command_line.append_switch_with_value(Some(&CefString::from("ozone-platform")), Some(&CefString::from("x11")));
            if cfg!(debug_assertions) {
                command_line.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
        }
    }
}

wrap_browser_process_handler! {
    struct CarbonBrowserProcessHandler;

    impl BrowserProcessHandler {
        fn on_before_child_process_launch(&self, command_line: Option<&mut CommandLine>) {
            #[cfg(windows)]
            if let (Some(line), Some(paths)) = (command_line, paths()) {
                line.append_switch_with_value(Some(&CefString::from("carbon-cef-dir")), Some(&path_str(&paths.framework)));
            }
            #[cfg(not(windows))]
            let _ = command_line;
        }

        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            if let Some(tx) = PUMP.get() {
                let _ = tx.send(delay_ms);
            }
        }
    }
}

// --- Tabs ------------------------------------------------------------------

fn reader_tab(session: &str) -> Option<i32> {
    active_id(session)
}

fn active_id(session: &str) -> Option<i32> {
    ACTIVE.lock().unwrap().as_ref()?.get(session).copied()
}

fn set_active(session: &str, id: Option<i32>) {
    let mut guard = ACTIVE.lock().unwrap();
    let map = guard.get_or_insert_with(HashMap::new);
    match id {
        Some(id) => {
            map.insert(session.to_string(), id);
        }
        None => {
            map.remove(session);
        }
    }
}

/// Sessions whose saved strip has been put back this run.
static RESTORED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Puts back the tabs a session had when the app last quit, as discarded
/// tabs: drawn in the strip, loaded only once shown (`apply_layout` wakes
/// the active one) or clicked. Once per session per run, and before anything
/// else lands in its strip, or the first save would write the saved one over.
fn restore(session: &str) {
    if !RESTORED.lock().unwrap().insert(session.to_string()) {
        return;
    }
    let Some(strip) = history::read_strip(session) else { return };
    let ids: Vec<i32> = {
        let mut tabs = TABS.lock().unwrap();
        strip
            .tabs
            .into_iter()
            .map(|saved| {
                let id = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
                tabs.push(Tab {
                    id,
                    session: session.to_string(),
                    browser: None,
                    _devtools: None,
                    view: 0,
                    url: saved.url,
                    title: saved.title,
                    favicon: saved.favicon,
                    background: None,
                    loading: false,
                    can_go_back: false,
                    can_go_forward: false,
                    error: None,
                    seen: Instant::now(),
                    discarded: true,
                    opener: None,
                    waking: false,
                    closing: false,
                });
                id
            })
            .collect()
    };
    if active_id(session).is_none() {
        set_active(session, strip.active.and_then(|i| ids.get(i)).or(ids.last()).copied());
    }
}

/// Queues the session's strip for disk. Tabs on their way out are left off,
/// so a settle writes an empty strip rather than the one it is closing.
fn remember(session: &str) {
    let active = active_id(session);
    let tabs = TABS.lock().unwrap();
    let mine: Vec<&Tab> = tabs.iter().filter(|t| t.session == session && !t.closing).collect();
    let strip = history::Strip {
        active: mine.iter().position(|t| Some(t.id) == active),
        tabs: mine
            .iter()
            .map(|t| history::SavedTab { url: t.url.clone(), title: t.title.clone(), favicon: t.favicon.clone() })
            .collect(),
    };
    drop(tabs);
    history::save_strip(session, strip);
}

/// Writes every strip and history list still waiting, for the quit.
pub fn save_now() {
    history::flush();
    downloads::shutdown();
}

fn tabs_of(session: &str) -> Vec<TabInfo> {
    restore(session);
    let active = active_id(session);
    TABS.lock()
        .unwrap()
        .iter()
        .filter(|t| t.session == session)
        .map(|t| TabInfo {
            busy: t.closing || t.loading || t.waking || (t.discarded && t.browser.is_some()),
            id: t.id,
            url: t.url.clone(),
            title: t.title.clone(),
            favicon: t.favicon.clone(),
            loading: t.loading,
            active: active == Some(t.id),
            can_go_back: t.can_go_back,
            can_go_forward: t.can_go_forward,
            error: t.error.clone(),
            discarded: t.discarded,
            background: t.background.clone(),
        })
        .collect()
}

/// Both pages must survive while a popup can still post a result to its opener.
fn popup_pairs(tabs: impl Iterator<Item = (i32, Option<i32>)>) -> HashSet<i32> {
    let by_id: HashMap<_, _> = tabs.collect();
    by_id.iter()
        .filter_map(|(&id, &opener)| Some((id, opener?)))
        .filter(|(_, opener)| by_id.contains_key(opener))
        .flat_map(|(id, opener)| [id, opener])
        .collect()
}

fn reusable_tabs(session: &str) -> Vec<TabInfo> {
    let mut tabs = tabs_of(session);
    let paired = popup_pairs(TABS.lock().unwrap().iter().filter(|t| t.session == session).map(|t| (t.id, t.opener)));
    tabs.retain(|t| !paired.contains(&t.id) && !annotate::active(t.id) && !downloads::active(t.id));
    tabs
}

/// Tells the frontend a session's tabs changed. Every change goes through
/// here, so the frontend holds no state the backend doesn't.
fn publish(session: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit(
            "browser_tabs",
            TabsEvent { session_id: session.to_string(), tabs: tabs_of(session) },
        );
    }
    remember(session);
}

fn session_of(id: i32) -> Option<String> {
    TABS.lock().unwrap().iter().find(|t| t.id == id).map(|t| t.session.clone())
}

/// The tab's session and the address it is on, for the history record. None
/// for a closing tab: its session's history was just forgotten, and a late
/// callback writing to it would load the old list straight back.
fn history_target(id: i32) -> Option<(String, String)> {
    TABS.lock().unwrap().iter().find(|t| t.id == id && !t.closing).map(|t| (t.session.clone(), t.url.clone()))
}

/// A handle to call CEF on, with the lock already released. None for a tab
/// being discarded, whose browser is on its way out.
fn browser_of(id: i32) -> Option<Browser> {
    TABS.lock().unwrap().iter().find(|t| t.id == id && !t.discarded).and_then(|t| t.browser.clone())
}

fn context_for(session: &str) -> Option<RequestContext> {
    let mut guard = CONTEXTS.lock().unwrap();
    let map = guard.get_or_insert_with(HashMap::new);
    if let Some(ctx) = map.get(session) {
        return Some(ctx.clone());
    }
    // A direct child of `root_cache_path`, not deeper: Chromium refuses a
    // profile at `sessions/<id>` ("Cannot create profile at path") and the
    // tab then silently lands in the shared default profile.
    let settings = RequestContextSettings {
        cache_path: path_str(&browser_dir().join(session)),
        persist_session_cookies: 1,
        ..Default::default()
    };
    let ctx = request_context_create_context(Some(&settings), None)?;
    PURGE_DUE.lock().unwrap().remove(session);
    map.insert(session.to_string(), ctx.clone());
    Some(ctx)
}

/// A tab's view: a child of the main window, hidden until `apply_layout`
/// decides it is the one on screen. Main thread.
#[cfg(target_os = "macos")]
fn child_window_info() -> Result<WindowInfo, String> {
    let app = APP.get().ok_or("Chromium is not available in this build")?;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let parent = window.ns_view().map_err(|e| e.to_string())?;
    let layout = LAYOUT.lock().unwrap().as_ref().map(|(_, l)| l.clone());
    let bounds = layout
        .map(|l| Rect { x: l.x as i32, y: l.y as i32, width: l.width as i32, height: l.height as i32 })
        .unwrap_or(Rect { x: 0, y: 0, width: 800, height: 600 });
    let mut info = WindowInfo::default().set_as_child(parent, &bounds);
    info.hidden = 1;
    Ok(info)
}

/// Creates a browser for `session`, as tab `tab` when waking a discarded
/// one. Its tab appears in `on_after_created`, which is where CEF hands the
/// browser back. Main thread.
fn create_tab(session: &str, url: &str, activate: bool, tab: Option<i32>) -> Result<i32, String> {
    // The saved tabs go first, so a new one lands after them as it would have.
    restore(session);
    // Before `ensure_started`, which remembers a failure for the life of the
    // process: a tab asked for mid-download must wait, not write CEF off.
    if paths().is_none() {
        return Err(not_ready_reason());
    }
    #[cfg(target_os = "linux")]
    crate::chromium::check_sandbox(&paths().ok_or_else(not_ready_reason)?.helpers)?;
    if !ensure_started() {
        // Not started and nothing remembered: the framework went missing under
        // us, and the reason is whatever `chromium` says now.
        if STARTED.lock().unwrap().is_none() {
            return Err(not_ready_reason());
        }
        return Err("Chromium could not start".into());
    }
    let info = child_window_info()?;
    let tab = tab.unwrap_or_else(|| NEXT_TAB.fetch_add(1, Ordering::SeqCst));
    let mut client = CarbonClient::new(session.to_string(), activate, tab, None, url.to_string());
    let mut context = context_for(session);
    creation_started();
    let ok = browser_host_create_browser(
        Some(&info),
        Some(&mut client),
        Some(&CefString::from(url)),
        Some(&BrowserSettings::default()),
        None,
        context.as_mut(),
    );
    if ok == 1 {
        Ok(tab)
    } else {
        creation_ended();
        Err("could not create the browser".into())
    }
}

/// The tab on screen: the presented session's active tab, while the pane
/// is visible. The only tab the reader counts as seeing.
fn shown_tab() -> Option<i32> {
    let presented = LAYOUT.lock().unwrap().clone();
    presented.filter(|(_, l)| l.visible).and_then(|(session, _)| active_id(&session))
}

/// Moves the presented session's active tab onto the frontend's rect and
/// hides every other tab's view, waking that tab first if it was discarded.
/// AppKit's y runs up from the bottom and the frontend's down from the top,
/// so the rect is flipped against the parent's height. Main thread only.
#[cfg(target_os = "macos")]
fn apply_layout() {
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
    for (id, view, browser) in views {
        let view: &NSView = unsafe { &*(view as *const NSView) };
        // A covered tab stays out of the pane even while active: it is laid
        // out at a shot's or recording's size, and the pane draws a still.
        let show = shown == Some(id) && !automation::covered(id);
        if show {
            if let (Some(layout), Some(parent)) = (layout.as_ref(), unsafe { view.superview() }) {
                let parent_height = parent.bounds().size.height;
                let frame = NSRect::new(
                    NSPoint::new(layout.x, parent_height - layout.y - layout.height),
                    NSSize::new(layout.width, layout.height),
                );
                view.setFrame(frame);
                cut_hole(view, layout, parent_height);
            }
            round_foot(view);
            if let Some(host) = browser.host() {
                host.notify_move_or_resize_started();
            }
        }
        let parked = if show { None } else { automation::parked(id) };
        if !show && !view.isHidden() {
            refocus_webview(view);
        }
        if let Some((w, h)) = parked {
            view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), NSSize::new(w as f64, h as f64)));
            view.setHidden(false);
        } else if !show && warm.contains(&id) {
            // At its own size, so coming back is a move and never a relayout.
            let size = view.frame().size;
            view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), size));
            view.setHidden(false);
        } else {
            view.setHidden(!show);
        }
    }
}

/// The page sits at the foot of a rounded sheet, and being a native view it
/// draws over the DOM's own corners, which no CSS clip reaches. Its layer
/// takes the sheet's radius on the two bottom corners; the top sits under the
/// URL row and stays square.
#[cfg(target_os = "macos")]
fn round_foot(view: &NSView) {
    /// `kCALayerMinXMinYCorner | kCALayerMaxXMinYCorner`: the bottom two,
    /// since an `NSView`'s layer has its origin at the bottom.
    const BOTTOM: usize = 1 | 2;
    view.setWantsLayer(true);
    unsafe {
        let layer: *mut AnyObject = msg_send![view, layer];
        if layer.is_null() {
            return;
        }
        let _: () = msg_send![layer, setCornerRadius: 8.0f64];
        let _: () = msg_send![layer, setMaskedCorners: BOTTOM];
        let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
    }
}

/// One shape cut out of the page, in its superview's coordinates.
#[derive(Clone, Copy)]
#[cfg(target_os = "macos")]
struct CutShape {
    rect: NSRect,
    radius: f64,
    round: bool,
}

#[cfg(target_os = "macos")]
struct HitArea {
    view: usize,
    shapes: Vec<CutShape>,
}

/// Only the shown tab is cut. These bounds are in its superview's coordinates.
#[cfg(target_os = "macos")]
static HOLE: Mutex<Option<HitArea>> = Mutex::new(None);

/// Cuts the composer, its orb and any popover out of the page, letting clicks
/// reach the webview under them while retaining the page's own corner rounding.
#[cfg(target_os = "macos")]
fn cut_hole(view: &NSView, layout: &Layout, parent_height: f64) {
    let view_ptr = view as *const NSView as usize;
    // AppKit's origin is the bottom left; the layout's is the top left.
    let in_parent = |x: f64, y: f64, width: f64, height: f64| {
        NSRect::new(NSPoint::new(x, parent_height - y - height), NSSize::new(width, height))
    };
    // Clipped to the page, so a card beside it cuts nothing.
    let on_page = |x: f64, y: f64, width: f64, height: f64| {
        x.max(layout.x) < (x + width).min(layout.x + layout.width)
            && y.max(layout.y) < (y + height).min(layout.y + layout.height)
    };
    let mut shapes = Vec::new();
    if let Some(h) = layout.hole {
        if on_page(h.x, h.y, h.width, h.height) {
            shapes.push(CutShape { rect: in_parent(h.x, h.y, h.width, h.height), radius: h.radius, round: false });
        }
        if let Some(orb) = h.orb.filter(|o| on_page(o.x, o.y, o.diameter, o.diameter)) {
            let rect = in_parent(orb.x, orb.y, orb.diameter, orb.diameter);
            shapes.push(CutShape { rect, radius: orb.diameter / 2.0, round: true });
        }
    }
    for c in layout.cuts.iter().filter(|c| on_page(c.x, c.y, c.width, c.height)) {
        shapes.push(CutShape { rect: in_parent(c.x, c.y, c.width, c.height), radius: c.radius, round: false });
    }
    view.setWantsLayer(true);
    if shapes.is_empty() {
        *HOLE.lock().unwrap() = None;
        unsafe {
            let layer: *mut AnyObject = msg_send![view, layer];
            if !layer.is_null() {
                let none: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![layer, setMask: none];
            }
        }
        return;
    }
    adopt_hole_class(view);
    *HOLE.lock().unwrap() = Some(HitArea { view: view_ptr, shapes: shapes.clone() });
    let bounds = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(layout.width, layout.height));
    let view_y = parent_height - layout.y - layout.height;
    let in_view = |rect: NSRect| {
        NSRect::new(NSPoint::new(rect.origin.x - layout.x, rect.origin.y - view_y), rect.size)
    };
    unsafe {
        let layer: *mut AnyObject = msg_send![view, layer];
        let Some(shape) = AnyClass::get(c"CAShapeLayer") else { return };
        if layer.is_null() {
            return;
        }
        let rule = objc2_foundation::NSString::from_str("even-odd");
        let make_mask = |cut: &CutShape| {
            let path = CGPathCreateMutable();
            CGPathAddRect(path, std::ptr::null(), bounds);
            let r = cut.radius.min(cut.rect.size.width / 2.0).min(cut.rect.size.height / 2.0);
            CGPathAddRoundedRect(path, std::ptr::null(), in_view(cut.rect), r, r);
            let mask: *mut AnyObject = msg_send![shape, layer];
            let _: () = msg_send![mask, setFrame: bounds];
            let _: () = msg_send![mask, setPath: CgPath(path)];
            let _: () = msg_send![mask, setFillRule: &*rule];
            CGPathRelease(path);
            mask
        };
        // Each shape masks the one before rather than joining its path: two
        // even-odd shapes in one path would fill where they overlap.
        let masks: Vec<*mut AnyObject> = shapes.iter().map(make_mask).collect();
        for pair in masks.windows(2) {
            let _: () = msg_send![pair[0], setMask: pair[1]];
        }
        let _: () = msg_send![layer, setMask: masks[0]];
    }
}

#[repr(transparent)]
#[cfg(target_os = "macos")]
struct CgPath(*mut std::ffi::c_void);

#[cfg(target_os = "macos")]
unsafe impl objc2::Encode for CgPath {
    const ENCODING: objc2::Encoding = objc2::Encoding::Pointer(&objc2::Encoding::Struct("CGPath", &[]));
}

#[link(name = "CoreGraphics", kind = "framework")]
#[cfg(target_os = "macos")]
extern "C" {
    fn CGPathCreateMutable() -> *mut std::ffi::c_void;
    fn CGPathAddRect(path: *mut std::ffi::c_void, m: *const std::ffi::c_void, rect: NSRect);
    fn CGPathAddRoundedRect(path: *mut std::ffi::c_void, m: *const std::ffi::c_void, rect: NSRect, w: f64, h: f64,
    );
    fn CGPathRelease(path: *mut std::ffi::c_void);
}

/// Subclasses made for `hole_hit_test`, keyed by the class they extend.
#[cfg(target_os = "macos")]
static HOLE_CLASSES: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());

/// Gives the view a subclass of its own class that answers `hitTest:` with
/// nothing inside the hole — what KVO does to an observed object. Done to
/// the instance rather than by swizzling the class, which could be one every
/// other view in the window shares.
#[cfg(target_os = "macos")]
fn adopt_hole_class(view: &NSView) {
    use objc2::ffi::{
        class_addMethod, objc_allocateClassPair, objc_registerClassPair, object_getClass, object_setClass,
    };
    unsafe {
        let obj = view as *const NSView as *mut AnyObject;
        let cls = object_getClass(obj) as usize;
        let mut known = HOLE_CLASSES.lock().unwrap();
        // Already ours, perhaps under a subclass someone else put on top since.
        if hole_base(&known, &*obj).is_some() {
            return;
        }
        let sub = match known.iter().find(|&&(base, _)| base == cls) {
            Some(&(_, sub)) => sub,
            None => {
                let base = cls as *const AnyClass;
                let name = format!("CarbonHole_{}\0", (*base).name().to_string_lossy());
                let made = objc_allocateClassPair(base, name.as_ptr().cast(), 0);
                if made.is_null() {
                    return;
                }
                let imp: objc2::runtime::Imp = std::mem::transmute(hole_hit_test as *const ());
                let types = format!("@@:{}\0", <NSPoint as objc2::Encode>::ENCODING);
                class_addMethod(made, sel!(hitTest:), imp, types.as_ptr().cast());
                objc_registerClassPair(made);
                known.push((cls, made as usize));
                made as usize
            }
        };
        object_setClass(obj, sub as *const AnyClass);
    }
}

/// `nil` inside the hole, so the window looks under this view and finds the
/// webview with the card in it; anything else is the page's own answer.
#[cfg(target_os = "macos")]
extern "C-unwind" fn hole_hit_test(this: &AnyObject, _sel: Sel, point: NSPoint) -> *mut AnyObject {
    let inside = HOLE.lock().unwrap().as_ref().is_some_and(|area| {
        area.view == this as *const AnyObject as usize
            && area.shapes.iter().any(|s| {
                let r = s.rect;
                if s.round {
                    let radius = r.size.width / 2.0;
                    (point.x - r.origin.x - radius).hypot(point.y - r.origin.y - radius) < radius
                } else {
                    point.x >= r.origin.x
                        && point.x < r.origin.x + r.size.width
                        && point.y >= r.origin.y
                        && point.y < r.origin.y + r.size.height
                }
            })
    });
    if inside {
        return std::ptr::null_mut();
    }
    let Some(base) = hole_base(&HOLE_CLASSES.lock().unwrap(), this) else { return std::ptr::null_mut() };
    unsafe { msg_send![super(this, base), hitTest: point] }
}

/// The class our subclass extends, found by walking up from the instance's
/// class. Not just its superclass: KVO isa-swizzles an observed view onto a
/// subclass of whatever it was, and a super call from there would land back
/// in `hole_hit_test` and recurse until the stack ran out.
#[cfg(target_os = "macos")]
fn hole_base(known: &[(usize, usize)], obj: &AnyObject) -> Option<&'static AnyClass> {
    let mut cls: &'static AnyClass = obj.class();
    loop {
        let at = cls as *const AnyClass as usize;
        if let Some(&(base, _)) = known.iter().find(|&&(_, sub)| sub == at) {
            return Some(unsafe { &*(base as *const AnyClass) });
        }
        cls = cls.superclass()?;
    }
}

/// Marks a tab seen now.
fn touch(id: i32) {
    if let Some(t) = TABS.lock().unwrap().iter_mut().find(|t| t.id == id) {
        t.seen = Instant::now();
    }
}

/// Whether a tab is discarded and waiting to be woken. False while one is
/// still closing, so nothing wakes a browser that has not gone yet.
fn is_ghost(id: i32) -> bool {
    TABS.lock().unwrap().iter().any(|t| t.id == id && t.discarded && t.browser.is_none())
}

/// Makes a discarded tab's browser again on the URL it was left at, under
/// the same id. Its history and page state are gone, as in Chrome. Main
/// thread; a no-op on any other tab.
fn wake(id: i32) {
    if is_ghost(id) {
        let _ = wake_at(id, None);
    }
}

/// Reuse the discarded slot without loading a stale URL before an explicit navigation.
fn wake_at(id: i32, destination: Option<&str>) -> Result<i32, String> {
    let (session, previous) = {
        let mut tabs = TABS.lock().unwrap();
        let t = tabs.iter_mut().find(|t| t.id == id && t.discarded && t.browser.is_none() && !t.closing)
            .ok_or("tab is not discarded")?;
        t.discarded = false;
        t.waking = true;
        t.loading = true;
        t.seen = Instant::now();
        (t.session.clone(), t.url.clone())
    };
    let url = destination.unwrap_or(&previous);
    let url = if url.is_empty() { "about:blank" } else { url };
    if let Err(e) = create_tab(&session, url, false, Some(id)) {
        update_tab(id, |t| {
            t.discarded = true;
            t.waking = false;
            t.loading = false;
            t.error = Some(e.clone());
        });
        return Err(e);
    }
    update_tab(id, |t| {
        t.url = url.to_string();
        t.error = None;
    });
    Ok(id)
}

/// Discards every tab not seen for `DISCARD_AFTER`: its browser is closed
/// and its entry kept, so the strip still draws it and opening it again
/// (`wake`) loads the URL afresh. CEF has no discard of its own — Chrome's
/// lives above the layer CEF exposes — so this is a close. Skipped: the tab
/// on screen, one still loading, one recording, picking, being driven or
/// mid-screenshot, and either half of a live popup pair. Main thread.
fn sweep() {
    if let Some(id) = shown_tab() {
        touch(id);
    }
    if automation::capturing() {
        return;
    }
    let candidates: Vec<(i32, String)> = {
        let tabs = TABS.lock().unwrap();
        let paired = popup_pairs(tabs.iter().map(|t| (t.id, t.opener)));
        tabs.iter()
            .filter(|t| t.browser.is_some() && !t.discarded && !t.loading && !t.closing)
            .filter(|t| t.seen.elapsed() >= DISCARD_AFTER)
            .filter(|t| !paired.contains(&t.id))
            .map(|t| (t.id, t.session.clone()))
            .collect()
    };
    let candidates: Vec<i32> = candidates
        .into_iter()
        .filter(|(id, session)| {
            !annotate::active(*id)
                && !downloads::active(*id)
                && automation::parked(*id).is_none()
                && !automation::driving(session)
        })
        .map(|(id, _)| id)
        .collect();
    let browsers: Vec<(i32, Browser)> = {
        let mut tabs = TABS.lock().unwrap();
        tabs.iter_mut()
            .filter(|t| candidates.contains(&t.id))
            .filter_map(|t| {
                t.discarded = true;
                Some((t.id, t.browser.clone()?))
            })
            .collect()
    };
    for (id, browser) in browsers {
        eprintln!("cef: discarding tab {id}, unseen for {}m", DISCARD_AFTER.as_secs() / 60);
        if let Some(host) = browser.host() {
            host.close_browser(1);
        }
    }
}

/// Hands focus back to the webview before a tab's view that holds it is
/// hidden. Hiding leaves the first responder inside the hidden view, and a
/// hidden widget drops every key — so ⌘E closed the panel and could not
/// reopen it until a click landed on the chat.
///
/// Only when the responder is inside *this* view: a `reveal`ed off-screen
/// tab being put back must not take focus off the presented page.
#[cfg(target_os = "macos")]
fn refocus_webview(from: &NSView) {
    let Some(window) = from.window() else { return };
    let holds = window
        .firstResponder()
        .and_then(|r| r.downcast_ref::<NSView>().map(|v| v.isDescendantOf(from)))
        .unwrap_or(false);
    if !holds {
        return;
    }
    let Some(parent) = (unsafe { from.superview() }) else { return };
    // By kind, not name: wry subclasses it as `WryWebView`.
    let Some(wk) = AnyClass::get(c"WKWebView") else { return };
    let subviews = parent.subviews();
    if let Some(webview) = subviews.iter().find(|v| v.isKindOfClass(wk)) {
        window.makeFirstResponder(Some(&**webview));
    }
}

/// Whether the first responder sits inside one of the session's tab views.
/// Main thread only.
#[cfg(target_os = "macos")]
fn browser_holds_focus(session: &str) -> bool {
    let views: Vec<usize> =
        TABS.lock().unwrap().iter().filter(|t| t.session == session && t.view != 0).map(|t| t.view).collect();
    views.into_iter().any(|view| {
        let view: &NSView = unsafe { &*(view as *const NSView) };
        view.window()
            .and_then(|w| w.firstResponder())
            .and_then(|r| r.downcast_ref::<NSView>().map(|v| v.isDescendantOf(view)))
            .unwrap_or(false)
    })
}

/// Unhides a tab's view off-screen, so Chromium treats it as visible and
/// delivers the input `carbon browser` dispatches: a hidden `NSView` marks the
/// widget hidden, and a hidden widget drops mouse and key events (measured:
/// a page listener saw nothing). `apply_layout` puts it back.
#[cfg(target_os = "macos")]
fn reveal(id: i32) {
    let view = TABS.lock().unwrap().iter().find(|t| t.id == id).map(|t| t.view).unwrap_or(0);
    if view == 0 {
        return;
    }
    let view: &NSView = unsafe { &*(view as *const NSView) };
    if !view.isHidden() {
        return;
    }
    let size = view.frame().size;
    let size = if size.width < 1.0 || size.height < 1.0 { NSSize::new(800.0, 600.0) } else { size };
    view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), size));
    view.setHidden(false);
}

wrap_client! {
    struct CarbonClient {
        session: String,
        activate: bool,
        tab: i32,
        opener: Option<i32>,
        url: String,
    }

    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(CarbonLifeSpan::new(self.session.clone(), self.activate, self.tab, self.opener, self.url.clone()))
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(CarbonDisplay::new(self.tab))
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            Some(CarbonLoad::new(self.tab))
        }
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(CarbonKeyboard::new())
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(downloads::CarbonDownload::new(self.session.clone(), self.tab))
        }
        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(CarbonFocus::new(self.session.clone()))
        }
    }
}

wrap_focus_handler! {
    struct CarbonFocus {
        session: String,
    }

    impl FocusHandler {
        /// A load `carbon browser` starts asks for focus, and granting it took
        /// the reader's keys out of the composer — into a hidden view, where
        /// they went nowhere. Navigation alone: the reader picking a tab asks
        /// as `SYSTEM`, and a load the page starts itself asks nothing
        /// (measured: a link click and `back` never reach here).
        fn on_set_focus(&self, _browser: Option<&mut Browser>, source: FocusSource) -> ::std::os::raw::c_int {
            (source == FocusSource::NAVIGATION && automation::driving(&self.session)) as ::std::os::raw::c_int
        }
    }
}

wrap_life_span_handler! {
    struct CarbonLifeSpan {
        session: String,
        activate: bool,
        tab: i32,
        opener: Option<i32>,
        // What was asked for, drawn until the page commits: the main frame
        // answers empty until then, so the URL bar sat blank for the load.
        url: String,
    }

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser.cloned() else { return };
            let id = self.tab;
            #[cfg(windows)]
            let view = platform::view_of(&browser);
            #[cfg(unix)]
            let view = browser.host().map(|h| h.window_handle() as usize).unwrap_or(0);
            #[cfg(target_os = "linux")]
            linux::attach(view);
            let devtools = observe(&browser, id);
            // A woken tab already has its entry, and keeps its title and
            // favicon until the page says otherwise. Filled in place, never
            // pushed beside it, and `on_before_close` removes only the
            // browser instance it holds.
            let mut tabs = TABS.lock().unwrap();
            let doomed = match tabs.iter_mut().find(|t| t.id == id) {
                Some(slot) => {
                    slot.browser = Some(browser.clone());
                    slot._devtools = devtools;
                    slot.view = view;
                    slot.discarded = false;
                    slot.closing.then_some(browser)
                }
                None => {
                    let url = browser
                        .main_frame()
                        .map(|f| CefString::from(&f.url()).to_string())
                        .filter(|u| !u.is_empty())
                        .unwrap_or_else(|| self.url.clone());
                    tabs.push(Tab {
                        id,
                        session: self.session.clone(),
                        browser: Some(browser),
                        _devtools: devtools,
                        view,
                        url,
                        title: String::new(),
                        favicon: String::new(),
                        background: None,
                        loading: true,
                        can_go_back: false,
                        can_go_forward: false,
                        error: None,
                        seen: Instant::now(),
                        discarded: false,
                        opener: self.opener,
                        waking: false,
                        closing: false,
                    });
                    None
                }
            };
            drop(tabs);
            // After the tab is in `TABS`, so the pump's net never lapses between.
            creation_ended();
            // Closed while it was being woken.
            if let Some(host) = doomed.and_then(|b| b.host()) {
                host.close_browser(1);
                return;
            }
            if self.activate || active_id(&self.session).is_none() {
                set_active(&self.session, Some(id));
            }
            apply_layout();
            publish(&self.session);
        }

        /// A `target=_blank` link or `window.open`: a new tab in the same
        /// session rather than the top-level window CEF would make. The
        /// popup itself is left to CEF — its window info and client are
        /// rewritten to ours and `0` returned — so `window.open` answers a
        /// real window with an opener, which OAuth and payment flows post
        /// back through. Making an unrelated tab here instead returned
        /// `null` to the page.
        fn on_before_popup(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: ::std::os::raw::c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            _target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
            _popup_features: Option<&PopupFeatures>,
            window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            let (Some(window_info), Some(client)) = (window_info, client) else { return 1 };
            let Ok(info) = child_window_info() else { return 1 };
            *window_info = info;
            let tab = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
            let url = target_url.map(CefString::to_string).unwrap_or_default();
            *client = Some(CarbonClient::new(self.session.clone(), true, tab, Some(self.tab), url));
            creation_started();
            0
        }

        /// Handled here. Left to CEF, a close on a child view is delivered
        /// to the window holding it — Carbon's main window — which raised the
        /// app's own quit prompt for every tab closed. Answering `1` alone is
        /// not enough either: CEF then waits for the view hierarchy to be
        /// torn down, so the tab's view is pulled out of the window here and
        /// `on_before_close` follows from that.
        fn do_close(&self, browser: Option<&mut Browser>) -> ::std::os::raw::c_int {
            #[cfg(windows)]
            return platform::close_view(self.tab, browser);
            #[cfg(unix)]
            let view = browser
                .and_then(|b| b.host())
                .map(|h| h.window_handle() as usize)
                .unwrap_or(0);
            #[cfg(target_os = "macos")]
            if let Some(view) = unsafe { objc2::rc::Retained::retain(view as *mut NSView) } {
                downloads::close_after_downloads(self.tab, move || {
                    // A removed responder leaves the window holding focus itself,
                    // where no chord reaches the document or Chromium until a click.
                    refocus_webview(&view);
                    view.removeFromSuperview();
                });
            }
            #[cfg(target_os = "linux")]
            { let _ = view; return 0; }
            #[cfg(target_os = "macos")]
            1
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            let Some(mut closing) = browser.cloned() else { return };
            let id = self.tab;
            // Only the instance on record leaves; a browser closing late must
            // not take its successor's entry. Compared with the lock
            // released, since `is_same` is a call into CEF.
            let stored = TABS.lock().unwrap().iter().find(|t| t.id == id).and_then(|t| t.browser.clone());
            let Some(stored) = stored else { return };
            if stored.is_same(Some(&mut closing)) == 0 {
                return;
            }
            downloads::close_tab(id);
            automation::forget(id);
            let session = self.session.clone();
            // A discarded tab keeps its entry; only the browser goes.
            let ghost = {
                let mut tabs = TABS.lock().unwrap();
                match tabs.iter_mut().find(|t| t.id == id && t.discarded && !t.closing) {
                    Some(t) => {
                        t.browser = None;
                        t._devtools = None;
                        t.view = 0;
                        t.loading = false;
                        true
                    }
                    None => false,
                }
            };
            if ghost {
                settle(&session);
            } else {
                remove_tab(&session, id);
            }
        }
    }
}

/// Takes a tab's entry out, for a close. The active tab passes to the last
/// one left.
fn remove_tab(session: &str, id: i32) {
    annotate::forget(id, session);
    let remaining = {
        let mut tabs = TABS.lock().unwrap();
        tabs.retain(|t| t.id != id);
        tabs.iter().rev().find(|t| t.session == session).map(|t| t.id)
    };
    if active_id(session) == Some(id) {
        set_active(session, remaining);
    }
    settle(session);
}

/// After a tab's browser went: drops the session's profile once no tab of
/// it has a browser alive or coming, then redraws. The profile is what keeps
/// a closed session's memory around; the next tab makes a fresh one on the
/// same cache path, so cookies outlive it.
fn settle(session: &str) {
    let alive = TABS.lock().unwrap().iter().any(|t| t.session == session && (!t.discarded || t.browser.is_some()));
    if !alive {
        if let Some(map) = CONTEXTS.lock().unwrap().as_mut() {
            map.remove(session);
        }
        if PURGING.lock().unwrap().remove(session) {
            purge_later(session.to_string());
        }
    }
    apply_layout();
    publish(session);
}

/// Removes a settled session's profile a second time, once its browsers are
/// gone. The server removes it at the settle, but Chromium writes into the
/// profile as its tabs close — measured: `Preferences`, `Cache` and the
/// network state came back at the old path — so a directory reappears with
/// the old site settings in it. Unless the session made a profile again
/// meanwhile (`context_for` takes it out of `PURGE_DUE`), which makes the
/// directory its new one — whether or not a tab of it is still open.
fn purge_later(session: String) {
    let token = PURGE_TOKEN.fetch_add(1, Ordering::Relaxed);
    PURGE_DUE.lock().unwrap().insert(session.clone(), token);
    let _ = std::thread::Builder::new().name("cef-purge".into()).spawn(move || {
        std::thread::sleep(PURGE_AFTER);
        let mut due = PURGE_DUE.lock().unwrap();
        if due.get(&session) == Some(&token) {
            due.remove(&session);
            drop(due);
            automation::delete_profile(&session);
        }
    });
}

fn update_tab(id: i32, f: impl FnOnce(&mut Tab)) {
    let session = {
        let mut tabs = TABS.lock().unwrap();
        let Some(tab) = tabs.iter_mut().find(|t| t.id == id) else { return };
        f(tab);
        tab.session.clone()
    };
    publish(&session);
}

/// The first entry of a list CEF lent a callback. Rebuilt from the `*mut` so
/// it is the crate's `BorrowedMut` shape, which iterates and frees nothing on
/// drop. `clone()` goes through `*const` into `Borrowed`, which copies the
/// zero-sized opaque struct and iterates as empty — every tab drew the globe.
fn first_string(list: &mut CefStringList) -> Option<String> {
    CefStringList::from(<*mut sys::_cef_string_list_t>::from(list)).into_iter().next()
}

#[cfg(test)]
mod string_list_tests {
    use super::*;

    /// Needs the framework loaded, found the way the build found it: `CEF_PATH`.
    #[cfg(unix)]
    fn load_framework() {
        #[cfg(target_os = "macos")]
        {
        use std::os::unix::ffi::OsStrExt;
        let dir = sys::get_cef_dir().expect("CEF not found").join(sys::FRAMEWORK_PATH);
        let path = std::ffi::CString::new(dir.canonicalize().unwrap().as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { sys::cef_load_library(path.as_ptr().cast()) }, 1);
        }
    }

    #[cfg(windows)]
    fn load_framework() {
        windows_loader::load(&sys::get_cef_dir().expect("CEF not found")).unwrap();
    }

    #[test]
    fn a_lent_list_reads_its_first_entry() {
        load_framework();
        let mut list = CefStringList::new();
        list.append("https://example.com/favicon.ico");
        list.append("https://example.com/icon.png");
        assert_eq!(first_string(&mut list).as_deref(), Some("https://example.com/favicon.ico"));
        // Still owned by `list`: the borrowed rebuild must not have freed it.
        assert_eq!(list.into_iter().count(), 2);
    }
}

wrap_display_handler! {
    struct CarbonDisplay {
        tab: i32,
    }

    impl DisplayHandler {
        fn on_address_change(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, url: Option<&CefString>) {
            if !frame.map(|f| f.is_main() != 0).unwrap_or(false) {
                return;
            }
            let url = url.map(CefString::to_string).unwrap_or_default();
            if let Some((session, _)) = history_target(self.tab) {
                history::visit(&session, &url);
            }
            update_tab(self.tab, |t| t.url = url);
        }
        fn on_title_change(&self, _browser: Option<&mut Browser>, title: Option<&CefString>) {
            let title = title.map(CefString::to_string).unwrap_or_default();
            if let Some((session, url)) = history_target(self.tab) {
                history::describe(&session, &url, Some(&title), None);
            }
            update_tab(self.tab, |t| t.title = title);
        }

        fn on_favicon_urlchange(&self, _browser: Option<&mut Browser>, icon_urls: Option<&mut CefStringList>) {
            let first = icon_urls.and_then(first_string).unwrap_or_default();
            if let Some((session, url)) = history_target(self.tab) {
                history::describe(&session, &url, None, Some(&first));
            }
            update_tab(self.tab, |t| t.favicon = first);
        }

        /// Ask's annotating reports through the console — the one channel
        /// from page script back to here that needs no binding of its own.
        /// Its lines are swallowed; everything else passes through.
        fn on_console_message(
            &self,
            _browser: Option<&mut Browser>,
            level: LogSeverity,
            message: Option<&CefString>,
            _source: Option<&CefString>,
            _line: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let text = message.map(CefString::to_string).unwrap_or_default();
            // Any page can log this too, and all it can do is colour its own
            // tab's URL row: three bytes, rebuilt here, never its own string.
            if let Some(rest) = text.strip_prefix(BG_PREFIX) {
                if let Ok([r, g, b]) = serde_json::from_str::<[u8; 3]>(rest) {
                    update_tab(self.tab, |t| t.background = Some(format!("rgb({r}, {g}, {b})")));
                }
                return 1;
            }
            let Some(rest) = text.strip_prefix(annotate::PREFIX) else {
                let error = sys::cef_log_severity_t::from(level) == sys::cef_log_severity_t::LOGSEVERITY_ERROR;
                automation::log(self.tab, error, text);
                return 0;
            };
            annotate::receive(self.tab, rest);
            1
        }
    }
}


const BG_PREFIX: &str = "__carbon_bg__";

/// Reports the colour under the top edge of the page: the first opaque
/// background walking up from the element there, else the canvas default.
/// A 1px canvas normalises whatever CSS colour syntax the page used to rgb.
///
/// Installed once per document and re-read whenever the page could have
/// changed it: the system scheme flipping (a site following the app's light
/// or dark) or a class or style landing on `<html>`/`<body>` (a site's own
/// theme toggle). Only a changed answer is logged.
const BG_JS: &str = r#"(() => {
  if (window.__carbonBg) return window.__carbonBg();
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const x = c.getContext("2d", { willReadFrequently: true });
  const rgb = (v) => {
    x.clearRect(0, 0, 1, 1);
    x.fillStyle = "rgba(0,0,0,0)";
    x.fillStyle = v;
    x.fillRect(0, 0, 1, 1);
    const d = x.getImageData(0, 0, 1, 1).data;
    return d[3] > 200 ? [d[0], d[1], d[2]] : null;
  };
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  let last = "";
  const report = () => {
    let found = null;
    for (let el = document.elementFromPoint(innerWidth / 2, 1); el && !found; el = el.parentElement)
      found = rgb(getComputedStyle(el).backgroundColor);
    const dark = scheme.matches && /dark/.test(getComputedStyle(document.documentElement).colorScheme);
    const next = JSON.stringify(found || (dark ? [18, 18, 18] : [255, 255, 255]));
    if (next === last) return;
    last = next;
    console.log("__carbon_bg__" + next);
  };
  // Pages restyle a beat after the signal, and often through a transition.
  let timer = 0;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(report, 300);
  };
  scheme.addEventListener("change", soon);
  const watch = new MutationObserver(soon);
  const opts = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode"] };
  watch.observe(document.documentElement, opts);
  if (document.body) watch.observe(document.body, opts);
  window.__carbonBg = report;
  report();
})();"#;

wrap_load_handler! {
    struct CarbonLoad {
        tab: i32,
    }

    impl LoadHandler {
        fn on_loading_state_change(&self, _browser: Option<&mut Browser>, is_loading: ::std::os::raw::c_int, can_go_back: ::std::os::raw::c_int, can_go_forward: ::std::os::raw::c_int) {
            update_tab(self.tab, |t| {
                t.loading = is_loading != 0;
                t.waking &= is_loading != 0;
                t.can_go_back = can_go_back != 0;
                t.can_go_forward = can_go_forward != 0;
                if is_loading != 0 {
                    t.error = None;
                }
            });
        }

        /// A new main-frame document: the page colour script goes in, and an
        /// annotating tab's script goes back in with what was saved. Judged
        /// on the frame and not on the loading state, which reports the
        /// whole browser, so an iframe loading changes nothing.
        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _http_status_code: ::std::os::raw::c_int) {
            let Some(frame) = frame.filter(|f| f.is_main() != 0) else { return };
            frame.execute_java_script(Some(&CefString::from(BG_JS)), None, 0);
            annotate::resume(self.tab);
        }

        /// Chromium draws its own error page; this only records the reason
        /// for the tab strip. An aborted load is a navigation away, not an
        /// error.
        fn on_load_error(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            error_code: Errorcode,
            error_text: Option<&CefString>,
            _failed_url: Option<&CefString>,
        ) {
            if !frame.map(|f| f.is_main() != 0).unwrap_or(false) {
                return;
            }
            if sys::cef_errorcode_t::from(error_code) == sys::cef_errorcode_t::ERR_ABORTED {
                return;
            }
            let text = error_text.map(CefString::to_string).unwrap_or_default();
            update_tab(self.tab, |t| t.error = Some(text));
        }
    }
}

/// Zoom on CEF's level scale, where 0 is 100% and a step is ×1.2.
fn zoom(browser: &Browser, action: &str) {
    let Some(host) = browser.host() else { return };
    let level = match action {
        "in" => (host.zoom_level() + 1.0).min(7.0),
        "out" => (host.zoom_level() - 1.0).max(-5.0),
        _ => 0.0,
    };
    host.set_zoom_level(level);
}

/// DevTools in its own window: the default `WindowInfo` is a top-level one.
#[cfg(windows)]
use platform::devtools_window_info;

#[cfg(unix)]
fn devtools_window_info() -> WindowInfo {
    WindowInfo::default()
}

fn open_devtools(browser: &Browser) {
    if let Some(host) = browser.host() {
        host.show_dev_tools(
            Some(&devtools_window_info()),
            None::<&mut Client>,
            Some(&BrowserSettings::default()),
            None,
        );
    }
}

/// ⌘-chords the page keeps and the app never sees: editing, find, the
/// location bar. Zoom, reload and DevTools are the browser's and handled
/// below, since CEF implements none of Chrome's accelerators itself.
const PAGE_CHORDS: &[char] = &['c', 'v', 'x', 'a', 'z', 'f', 'l'];

/// ⌘-chords the app takes before the page, as Chrome reserves its own: close
/// tab (⌘W), new tab (⌘T), reopen tab (⌘⇧T), new task (⌘N) and quit (⌘Q). A
/// page that swallowed these could trap the reader in it. Every other ⌘-chord
/// goes to the page first and reaches the app only if the page left it alone.
const APP_FIRST: &[(char, bool)] = &[('w', false), ('t', false), ('t', true), ('n', false), ('q', false)];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ForwardedKey {
    key: String,
    code: String,
    shift: bool,
    alt: bool,
    ctrl: bool,
    meta: bool,
}

/// A ⌘ key-down read off a CEF event; `None` for anything else.
struct Chord {
    ch: char,
    windows_key_code: i32,
    shift: bool,
    alt: bool,
    ctrl: bool,
}

impl Chord {
    fn read(event: &KeyEvent) -> Option<Chord> {
        let raw_down = sys::cef_key_event_type_t::from(event.type_)
            == sys::cef_key_event_type_t::KEYEVENT_RAWKEYDOWN;
        let primary = if cfg!(target_os = "macos") { 128 } else { 4 };
        if !raw_down || event.modifiers & primary == 0 {
            return None;
        }
        let vk = event.windows_key_code;
        let ch = match char::from_u32(event.unmodified_character as u32) {
            Some(c) if !c.is_control() => c.to_ascii_lowercase(),
            // A key sent over CDP (`carbon browser press`) carries no
            // character, only its virtual key code.
            _ if (0x41..=0x5A).contains(&vk) || (0x30..=0x39).contains(&vk) => {
                (vk as u8 as char).to_ascii_lowercase()
            }
            _ if cfg!(target_os = "windows") => match vk {
                0xBB => '=', 0xBD => '-', 0xDB => '[', 0xDD => ']',
                0xBC => ',', 0xBE => '.', 0xBF => '/',
                _ => '\0',
            },
            _ => '\0',
        };
        Some(Chord {
            ch,
            windows_key_code: event.windows_key_code,
            shift: event.modifiers & 2 != 0,
            ctrl: cfg!(target_os = "macos") && event.modifiers & 4 != 0,
            alt: event.modifiers & 8 != 0,
        })
    }

    fn plain(&self) -> bool {
        !self.shift && !self.alt && !self.ctrl
    }

    fn page_only(&self) -> bool {
        self.plain() && PAGE_CHORDS.contains(&self.ch)
    }

    fn app_first(&self) -> bool {
        !self.alt && !self.ctrl && APP_FIRST.contains(&(self.ch, self.shift))
    }

    /// Hand the chord to the webview, since with Chromium's view focused a key
    /// never reaches the document `useHotkey` listens on. False for a key the
    /// app has no name for, which is left to Chromium.
    fn forward(&self) -> bool {
        let ch = self.ch;
        let (key, code) = match self.windows_key_code {
                0x25 => ("ArrowLeft".into(), "ArrowLeft".into()),
                0x26 => ("ArrowUp".into(), "ArrowUp".into()),
                0x27 => ("ArrowRight".into(), "ArrowRight".into()),
                0x28 => ("ArrowDown".into(), "ArrowDown".into()),
                0x0D => ("Enter".into(), "Enter".into()),
                0x1B => ("Escape".into(), "Escape".into()),
                _ if ch.is_ascii_alphabetic() => (ch.to_string(), format!("Key{}", ch.to_ascii_uppercase())),
                _ if ch.is_ascii_digit() => (ch.to_string(), format!("Digit{ch}")),
                _ => {
                    let code = match ch {
                        '[' | '{' => "BracketLeft",
                        ']' | '}' => "BracketRight",
                        ',' => "Comma",
                        '.' => "Period",
                    '/' => "Slash",
                    _ => return false,
                };
                (ch.to_string(), code.into())
            }
        };
        if let Some(app) = APP.get() {
            let (shift, alt, ctrl) = (self.shift, self.alt, self.ctrl);
            let _ = app.emit("cef_key", ForwardedKey {
                key, code, shift, alt,
                ctrl: ctrl || !cfg!(target_os = "macos"),
                meta: cfg!(target_os = "macos"),
            });
        }
        true
    }
}

#[cfg(target_os = "macos")]
type NativeKeyEvent<'a> = *mut u8;
#[cfg(target_os = "windows")]
type NativeKeyEvent<'a> = Option<&'a mut sys::MSG>;
#[cfg(target_os = "linux")]
type NativeKeyEvent<'a> = Option<&'a mut sys::XEvent>;

#[cfg(test)]
mod keyboard_tests {
    use super::*;

    fn key(code: i32) -> KeyEvent {
        KeyEvent {
            type_: KeyEventType::RAWKEYDOWN,
            modifiers: if cfg!(target_os = "macos") { 128 } else { 4 },
            windows_key_code: code,
            ..Default::default()
        }
    }

    #[test]
    fn editing_stays_in_the_page_and_tab_close_reaches_the_app() {
        assert!(Chord::read(&key(0x43)).unwrap().page_only());
        assert!(Chord::read(&key(0x57)).unwrap().app_first());
        let mut plain = key(0x57);
        plain.modifiers = 0;
        assert!(Chord::read(&plain).is_none());
    }

    #[test]
    fn shifted_reopen_is_reserved_even_with_a_control_character() {
        let mut event = key(0x54);
        event.modifiers |= 2;
        event.unmodified_character = 20;
        assert!(Chord::read(&event).unwrap().app_first());
    }
}

wrap_keyboard_handler! {
    struct CarbonKeyboard;

    impl KeyboardHandler {
        fn on_pre_key_event(
            &self,
            browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: NativeKeyEvent<'_>,
            is_keyboard_shortcut: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            let Some(chord) = event.and_then(Chord::read) else { return 0 };
            if let Some(browser) = browser {
                let shift_only = chord.shift && !chord.alt && !chord.ctrl;
                let alt_only = chord.alt && !chord.shift && !chord.ctrl;
                match chord.ch {
                    '=' | '+' if chord.plain() => return { zoom(browser, "in"); 1 },
                    '-' if chord.plain() => return { zoom(browser, "out"); 1 },
                    '0' if chord.plain() => return { zoom(browser, "reset"); 1 },
                    'r' if chord.plain() => return { browser.reload(); 1 },
                    'r' if shift_only => return { browser.reload_ignore_cache(); 1 },
                    'i' if (!cfg!(windows) && alt_only) || (cfg!(target_os = "windows") && shift_only) => return { open_devtools(browser); 1 },
                    _ => {}
                }
            }
            if chord.page_only() {
                return 0;
            }
            if chord.app_first() {
                return chord.forward() as _;
            }
            // Marked a shortcut, the key goes to the page and comes back through
            // `on_key_event` only if the page did not take it; Chromium also
            // drops the char that follows, so the chord types nothing.
            if let Some(flag) = is_keyboard_shortcut {
                *flag = 1;
            }
            0
        }

        fn on_key_event(
            &self,
            _browser: Option<&mut Browser>,
            event: Option<&KeyEvent>,
            _os_event: NativeKeyEvent<'_>,
        ) -> ::std::os::raw::c_int {
            match event.and_then(Chord::read) {
                Some(chord) if !chord.page_only() => chord.forward() as _,
                _ => 0,
            }
        }
    }
}

#[cfg(test)]
mod chord_tests {
    use super::*;

    fn event(vk: i32, character: u16) -> KeyEvent {
        KeyEvent {
            type_: KeyEventType::RAWKEYDOWN,
            modifiers: if cfg!(target_os = "macos") { 128 } else { 4 },
            windows_key_code: vk,
            unmodified_character: character,
            ..Default::default()
        }
    }

    #[test]
    fn primary_shortcuts_work_without_characters() {
        let chord = Chord::read(&event(0x57, 0)).unwrap();
        assert_eq!(chord.ch, 'w');
        assert!(chord.plain());
        assert!(chord.app_first());
        let chord = Chord::read(&event(0x43, 3)).unwrap();
        assert_eq!(chord.ch, 'c');
        assert!(chord.page_only());
    }

    #[test]
    fn plain_keys_are_left_to_the_page() {
        let mut key = event(0x57, 0);
        key.modifiers = 0;
        assert!(Chord::read(&key).is_none());
    }
}

// --- What `carbon browser` reads ---------------------------------------------
//
// `automation.rs` reaches its tabs through these and nothing else; the
// headless backend answers the same names. See HEADLESS-PLAN.md.

wrap_dev_tools_message_observer! {
    struct CarbonDevTools {
        tab: i32,
    }

    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(
            &self,
            _browser: Option<&mut Browser>,
            message_id: ::std::os::raw::c_int,
            success: ::std::os::raw::c_int,
            result: Option<&[u8]>,
        ) {
            let value = result
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
                .unwrap_or(serde_json::Value::Null);
            let reply = if success != 0 {
                Ok(value)
            } else {
                Err(value
                    .get("message")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("the page refused the command")
                    .to_string())
            };
            automation::answer(self.tab, message_id, reply);
        }
    }
}

/// Attach the observer to a browser the moment it exists; the registration
/// lives on the tab and ends with it.
fn observe(browser: &Browser, tab: i32) -> Option<Registration> {
    browser
        .host()
        .and_then(|host| host.add_dev_tools_message_observer(Some(&mut CarbonDevTools::new(tab))))
}

/// CEF hands every browser its own DevTools channel; the reply comes back
/// through `CarbonDevTools`.
fn send_cdp(tab: i32, id: i32, message: serde_json::Value) -> Result<(), String> {
    let message = message.to_string();
    on_main(move || {
        let sent = browser_of(tab)
            .and_then(|b| b.host())
            .map(|host| host.send_dev_tools_message(Some(message.as_bytes())) == 1)
            .unwrap_or(false);
        if !sent {
            automation::answer(tab, id, Err("that tab is gone".into()));
        }
    })
}

fn tab_state(tab: i32) -> Option<(String, String, bool)> {
    TABS.lock()
        .unwrap()
        .iter()
        .find(|t| t.id == tab)
        .map(|t| (t.url.clone(), t.title.clone(), t.loading))
}

/// Wakes a discarded tab and waits for its page, so a verb aimed at it acts
/// on a live one. The wake is asked for again each round: a tab still
/// closing when the verb arrived is not a ghost yet, and `wake` skips it.
async fn awake(tab: i32) -> Result<(), String> {
    let waking = TABS.lock().unwrap().iter().any(|t| t.id == tab && t.waking);
    if browser_of(tab).is_some() && !waking {
        return Ok(());
    }
    let start = Instant::now();
    while browser_of(tab).is_none() {
        if session_of(tab).is_none() {
            return Err(format!("tab {tab} closed"));
        }
        if start.elapsed() > automation::LOAD_TIMEOUT {
            return Err("Chromium did not reopen the discarded tab".into());
        }
        if is_ghost(tab) {
            on_main(move || wake(tab))?;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    automation::wait_loaded(tab).await
}

async fn open_url(session: &str, url: String, target: automation::OpenTarget) -> Result<i32, String> {
    let id = load(session.to_string(), url, LoadTarget::Agent(target), target == automation::OpenTarget::New)?;
    // Another tab can arrive first if the reader opens one at the same time.
    let start = Instant::now();
    while session_of(id).is_none() {
        if start.elapsed() > automation::LOAD_TIMEOUT {
            return Err("Chromium did not open a tab".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Ok(id)
}

async fn nav(tab: i32, verb: &str) -> Result<(), String> {
    go(Some(tab), verb.to_string())
}

async fn close_tab(session: &str, id: i32) -> Result<(), String> {
    browser_close(session.to_string(), id)
}

async fn activate_tab(session: &str, id: i32) -> Result<(), String> {
    activate(session.to_string(), id, false)
}

/// Waited on, so a busy main thread cannot leave the zoom queued behind an
/// answer that already said it landed.
async fn set_zoom(tab: i32, percent: u32) -> Result<(), String> {
    let level = (percent as f64 / 100.0).ln() / 1.2f64.ln();
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(move || {
        let host = browser_of(tab).and_then(|b| b.host());
        if let Some(host) = &host {
            host.set_zoom_level(level);
        }
        let _ = tx.send(host.is_some());
    })?;
    if !rx.await.unwrap_or(false) {
        return Err("that tab is gone".into());
    }
    Ok(())
}

/// Brings a tab's view out of hiding for an input verb; see `reveal`.
async fn reveal_for_input(tab: i32) -> Result<(), String> {
    on_main(move || reveal(tab))?;
    // The renderer learns it is visible a frame later.
    tokio::time::sleep(Duration::from_millis(80)).await;
    Ok(())
}

fn relayout() -> Result<(), String> {
    on_main(apply_layout)
}

fn emit(event: &str, payload: serde_json::Value) {
    if let Some(app) = APP.get() {
        let _ = app.emit(event, payload);
    }
}

/// Cancels an in-progress transfer before its file is published to Downloads.
#[tauri::command]
pub fn browser_cancel_download(session_id: String, id: uuid::Uuid) -> Result<(), String> {
    downloads::cancel(session_id, id)
}

/// Lists local downloads across all browser profiles.
#[tauri::command]
pub async fn browser_downloads() -> Result<Vec<downloads::Entry>, String> {
    tauri::async_runtime::spawn_blocking(downloads::list)
        .await
        .map_err(|error| error.to_string())?
}

/// Runs a Finder or history action for a local download.
#[tauri::command]
pub async fn browser_download_action(app: AppHandle, action: downloads::Action) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || downloads::action(&app, action))
        .await
        .map_err(|error| error.to_string())?
}

/// The pane saying it has the page covered, so the reflow the capture needs
/// happens behind a still rather than on screen. Waited on rather than
/// guessed at: the cover is a page snapshot, an image decode and a layout
/// call, which is a few hundred milliseconds on a good day and not a number
/// worth hardcoding.
///
/// **An ack names the shot it is for, and a bare `Notify` was not enough.**
/// One shot can be acked twice — the pane answers at once when it has
/// nothing to cover, and the hide it asked for answers again when it lands
/// — so the extra notification sat as a stored permit and released the
/// *next* shot before its own still was painted, showing exactly the reflow
/// this hides. `SHUTTER_ACK` carries how far the pane has got, the `Notify`
/// only wakes the waiter to look, and a shot sleeps until the number
/// reaches its own. A late ack from a finished shot is then a number too
/// small to release anything.
static SHUTTER_READY: tokio::sync::Notify = tokio::sync::Notify::const_new();
/// The newest shot's number, minted per capture.
static SHUTTER_SHOT: AtomicU64 = AtomicU64::new(0);
/// The newest shot the pane has answered for. Monotonic, so a repeated ack
/// for one shot is the same answer twice rather than a second one.
static SHUTTER_ACK: AtomicU64 = AtomicU64::new(0);
/// True from the shutter opening until the override goes on — the window in
/// which the page still reads the way the reader sees it, and the one thing
/// that lets the pane's cover picture past `CAPTURING`.
static SHUTTER_OPEN: AtomicBool = AtomicBool::new(false);
/// How long to wait for that. A pane with no browser on screen answers at
/// once; this is for one that never answers at all, where giving up and
/// shooting anyway is exactly what the verb did before it covered anything.
const SHUTTER: Duration = Duration::from_millis(700);

/// Opens the pane's shutter over `tab` and waits until the page is covered,
/// answering the shot's number. Only that tab is covered: the reader's other
/// tabs stay live.
async fn cover(session: &str, tab: i32) -> u64 {
    // Numbered before the event goes out, so an ack cannot name a shot that
    // does not exist yet; `await_shutter` reads the mark before it waits, so
    // one arriving early is not missed either.
    let shot = SHUTTER_SHOT.fetch_add(1, Ordering::AcqRel) + 1;
    SHUTTER_OPEN.store(true, Ordering::Release);
    automation::emit_shooting(session, tab, true, shot);
    await_shutter(shot).await;
    // The hide has run, but a hidden view leaves the window on its next frame
    // — so the page is given one before it is asked to reflow into a widget
    // that may still be composited.
    tokio::time::sleep(automation::SETTLE).await;
    // Closed before the override, never after: past here the page stops being
    // the one on screen, so a cover taken from it would be a picture of the
    // very reflow being hidden.
    SHUTTER_OPEN.store(false, Ordering::Release);
    shot
}

/// Hands the view back once the page has repainted at the pane's size. It
/// has not painted it yet when the override comes off, and handing the view
/// over inside that window puts the capture's layout on screen for a frame —
/// the reflow, arriving at the end. The still is holding the pane meanwhile,
/// so this costs nothing anybody can see.
async fn uncover(session: &str, tab: i32, shot: u64) {
    tokio::time::sleep(automation::SETTLE).await;
    automation::emit_shooting(session, tab, false, shot);
}

/// Lets the shot numbered `shot` through. See `browser_shutter_ready`.
/// `fetch_max`, so an ack that arrives after a later shot has been answered
/// for cannot walk the mark backwards, and `notify_waiters` rather than
/// `notify_one`, which would leave a permit behind for a shot nobody has
/// taken yet — the bug this numbering exists to close.
fn shutter_ready(shot: u64) {
    SHUTTER_ACK.fetch_max(shot, Ordering::Release);
    SHUTTER_READY.notify_waiters();
}

/// Waits until the pane has answered for `shot`, or `SHUTTER` passes. The
/// registration is re-made around every check, or an ack landing between
/// reading the mark and awaiting would be missed and the shot would sit out
/// the whole timeout.
async fn await_shutter(shot: u64) {
    let _ = tokio::time::timeout(SHUTTER, async {
        loop {
            let mut waiting = Box::pin(SHUTTER_READY.notified());
            waiting.as_mut().enable();
            if SHUTTER_ACK.load(Ordering::Acquire) >= shot {
                return;
            }
            waiting.await;
        }
    })
    .await;
}

// --- Commands --------------------------------------------------------------

/// Which session is on screen and where, in CSS pixels from the window's
/// top-left. `visible: false` hides every tab.
#[tauri::command]
pub fn browser_layout(
    session_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    hole: Option<Hole>,
    cuts: Option<Vec<Cut>>,
) -> Result<(), String> {
    let cuts = cuts.unwrap_or_default();
    *LAYOUT.lock().unwrap() = Some((session_id, Layout { x, y, width, height, visible, hole, cuts }));
    on_main(apply_layout)
}

/// The pane reporting that the page is covered and shot `shot` may proceed
/// — the still is painted and the view is off screen, or there was nothing
/// of this session's page on screen to cover. Answering late is safe,
/// answering twice is safe, and answering never costs that shot its
/// timeout and nothing else; `shot` is what buys all three.
///
/// **Queued on the main thread, and that is the whole of it being true.**
/// `browser_layout` hands `apply_layout` to `run_on_main_thread` and returns
/// at once, so the pane's own "the hide landed" is really "the hide was
/// asked for" — it acked, the override went on, and the reader watched the
/// page reflow in a view still on screen. The main thread runs what it is
/// given in order, so arriving *here* means that hide has actually run.
#[tauri::command]
pub fn browser_shutter_ready(shot: u64) {
    let _ = on_main(move || shutter_ready(shot));
}

/// Loads `url` in the session's active tab, or in a new one. A tab that
/// cannot be made is the caller's error, not a log line: the pane leaves
/// its pending tab standing otherwise, with nothing to say why.
pub(super) fn browser_open(session_id: String, url: String, new_tab: bool, background: bool) -> Result<(), String> {
    let tab = if new_tab { None } else { active_id(&session_id) };
    load(session_id, url, LoadTarget::Reader(tab), !background).map(|_| ())
}

enum LoadTarget {
    Reader(Option<i32>),
    Agent(automation::OpenTarget),
}

/// Loads `url` in `tab`, or in a new tab where that is `None` or has no
/// browser. `carbon browser` names the agent's tab, which is not the reader's.
/// A new tab is lit only where `activate` says so, or where none is lit yet.
fn load(session_id: String, url: String, target: LoadTarget, activate: bool) -> Result<i32, String> {
    let (tx, rx) = mpsc::channel();
    on_main(move || {
        let tab = match target {
            LoadTarget::Reader(tab) => tab,
            LoadTarget::Agent(target) => match target.choose(&session_id, &url) {
                Ok(Some(id)) if is_ghost(id) => {
                    let _ = tx.send(wake_at(id, Some(&url)));
                    return;
                }
                Ok(tab) => tab,
                Err(error) => {
                    let _ = tx.send(Err(error));
                    return;
                }
            },
        };
        if let Some((id, frame)) = tab.and_then(|id| Some((id, browser_of(id)?.main_frame()?))) {
            frame.load_url(Some(&CefString::from(url.as_str())));
            // Drawn at once, as a browser does: the address otherwise
            // waits for the commit, and a page that never answers never
            // shows what was asked for.
            update_tab(id, |t| {
                t.url = url;
                t.loading = true;
                t.error = None;
            });
            let _ = tx.send(Ok(id));
            return;
        }
        let _ = tx.send(create_tab(&session_id, &url, activate, None));
    })?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "Chromium did not answer".to_string())?
}

#[tauri::command]
pub fn browser_tabs(session_id: String) -> Vec<TabInfo> {
    tabs_of(&session_id)
}

/// The pages this session's browser visited, newest first.
#[tauri::command]
pub fn browser_history(session_id: String) -> Vec<history::Visit> {
    history::list(&session_id)
}

#[tauri::command]
pub fn browser_activate(session_id: String, id: i32) -> Result<(), String> {
    activate(session_id, id, true)
}

/// Makes `id` the session's active tab. `focus` is the reader's pick: an
/// agent's `tab <id>` must not take keys out of the composer, but focus
/// follows the switch where the reader was already typing in a page.
pub(crate) fn activate(session_id: String, id: i32, focus: bool) -> Result<(), String> {
    on_main(move || {
        if session_of(id).as_deref() != Some(session_id.as_str()) {
            return;
        }
        let focus = focus || browser_holds_focus(&session_id);
        set_active(&session_id, Some(id));
        apply_layout();
        // Not a covered tab: it is parked off-screen, and keys landing there
        // would scroll a page mid-recording, out of sight.
        if let Some(host) = browser_of(id).and_then(|b| b.host()).filter(|_| focus && !automation::covered(id)) {
            host.set_focus(1);
        }
        publish(&session_id);
    })
}

/// Moves a tab to place `to` among its session's tabs, for drag-to-reorder,
/// and answers with the new order. Off the main thread, since it touches no
/// browser; `carbon browser`'s tab list follows, both reading this order.
#[tauri::command]
pub fn browser_move(session_id: String, id: i32, to: usize) -> Vec<TabInfo> {
    {
        let mut tabs = TABS.lock().unwrap();
        if let Some(from) = tabs.iter().position(|t| t.id == id && t.session == session_id) {
            move_among(&mut tabs, from, to, |t| t.session == session_id);
        }
    }
    // One snapshot for both the event and the reply, so the two never disagree
    // about the order.
    let tabs = tabs_of(&session_id);
    if let Some(app) = APP.get() {
        let _ = app.emit(
            "browser_tabs",
            TabsEvent { session_id: session_id.clone(), tabs: tabs.clone() },
        );
    }
    remember(&session_id);
    tabs
}

/// Moves `v[from]` to place `to` among the items `mine` picks, leaving every
/// other item where it is — `TABS` holds every session's tabs in one list.
fn move_among<T>(v: &mut Vec<T>, from: usize, to: usize, mine: impl Fn(&T) -> bool) {
    let item = v.remove(from);
    let places: Vec<usize> = (0..v.len()).filter(|&i| mine(&v[i])).collect();
    let at = match places.get(to) {
        Some(&i) => i,
        None => places.last().map_or(from, |&i| i + 1),
    };
    v.insert(at, item);
}

#[cfg(test)]
mod tests {
    use super::{move_among, popup_pairs, HashSet};

    #[test]
    fn popup_and_opener_are_reserved_only_while_both_are_open() {
        let tabs = [(1, None), (2, Some(1)), (3, Some(4)), (5, None)];
        assert_eq!(popup_pairs(tabs.into_iter()), HashSet::from([1, 2]));
        assert!(popup_pairs([(1, None), (3, Some(4))].into_iter()).is_empty());
    }

    #[test]
    fn moves_within_one_session_only() {
        // a/b are two sessions interleaved in one list.
        let mut v = vec!["a1", "b1", "a2", "b2", "a3"];
        let a = |t: &&str| t.starts_with('a');
        move_among(&mut v, 0, 2, a);
        assert_eq!(v, ["b1", "a2", "b2", "a3", "a1"]);
        move_among(&mut v, 4, 0, a);
        assert_eq!(v, ["b1", "a1", "a2", "b2", "a3"]);
        move_among(&mut v, 1, 1, a);
        assert_eq!(v, ["b1", "a2", "b2", "a1", "a3"]);
        let mut solo = vec!["a1"];
        move_among(&mut solo, 0, 0, a);
        assert_eq!(solo, ["a1"]);
    }
}

/// Closes one tab. The rest happens in `on_before_close`, or here for a
/// discarded tab, which has no browser to close.
#[tauri::command]
pub fn browser_close(session_id: String, id: i32) -> Result<(), String> {
    on_main(move || {
        if session_of(id).as_deref() != Some(session_id.as_str()) {
            return;
        }
        let ghost = {
            let mut tabs = TABS.lock().unwrap();
            let Some(t) = tabs.iter_mut().find(|t| t.id == id) else { return };
            t.closing = true;
            t.discarded && t.browser.is_none()
        };
        if ghost {
            remove_tab(&session_id, id);
        } else if let Some(host) = browser_of(id).and_then(|b| b.host()) {
            host.close_browser(1);
        }
    })
}

/// Back, forward, reload or stop, on the active tab.
#[tauri::command]
pub fn browser_nav(session_id: String, action: String) -> Result<(), String> {
    go(active_id(&session_id), action)
}

fn go(tab: Option<i32>, action: String) -> Result<(), String> {
    on_main(move || {
        let Some(browser) = tab.and_then(browser_of) else { return };
        match action.as_str() {
            "back" => browser.go_back(),
            "forward" => browser.go_forward(),
            "stop" => browser.stop_load(),
            "hard_reload" => browser.reload_ignore_cache(),
            _ => browser.reload(),
        }
    })
}

#[tauri::command]
pub fn browser_devtools(session_id: String) -> Result<(), String> {
    on_main(move || {
        if let Some(browser) = active_id(&session_id).and_then(browser_of) {
            open_devtools(&browser);
        }
    })
}

/// Starts or stops Ask's annotating in the active tab. What it collects
/// arrives as a `browser_annotate` event on Send.
#[tauri::command]
pub fn browser_annotate(session_id: String, start: bool) -> Result<(), String> {
    on_main(move || {
        if start {
            if let Some(id) = active_id(&session_id) {
                annotate::start(id);
            }
            return;
        }
        // Every tab of the session, not the active one: the reader may have
        // switched tabs since Ask started, and the button speaks for the session.
        let ids: Vec<i32> = TABS.lock().unwrap().iter().filter(|t| t.session == session_id).map(|t| t.id).collect();
        for id in ids.into_iter().filter(|id| annotate::active(*id)) {
            annotate::stop(id);
        }
    })
}

/// Closes every tab a session holds, for settle and delete.
pub fn close_session(session_id: &str) {
    automation::drop_recording(session_id);
    history::forget(session_id);
    let session_id = session_id.to_string();
    let _ = on_main(move || {
        let (browsers, discarded) = {
            let mut tabs = TABS.lock().unwrap();
            // Discarded tabs have no browser to close and go now; one mid-wake
            // is closed by `on_after_created` on seeing `closing`.
            let mut discarded = Vec::new();
            for t in tabs.iter_mut().filter(|t| t.session == session_id) {
                t.closing = true;
                if t.discarded && t.browser.is_none() {
                    discarded.push(t.id);
                }
            }
            tabs.retain(|t| t.session != session_id || !t.discarded || t.browser.is_some());
            let browsers: Vec<Browser> = tabs.iter().filter(|t| t.session == session_id).filter_map(|t| t.browser.clone()).collect();
            (browsers, discarded)
        };
        for id in discarded {
            annotate::forget(id, &session_id);
        }
        if browsers.is_empty() {
            set_active(&session_id, None);
            publish(&session_id);
        } else {
            PURGING.lock().unwrap().insert(session_id.clone());
        }
        for host in browsers.iter().filter_map(|b| b.host()) {
            host.close_browser(1);
        }
    });
}

/// The active tab as the pane sees it, for drawing in its place while the
/// native view is hidden under a modal. No metrics override: the picture
/// must match the widget's own size, or it is drawn stretched. The view
/// hides only once this lands, so the whole cost is a modal opening late
/// over the page: one CSS pixel per image pixel (a quarter of retina) and
/// a fast JPEG, since the picture lives as long as a menu is open. An
/// agent's sized screenshot holding `CAPTURING` would hand back a
/// phone-wide page, so this waits for it — briefly, since the pane gives
/// up on the answer at 400ms and a full-page capture can run for seconds;
/// past that the pane hides over nothing, as it did before. The tab is read
/// after the wait, so the picture is of the tab up when it is taken. `tab`
/// is the one the pane is covering, when it knows: a reader switching onto
/// a tab under a recording asks for it before `browser_activate` lands.
#[tauri::command]
pub async fn browser_snapshot(session_id: String, tab: Option<i32>) -> Result<String, String> {
    // Not while the shutter is open, and that exception is the whole reason
    // a shot can be covered by the page rather than by a blank. The lock is
    // held for the length of a shot, so a cover asked for inside one would
    // be refused — and the cover is what the shot hides behind. Safe
    // precisely there: the shutter opens *before* the override goes on, so
    // the page this reads is the one the reader is looking at.
    let _held = if SHUTTER_OPEN.load(Ordering::Acquire) {
        None
    } else {
        Some(
            tokio::time::timeout(Duration::from_millis(300), automation::CAPTURING.lock())
                .await
                .map_err(|_| "a screenshot is in progress")?,
        )
    };
    // The reader's tab, never the agent's: this is the still the pane covers itself with.
    let tab = tab
        .filter(|&t| session_of(t).as_deref() == Some(session_id.as_str()))
        .or_else(|| active_id(&session_id))
        .ok_or("no tab is open")?;
    // `innerWidth`, not the layout viewport's `clientWidth`: that one stops
    // at the scrollbar, and a picture a scrollbar short of the view is
    // stretched across it. The clip is in page coordinates, hence the
    // scroll offset from the metrics.
    let size = automation::eval(tab, "({ w: innerWidth, h: innerHeight })").await?;
    let metrics = automation::cdp(tab, "Page.getLayoutMetrics", serde_json::json!({})).await?;
    let vp = &metrics["cssVisualViewport"];
    let clip = serde_json::json!({
        "x": vp["pageX"], "y": vp["pageY"],
        "width": size["w"], "height": size["h"],
        "scale": 1,
    });
    let params = serde_json::json!({ "format": "jpeg", "quality": 60, "optimizeForSpeed": true, "clip": clip });
    let reply = automation::cdp(tab, "Page.captureScreenshot", params).await?;
    let data = reply["data"].as_str().ok_or("no image came back")?;
    Ok(format!("data:image/jpeg;base64,{data}"))
}

