/// Reads this desktop's fonts, even when the selected session runs elsewhere.
#[tauri::command]
pub async fn list_font_families(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let mtm = objc2::MainThreadMarker::new().expect("AppKit runs on the main thread");
            let manager = objc2_app_kit::NSFontManager::sharedFontManager(mtm);
            let mut families: Vec<String> = manager
                .availableFontFamilies()
                .iter()
                .map(|name| name.to_string())
                .filter(|name| !name.is_empty() && !name.starts_with('.'))
                .collect();
            families.sort_unstable_by_key(|name| name.to_lowercase());
            families.dedup();
            let _ = send.send(families);
        })
        .map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        tokio::task::spawn_blocking(windows_families)
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        let output = tokio::process::Command::new("fc-list")
            .args(["--format", "%{family}\n"])
            .output()
            .await
            .map_err(|e| format!("Font enumeration requires fontconfig (fc-list): {e}"))?;
        if !output.status.success() {
            return Err("Fontconfig could not enumerate fonts".into());
        }
        let mut families: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .flat_map(|line| line.split(','))
            .map(str::trim)
            .filter(|name| !name.is_empty() && !name.starts_with('.'))
            .map(str::to_owned)
            .collect();
        families.sort_unstable_by_key(|name| name.to_lowercase());
        families.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        Ok(families)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = app;
        Err("Installed fonts are available in the macOS app.".into())
    }
}

/// GDI reports faces per style and script, so the picker needs a deduplicated family list.
#[cfg(target_os = "windows")]
fn windows_families() -> Result<Vec<String>, String> {
    use windows_sys::Win32::Graphics::Gdi::*;

    unsafe extern "system" fn collect(
        font: *const LOGFONTW,
        _: *const TEXTMETRICW,
        _: u32,
        data: isize,
    ) -> i32 {
        let font = unsafe { &*font };
        let length = font
            .lfFaceName
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(font.lfFaceName.len());
        let name = String::from_utf16_lossy(&font.lfFaceName[..length]);
        if !name.is_empty() && !name.starts_with('@') && !name.starts_with('.') {
            unsafe { &mut *(data as *mut Vec<String>) }.push(name);
        }
        1
    }

    let mut families = Vec::<String>::new();
    unsafe {
        let dc = GetDC(std::ptr::null_mut());
        if dc.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut query = LOGFONTW::default();
        query.lfCharSet = DEFAULT_CHARSET;
        EnumFontFamiliesExW(
            dc,
            &query,
            Some(collect),
            &mut families as *mut _ as isize,
            0,
        );
        ReleaseDC(std::ptr::null_mut(), dc);
    }
    families.sort_unstable_by_key(|name| name.to_lowercase());
    families.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    Ok(families)
}
