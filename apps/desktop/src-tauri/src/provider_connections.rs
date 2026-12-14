use crate::harness::Harness;
use tokio::process::Command;

#[cfg(all(feature = "desktop", target_os = "macos"))]
mod mac {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    use zeroize::Zeroizing;
    const SERVICE: &str = if cfg!(debug_assertions) {
        "Carbon Dev Providers"
    } else {
        "Carbon Providers"
    };
    const ERROR: &str = "Couldn’t access your Mac Keychain.";
    const MISSING: i32 = -25300;

    fn load(name: &str) -> Result<Option<String>, String> {
        match get_generic_password(SERVICE, name) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| ERROR.into()),
            Err(e) if e.code() == MISSING => Ok(None),
            Err(_) => Err(ERROR.into()),
        }
    }

    fn save(name: &str, value: Option<&str>) -> Result<(), String> {
        match value {
            Some(data) => set_generic_password(SERVICE, name, data.as_bytes()),
            None => delete_generic_password(SERVICE, name),
        }
        .or_else(|e| {
            if value.is_none() && e.code() == MISSING {
                Ok(())
            } else {
                Err(ERROR.into())
            }
        })
    }

    const PROVIDERS: [&str; 6] = ["anthropic", "openai", "xai", "mistral", "vercel", "github"];

    #[cfg(not(test))]
    pub(super) async fn key(provider: &'static str) -> Option<Zeroizing<String>> {
        tokio::task::spawn_blocking(move || {
            let owner = load("active").ok()??;
            let stored = Zeroizing::new(load(&format!("{owner}/{provider}")).ok()??);
            let (_, key) = stored.split_once(' ')?;
            Some(Zeroizing::new(key.to_owned()))
        })
        .await
        .ok()
        .flatten()
    }

    /// Reconcile opaque revisions so a change from another device retires the old key.
    #[tauri::command]
    pub async fn mac_provider_connection(
        owner: Option<String>,
        versions: std::collections::HashMap<String, String>,
        provider: Option<String>,
        key: Option<String>,
    ) -> Result<Vec<String>, String> {
        tokio::task::spawn_blocking(move || {
            static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = LOCK.lock().map_err(|_| ERROR)?;
            let Some(owner) = owner else {
                save("active", None)?;
                return Ok(Vec::new());
            };
            if owner.is_empty()
                || owner.len() > 128
                || !owner
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            {
                return Err("Invalid Carbon account.".into());
            }
            let mut active = Vec::new();
            for id in PROVIDERS {
                let name = format!("{owner}/{id}");
                let version = versions
                    .get(id)
                    .filter(|v| v.len() == 24 && v.bytes().all(|c| c.is_ascii_hexdigit()));
                if provider.as_deref() == Some(id) {
                    let value = key
                        .as_ref()
                        .zip(version)
                        .map(|(k, v)| Zeroizing::new(format!("{v} {k}")));
                    save(&name, value.as_ref().map(|v| v.as_str()))?;
                    if value.is_some() {
                        active.push(id.to_owned());
                    }
                } else if let Some(value) = load(&name).map(|opt| opt.map(Zeroizing::new))? {
                    if version
                        .is_some_and(|v| value.split_once(' ').is_some_and(|(saved, _)| saved == v))
                    {
                        active.push(id.to_owned());
                    } else {
                        save(&name, None)?;
                    }
                }
            }
            save("active", Some(&owner))?;
            Ok(active)
        })
        .await
        .map_err(|_| ERROR.to_string())?
    }

    /// Keep a desktop sign-in scoped to its Cloud service and Carbon home.
    #[tauri::command]
    pub async fn mac_cloud_session(
        endpoint: String,
        write: bool,
        token: Option<String>,
    ) -> Result<Option<String>, String> {
        let home = crate::store::get_home_app_dir().await.map_err(|_| ERROR)?;
        let name = format!("session/{}/{endpoint}", home.display());
        tokio::task::spawn_blocking(move || {
            if write {
                save(&name, token.as_deref())?;
                Ok(None)
            } else {
                load(&name)
            }
        })
        .await
        .map_err(|_| ERROR.to_string())?
    }

    /// GitHub's device endpoints require a native client. Only the public app id is bundled.
    #[tauri::command]
    pub async fn github_device_login(
        client_id: String,
        device: Option<String>,
    ) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let (url, body) = match device {
            None => (
                "https://github.com/login/device/code",
                json!({"client_id":client_id}),
            ),
            Some(code) => (
                "https://github.com/login/oauth/access_token",
                json!({"client_id":client_id, "device_code":code, "grant_type":"urn:ietf:params:oauth:grant-type:device_code"}),
            ),
        };
        crate::http()
            .post(url)
            .header("Accept", "application/json")
            .json(&body)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| "Couldn’t reach GitHub.")?
            .json()
            .await
            .map_err(|_| "Couldn’t read GitHub’s response.".into())
    }
}

#[cfg(all(feature = "desktop", target_os = "macos"))]
pub(crate) use mac::*;

/// Keep the Accounts tab in sync with the credentials used for new sessions.
pub(crate) async fn connected(harness: Harness) -> Vec<&'static str> {
    #[cfg(all(feature = "desktop", target_os = "macos", not(test)))]
    {
        let mut providers = Vec::new();
        for &(provider, _) in bindings(Some(harness)) {
            if mac::key(provider).await.is_some() {
                providers.push(provider);
            }
        }
        providers
    }
    #[cfg(not(all(feature = "desktop", target_os = "macos", not(test))))]
    {
        let _ = harness;
        Vec::new()
    }
}

/// Apply only the credentials for this process. A remote server cannot request Mac keys.
pub(crate) async fn configure(command: &mut Command, harness: Option<Harness>) {
    #[cfg(all(feature = "desktop", target_os = "macos", not(test)))]
    for &(provider, name) in bindings(harness) {
        if let Some(key) = mac::key(provider).await {
            if harness == Some(Harness::Codex) {
                command.args([
                    "-c",
                    "model_provider=\"carbon\"",
                    "-c",
                    "model_providers.carbon.name=\"Carbon\"",
                    "-c",
                    "model_providers.carbon.base_url=\"https://api.openai.com/v1\"",
                    "-c",
                    "model_providers.carbon.env_key=\"OPENAI_API_KEY\"",
                    "-c",
                    "model_providers.carbon.wire_api=\"responses\"",
                ]);
            }
            command.env(name, key.as_str());
        }
    }
    #[cfg(not(all(feature = "desktop", target_os = "macos", not(test))))]
    let _ = (command, harness);
}

#[cfg(any(test, all(feature = "desktop", target_os = "macos")))]
fn bindings(harness: Option<Harness>) -> &'static [(&'static str, &'static str)] {
    match harness {
        Some(Harness::ClaudeCode) => &[("anthropic", "ANTHROPIC_API_KEY")],
        Some(Harness::Codex) => &[("openai", "OPENAI_API_KEY")],
        Some(Harness::Grok) => &[("xai", "XAI_API_KEY")],
        Some(Harness::Vibe) => &[("mistral", "MISTRAL_API_KEY")],
        Some(Harness::Fx) => &[("vercel", "AI_GATEWAY_API_KEY")],
        Some(Harness::Pi) => &[
            ("anthropic", "ANTHROPIC_API_KEY"),
            ("openai", "OPENAI_API_KEY"),
        ],
        None => &[("github", "GH_TOKEN")],
        _ => &[],
    }
}

#[test]
fn github_credentials_are_only_for_gh() {
    assert_eq!(bindings(None), &[("github", "GH_TOKEN")]);
    for harness in Harness::ALL {
        let keys = bindings(Some(harness));
        assert!(!keys.is_empty());
        assert!(keys.iter().all(|(provider, _)| *provider != "github"));
    }
}
