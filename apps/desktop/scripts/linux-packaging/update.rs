#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() -> anyhow::Result<()> {
    use tauri_plugin_updater::UpdaterExt;

    let endpoint = std::env::args().nth(1).unwrap();
    assert!(endpoint.starts_with("http://127.0.0.1:"));
    let destination = std::env::current_dir()?.join("Installed.AppImage");
    assert_eq!(std::fs::read(&destination)?, b"previous");
    let mut context = tauri::generate_context!();
    let version = context.package_info().version.to_string();
    context.package_info_mut().version = "0.0.0".parse()?;
    context.config_mut().app.windows.clear();
    let config = context.config_mut().plugins.0.get_mut("updater").unwrap();
    config["dangerousInsecureTransportProtocol"] = true.into();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let updater = app
        .updater_builder()
        .pubkey(std::fs::read_to_string("key.pub")?.trim())
        .target(format!("linux-{}-appimage", std::env::consts::ARCH))
        .executable_path(&destination)
        .no_proxy()
        .endpoints(vec![endpoint.parse()?])?
        .build()?;
    let update = tauri::async_runtime::block_on(updater.check())?.unwrap();
    assert_eq!(update.version, version);
    assert!(update.install(b"unexpected payload").is_err());
    assert_eq!(std::fs::read(&destination)?, b"previous");
    tauri::async_runtime::block_on(update.download_and_install(|_, _| {}, || {}))?;
    Ok(())
}
