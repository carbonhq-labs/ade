//! Loaded before the first CEF call in both binaries, whose libcef imports are delay-loaded.

use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::System::LibraryLoader::{
    AddDllDirectory, LoadLibraryExW, RemoveDllDirectory, SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
};

/// Loads one version and keeps its dependency search directory for CEF's process lifetime.
pub fn load(directory: &Path) -> io::Result<()> {
    let directory = directory.canonicalize()?;
    let wide: Vec<u16> = directory.as_os_str().encode_wide().chain(Some(0)).collect();
    let library: Vec<u16> = directory
        .join("libcef.dll")
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    unsafe {
        if SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_DEFAULT_DIRS) == 0 {
            return Err(io::Error::last_os_error());
        }
        let cookie = AddDllDirectory(wide.as_ptr());
        if cookie.is_null() {
            return Err(io::Error::last_os_error());
        }
        let module = LoadLibraryExW(
            library.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
        );
        if module.is_null() {
            let error = io::Error::last_os_error();
            RemoveDllDirectory(cookie);
            return Err(error);
        }
    }
    Ok(())
}
