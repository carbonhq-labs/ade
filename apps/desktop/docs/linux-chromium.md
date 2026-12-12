# Linux embedded Chromium

Build Carbon and carbon-helper with `--features cef` on each target (x86_64
and aarch64 Linux GNU). Use the exact CEF distribution selected by cef-dll-sys
154.5.0+154.0.34, Chromium 154.0.8037.98. Let cef-dll-sys populate a fresh `CEF_PATH` during the build. Do not mix a host CEF archive with a cross-compiled app.
The Rust bindings link libcef on Linux; the runtime must be installed before
launching Carbon, even when no browser tab is open.

Run the build steps in `.github/workflows/linux-desktop.yml` from the indicated directories. From apps/desktop, `python3 scripts/linux-packaging/stage-cef.py "$target"` writes the Tauri bundle config and extracts LICENSE.txt from that archive.

Packages put Carbon at `/usr/bin/carbon-desktop` and Chromium at
`/usr/lib/carbon/cef`. The app and helper
have relative ELF RUNPATH entries for this layout. Include CEF's LICENSE.txt
and third-party license notices from the distribution in the package.
For AppImage keep the same usr/bin and usr/lib layout inside AppDir. The
Linux package must include the runtime on every update. The macOS CEF helper
bundles and downloaded framework remain separate and unchanged.

Install runtime dependencies for GTK3/WebKitGTK 4.1 (Tauri), X11, Xext, NSS,
ATK, GBM, DRM, Xcomposite, Xdamage, Xfixes, Xrandr, xkbcommon, ALSA and CUPS.
Build dependencies additionally include development headers, CMake, clang,
pkg-config and the distribution's Tauri development prerequisites. Check
`ldd` on libcef.so, carbon and carbon-helper in the actual release image.

Run the desktop through `carbon-desktop`. On Wayland this uses
Xwayland; native Wayland embedding is not supported. Carbon sets GDK_BACKEND before GTK initializes. CEF itself selects X11. For dev,
set CARBON_CEF_DIR to the staged directory and LD_LIBRARY_PATH to the same
directory (libcef is loaded by the ELF loader before main). CARBON_CEF_DIR
must contain carbon-helper, libcef.so, locales and CEF resource packs.

The runtime belongs to the package manager. Settings reports it ready, and
Download/Remove return an instruction rather than modifying package files.
Linux uses the Chromium sandbox and requires unprivileged user namespaces.
The package does not install a setuid helper.

## Release checks

Run `cargo test --features cef cef::` with the packaged runtime on the loader
path. Run the existing frontend browser tests from apps/desktop with
`pnpm test`. Install a package on both architectures and check X11 and a
Wayland desktop with Xwayland, including fractional and 2x scaling:

- Open two sessions with separate browser cookies; navigate, switch tabs,
  reorder, discard and wake a tab, then restart and restore tabs.
- Open composer and popover overlays over the page; verify clipping and click
  passage. Close the pane and verify composer shortcuts still receive keys.
- Exercise browser CLI text, click, type, screenshot, recording, annotations,
  popups, downloads, cancellation and DevTools.
- Close a session while a download runs, then settle and verify profile cleanup.
- Verify the local server routes browser calls
  to the desktop and returns to headless after quitting.

These installed GUI checks require a display and are not replaced by compile
checks. Mac release checks must still use the existing signed helper bundles.
