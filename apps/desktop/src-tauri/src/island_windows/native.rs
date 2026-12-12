use std::{
    ptr::{null, null_mut},
    sync::{atomic::Ordering, Arc, Mutex},
    time::Instant,
};

use windows_sys::Win32::{
    Foundation::{LPARAM, LRESULT, POINT, WPARAM},
    Graphics::Gdi::*,
    System::{
        Diagnostics::Debug::MessageBeep, LibraryLoader::GetModuleHandleW,
        Threading::GetCurrentThreadId,
    },
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

use super::shortcut::{capture_chord, Modifier, Tap};

const CONFIGURE: u32 = WM_APP + 443;
const CAPTURE: i32 = 443;

#[derive(Clone, Default)]
pub struct Config {
    pub modifier: Option<Modifier>,
    pub double: bool,
    pub capture: String,
}

#[derive(Clone, Copy)]
pub enum Action {
    Tap,
    Capture,
    CaptureUnavailable(bool),
    Shift(bool),
}

struct HookState {
    config: Arc<Mutex<Config>>,
    tap: Tap,
    callback: fn(Action),
}

thread_local! {
    static HOOK: std::cell::RefCell<Option<HookState>> = const { std::cell::RefCell::new(None) };
}

pub struct Hotkeys {
    thread: u32,
    config: Arc<Mutex<Config>>,
}

impl Hotkeys {
    /// The hook and hotkey share one message thread, so changing a pick releases the previous chord first.
    pub fn start(callback: fn(Action)) -> Result<Self, String> {
        let config = Arc::new(Mutex::new(Config::default()));
        let shared = config.clone();
        let (ready, wait) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("island-hotkeys".into())
            .spawn(move || unsafe {
                let mut msg: MSG = std::mem::zeroed();
                PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
                HOOK.with(|state| {
                    *state.borrow_mut() = Some(HookState {
                        config: shared.clone(),
                        tap: Tap::default(),
                        callback,
                    })
                });
                let hook =
                    SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), GetModuleHandleW(null()), 0);
                if hook.is_null() {
                    let _ = ready.send(Err(format!(
                        "could not register the Island shortcut: {}",
                        std::io::Error::last_os_error()
                    )));
                    return;
                }
                let mouse =
                    SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), GetModuleHandleW(null()), 0);
                if mouse.is_null() {
                    UnhookWindowsHookEx(hook);
                    let _ = ready.send(Err(format!(
                        "could not register the Island mouse listener: {}",
                        std::io::Error::last_os_error()
                    )));
                    return;
                }
                let _ = ready.send(Ok(GetCurrentThreadId()));
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    if msg.message == CONFIGURE {
                        UnregisterHotKey(null_mut(), CAPTURE);
                        HOOK.with(|state| {
                            if let Some(state) = state.borrow_mut().as_mut() {
                                state.tap.cancel();
                            }
                        });
                        let config = shared.lock().unwrap_or_else(|e| e.into_inner()).clone();
                        let unavailable = if config.modifier.is_some() && config.capture != "none" {
                            match capture_chord(&config.capture) {
                                Some((mods, vk)) => {
                                    RegisterHotKey(null_mut(), CAPTURE, mods | MOD_NOREPEAT, vk)
                                        == 0
                                }
                                None => true,
                            }
                        } else {
                            false
                        };
                        callback(Action::CaptureUnavailable(unavailable));
                    } else if msg.message == WM_HOTKEY && msg.wParam == CAPTURE as usize {
                        callback(Action::Capture);
                    } else {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                UnregisterHotKey(null_mut(), CAPTURE);
                UnhookWindowsHookEx(hook);
                UnhookWindowsHookEx(mouse);
            })
            .map_err(|e| e.to_string())?;
        let thread = wait.recv().map_err(|e| e.to_string())??;
        Ok(Self { thread, config })
    }

    pub fn configure(&self, config: Config) -> Result<(), String> {
        *self.config.lock().unwrap_or_else(|e| e.into_inner()) = config;
        if unsafe { PostThreadMessageW(self.thread, CONFIGURE, 0, 0) } == 0 {
            return Err(format!(
                "could not update the Island shortcuts: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let mut swallow = false;
    if code == HC_ACTION as i32 {
        let event = &*(lparam as *const KBDLLHOOKSTRUCT);
        if event.flags & LLKHF_INJECTED == 0 {
            let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let up = matches!(wparam as u32, WM_KEYUP | WM_SYSKEYUP);
            if down || up {
                HOOK.with(|state| {
                    let mut state = state.borrow_mut();
                    let Some(state) = state.as_mut() else { return };
                    if matches!(event.vkCode, 0x10 | 0xa0 | 0xa1) {
                        (state.callback)(Action::Shift(down));
                    }
                    let config = state
                        .config
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    let other_modifier = [
                        VK_SHIFT,
                        VK_LCONTROL,
                        VK_RCONTROL,
                        VK_LMENU,
                        VK_RMENU,
                        VK_LWIN,
                        VK_RWIN,
                    ]
                    .iter()
                    .any(|key| {
                        !config
                            .modifier
                            .is_some_and(|modifier| modifier.matches(*key as u32))
                            && GetAsyncKeyState(*key as i32) < 0
                    });
                    if other_modifier
                        || [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
                            .iter()
                            .any(|key| GetAsyncKeyState(*key as i32) < 0)
                    {
                        state.tap.cancel();
                        return;
                    }
                    let now = Instant::now();
                    swallow = up
                        && state.tap.clean_release(event.vkCode, now)
                        && matches!(config.modifier, Some(Modifier::Windows | Modifier::Alt));
                    if state
                        .tap
                        .key(config.modifier, event.vkCode, down, config.double, now)
                    {
                        (state.callback)(Action::Tap);
                    }
                });
            }
        }
    }
    if swallow {
        1
    } else {
        CallNextHookEx(null_mut(), code, wparam, lparam)
    }
}

unsafe extern "system" fn mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32
        && matches!(
            wparam as u32,
            WM_LBUTTONDOWN
                | WM_RBUTTONDOWN
                | WM_MBUTTONDOWN
                | WM_XBUTTONDOWN
                | WM_MOUSEWHEEL
                | WM_MOUSEHWHEEL
        )
    {
        HOOK.with(|state| {
            if let Some(state) = state.borrow_mut().as_mut() {
                state.tap.cancel();
            }
        });
    }
    CallNextHookEx(null_mut(), code, wparam, lparam)
}

#[derive(Clone, Copy)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Work-area coordinates are physical pixels, including negative origins on displays left of the primary.
pub fn work_area() -> Result<Bounds, String> {
    unsafe {
        let mut point: POINT = std::mem::zeroed();
        GetCursorPos(&mut point);
        let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return Err("could not find the active display".into());
        }
        let r = info.rcWork;
        Ok(Bounds {
            x: r.left,
            y: r.top,
            width: (r.right - r.left) as u32,
            height: (r.bottom - r.top) as u32,
        })
    }
}

pub struct Capture {
    pub bounds: Bounds,
    pub rgba: Vec<u8>,
}

pub fn desktop_bounds() -> Bounds {
    unsafe {
        Bounds {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(0) as u32,
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(0) as u32,
        }
    }
}

pub fn show_without_activation(window: usize) {
    unsafe {
        SetWindowPos(
            window as *mut std::ffi::c_void,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

/// Take every display before opening the selection overlay; CAPTUREBLT includes layered application windows.
pub fn capture() -> Result<Capture, String> {
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let bytes = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4));
        let Some(bytes) = bytes.filter(|n| *n > 0 && *n <= 256 * 1024 * 1024) else {
            return Err(
                "The desktop is too large to capture. Lower a display's resolution and try again."
                    .into(),
            );
        };
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("Windows refused screen capture".into());
        }
        let memory = CreateCompatibleDC(screen);
        if memory.is_null() {
            ReleaseDC(null_mut(), screen);
            return Err("could not allocate the capture surface".into());
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut pixels = null_mut();
        let bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut pixels, null_mut(), 0);
        if bitmap.is_null() {
            DeleteDC(memory);
            ReleaseDC(null_mut(), screen);
            return Err("could not allocate the capture bitmap".into());
        }
        let previous = SelectObject(memory, bitmap);
        let copied = BitBlt(
            memory,
            0,
            0,
            width,
            height,
            screen,
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );
        let mut rgba = if copied != 0 {
            std::slice::from_raw_parts(pixels as *const u8, bytes).to_vec()
        } else {
            Vec::new()
        };
        SelectObject(memory, previous);
        DeleteObject(bitmap);
        DeleteDC(memory);
        ReleaseDC(null_mut(), screen);
        if copied == 0 {
            return Err(format!(
                "Windows could not capture this desktop: {}",
                std::io::Error::last_os_error()
            ));
        }
        for pixel in rgba.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            pixel[3] = 255;
        }
        Ok(Capture {
            bounds: Bounds {
                x,
                y,
                width: width as u32,
                height: height as u32,
            },
            rgba,
        })
    }
}

/// Remember the application under the shortcut so hiding Island restores the user's focus.
pub fn remember_foreground() {
    FOREGROUND.store(unsafe { GetForegroundWindow() } as usize, Ordering::Relaxed);
}

pub fn foreground_window() -> usize {
    unsafe { GetForegroundWindow() as usize }
}

static FOREGROUND: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

pub fn restore_foreground() {
    let window = FOREGROUND.load(Ordering::Relaxed) as *mut std::ffi::c_void;
    if !window.is_null() {
        unsafe {
            SetForegroundWindow(window);
        }
    }
}

pub fn chime() {
    unsafe {
        MessageBeep(MB_OK);
    }
}
