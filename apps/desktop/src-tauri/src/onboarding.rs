/// Keep local setup completion across desktop origins and preserve existing installs.
#[tauri::command]
pub async fn onboarding_complete(finish: bool) -> Result<u8, String> {
    let home = crate::store::get_home_app_dir().await.map_err(|e| e.to_string())?;
    let path = home.join("onboarding-complete");
    if finish {
        tokio::fs::write(&path, b"2").await.map_err(|e| e.to_string())?;
        return Ok(2);
    }
    let bytes = match tokio::fs::read(path).await {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            tokio::fs::read(home.join("cloud-onboarding-complete")).await
        }
        result => result,
    };
    match bytes {
        Ok(bytes) if bytes == b"2" => Ok(2),
        Ok(_) => Ok(1),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.to_string()),
    }
}
