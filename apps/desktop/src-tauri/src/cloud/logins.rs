use super::{cli, run};
use crate::binpath;
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, time::timeout};
use zeroize::Zeroizing;

const FAILED: &str = "Couldn’t set up Cloud logins. Check your Cloud SSH connection and try again.";

/// A Cloud machine can be shared or have its credentials wiped after creation.
fn private_task(info: &Value, machine: &str) -> bool {
    let s = &info["sandbox"];
    s["id"] == machine
        && s["access"] == "owner"
        && (s["visibility"] == "private" || (s["visibility"].is_null() && s["team"].is_null()))
        && s["monitoring"] == false
        && s["holdsCreatorLogins"] == true
        && s["wipePendingUntilRestart"] == false
        && s["labels"]["carbon_task"]
            .as_str()
            .is_some_and(|v| uuid::Uuid::parse_str(v).is_ok())
}

fn nonempty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.trim().is_empty())
}

/// Refresh tokens rotate. Only the original Mac may renew the subscription.
fn codex_login(auth: &Value) -> Option<Value> {
    let tokens = &auth["tokens"];
    match auth["auth_mode"].as_str() {
        Some("apikey" | "api_key") | None if nonempty(&auth["OPENAI_API_KEY"]).is_some() => {
            Some(json!({"OPENAI_API_KEY": auth["OPENAI_API_KEY"]}))
        }
        Some("chatgpt") | None => Some(json!({
            "auth_mode": "chatgpt",
            "tokens": {
                "access_token": nonempty(&tokens["access_token"])?,
                "id_token": nonempty(&tokens["id_token"])?,
                "account_id": tokens["account_id"].as_str(),
                "refresh_token": "",
            },
            "last_refresh": auth["last_refresh"].as_str(),
        })),
        _ => None,
    }
}

fn config_dir(dir: &str, default: &str) -> Option<PathBuf> {
    let path = std::env::var_os(dir)
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(default)))?;
    path.is_absolute().then_some(path)
}

async fn read_config(path: &std::path::Path) -> Result<Value, String> {
    let data = match tokio::fs::read(path).await {
        Ok(bytes) => Zeroizing::new(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(_) => return Err("Couldn’t read the settings file.".into()),
    };
    serde_json::from_slice(&data).map_err(|_| "Check the JSON in the settings file.".into())
}

async fn github() -> Option<String> {
    let mut command = binpath::command(binpath::gh().await?);
    command
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let out = timeout(Duration::from_secs(10), command.output())
        .await
        .ok()?
        .ok()?;
    let token = String::from_utf8(out.stdout).ok()?;
    (out.status.success() && !token.trim().is_empty()).then(|| token.trim().to_owned())
}

async fn codex() -> Option<Value> {
    match config_dir("CODEX_HOME", ".codex") {
        Some(home) => read_config(&home.join("auth.json"))
            .await
            .ok()
            .as_ref()
            .and_then(codex_login),
        None => None,
    }
    .or_else(|| env("OPENAI_API_KEY").map(|key| json!({"OPENAI_API_KEY": key})))
}

async fn claude() -> Option<Value> {
    let claude = match config_dir("CLAUDE_CONFIG_DIR", ".claude") {
        Some(home) => read_config(&home.join("settings.json"))
            .await
            .unwrap_or_default(),
        None => Value::Null,
    };
    ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]
        .into_iter()
        .find_map(|name| {
            env(name)
                .or_else(|| nonempty(&claude["env"][name]).map(str::to_owned))
                .map(|value| json!({(name): value}))
        })
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

const PREFERENCES: &str = "cloud-logins.json";
const SAVE_ERROR: &str = "Couldn’t update Cloud login preferences.";

async fn preferences() -> Result<std::collections::BTreeSet<String>, String> {
    let dir = crate::store::config_dir().await.map_err(|_| SAVE_ERROR)?;
    match tokio::fs::read(dir.join(PREFERENCES)).await {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| SAVE_ERROR.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
        Err(_) => Err(SAVE_ERROR.into()),
    }
}

/// Report only whether a Mac login can travel. The CLI may use a nonportable store.
#[tauri::command]
pub async fn cloud_login_settings() -> Result<Value, String> {
    Ok(json!({
        "disabled": preferences().await?,
        "codex": codex().await.is_some(),
        "claude": claude().await.is_some(),
    }))
}

/// These switches govern future transfers. They never sign the user out of the Mac.
#[tauri::command]
pub async fn set_cloud_login_enabled(id: String, enabled: bool) -> Result<(), String> {
    if !matches!(id.as_str(), "claude_code" | "codex" | "github") {
        return Err("This login stays on its machine.".into());
    }
    let _guard = crate::store::lock_across_processes(PREFERENCES)
        .await
        .ok_or(SAVE_ERROR)?;
    let mut disabled = preferences().await?;
    if enabled {
        disabled.remove(&id);
    } else {
        disabled.insert(id);
    }
    let dir = crate::store::config_dir().await.map_err(|_| SAVE_ERROR)?;
    crate::store::write_atomic(
        &dir.join(PREFERENCES),
        serde_json::to_vec(&disabled).map_err(|_| SAVE_ERROR)?,
    )
    .await
    .map_err(|_| SAVE_ERROR.into())
}

/// Respect the sandbox's pinned access policy, including on explicit resume.
pub(super) async fn sync(machine: &str) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let raw = run(&["info", machine, "--json"], 15, FAILED).await?;
    let info: Value = serde_json::from_str(&raw).map_err(|_| FAILED)?;
    if !private_task(&info, machine) {
        return Ok(());
    }
    let name = info["sandbox"]["environment"].as_str().ok_or(FAILED)?;
    let raw = Zeroizing::new(run(&["env", "info", name, "--json"], 15, FAILED).await?);
    let environment: Value = serde_json::from_str(&raw).map_err(|_| FAILED)?;
    let current = &environment["environment"];
    let pinned = info["sandbox"]["environmentVersion"]
        .as_u64()
        .ok_or(FAILED)?;
    if current["latestVersionNumber"] != pinned {
        return Ok(());
    }
    let access = &current["effective"];
    let disabled = preferences().await?;
    let gh = if access["passGithub"] == true && !disabled.contains("github") {
        github().await
    } else {
        None
    };
    let agents = access["passAgentsCredentials"] == true && current["safeForThirdParties"] == false;
    let codex = if agents && !disabled.contains("codex") {
        codex().await
    } else {
        None
    };
    let claude = if agents && !disabled.contains("claude_code") {
        #[cfg(target_os = "macos")]
        let saved = super::claude::saved_login().await?;
        #[cfg(not(target_os = "macos"))]
        let saved = None;
        match saved {
            Some(login) => Some(login),
            None => claude().await,
        }
    } else {
        None
    };
    if gh.is_none() && codex.is_none() && claude.is_none() {
        return Ok(());
    }
    install(
        machine,
        json!({"github":gh, "codex":codex, "claude":claude}),
    )
    .await
}

/// SSH stdin keeps secrets out of command arguments, setup scripts and Boat command history.
pub(super) async fn install(machine: &str, logins: Value) -> Result<(), String> {
    let mut cmd = cli().await?;
    cmd.args([
        "ssh",
        machine,
        "--",
        "python3",
        "-I",
        "-c",
        include_str!("install_logins.py"),
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::null());
    let data = Zeroizing::new(serde_json::to_vec(&logins).map_err(|_| FAILED)?);
    drop(logins);
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    timeout(Duration::from_secs(45), async {
        let mut stdin = child.stdin.take().ok_or(FAILED)?;
        stdin.write_all(&data).await.map_err(|_| FAILED)?;
        drop(stdin);
        match child.wait().await.map_err(|_| FAILED)?.code() {
            Some(0) => Ok(()),
            Some(41) => Err(
                "Couldn’t sign in to GitHub on Cloud. Check gh auth status on this computer."
                    .into(),
            ),
            _ => Err(FAILED.into()),
        }
    })
    .await
    .map_err(|_| FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_carbon_tasks_receive_logins() {
        let machine = "bx_a";
        let info = json!({"sandbox":{
            "id":machine, "access":"owner", "visibility":null, "team":null,
            "monitoring":false, "holdsCreatorLogins":true, "wipePendingUntilRestart":false,
            "labels":{"carbon_task": uuid::Uuid::new_v4().to_string()}
        }});
        assert!(private_task(&info, machine));
        assert!(!private_task(&info, "bx_b"));
        for (field, value) in [
            ("visibility", json!("shared")),
            ("access", json!("member")),
            ("monitoring", json!(true)),
            ("holdsCreatorLogins", json!(false)),
            ("wipePendingUntilRestart", json!(true)),
            ("labels", json!({})),
        ] {
            let mut changed = info.clone();
            changed["sandbox"][field] = value;
            assert!(!private_task(&changed, machine), "{field}");
        }
    }

    #[test]
    fn only_the_active_codex_login_leaves_the_mac() {
        let mut auth = json!({
            "auth_mode":"chatgpt", "OPENAI_API_KEY":"other", "extra":"other",
            "tokens":{"id_token":"id","access_token":"access","account_id":"account",
                      "refresh_token":"private","extra":"other"},
            "last_refresh":"timestamp"
        });
        let copy = codex_login(&auth).unwrap();
        assert_eq!(copy["tokens"]["access_token"], "access");
        assert_eq!(copy["tokens"]["refresh_token"], "");
        assert!(!copy.to_string().contains("other"));
        auth["auth_mode"] = json!("apikey");
        assert_eq!(codex_login(&auth), Some(json!({"OPENAI_API_KEY":"other"})));
        assert!(codex_login(&json!({"tokens":{"refresh_token":"private"}})).is_none());
        assert!(codex_login(&json!({"OPENAI_API_KEY":" "})).is_none());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn sync_from_isolated_mac() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CARBON_LOGIN_FIXTURE").is_some() {
            use super::super::claude::*;
            assert!(cloud_claude_label().await.unwrap().is_none());
            connect_cloud_claude("fixture-claude".into(), " Work ".into())
                .await
                .unwrap();
            assert_eq!(cloud_claude_label().await.unwrap().as_deref(), Some("Work"));
            let err = connect_cloud_claude("fixture-invalid".into(), "Bad".into())
                .await
                .unwrap_err();
            assert!(!err.contains("fixture"));
            assert_eq!(cloud_claude_label().await.unwrap().as_deref(), Some("Work"));
            let home = std::env::home_dir().unwrap();
            assert_eq!(cloud_login_settings().await.unwrap()["codex"], true);
            for id in ["claude_code", "github", "codex"] {
                set_cloud_login_enabled(id.into(), false).await.unwrap();
            }
            sync("bx_fixture").await.unwrap();
            assert!(!home.join("remote/github-ok").exists());
            assert!(!home.join("remote/.codex/auth.json").exists());
            assert_eq!(
                fs::read_to_string(home.join("remote/.claude/settings.json")).unwrap(),
                r#"{"theme":"dark"}"#
            );
            for id in ["claude_code", "github", "codex"] {
                set_cloud_login_enabled(id.into(), true).await.unwrap();
            }
            sync("bx_fixture").await.unwrap();
            forget_cloud_claude().await.unwrap();
            assert!(cloud_claude_label().await.unwrap().is_none());
            return;
        }

        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let remote = root.join("remote");
        fs::create_dir_all(remote.join(".claude")).unwrap();
        fs::write(remote.join(".claude/settings.json"), r#"{"theme":"dark"}"#).unwrap();
        fs::create_dir(root.join(".codex")).unwrap();
        fs::write(
            root.join(".codex/auth.json"),
            r#"{"OPENAI_API_KEY":"fixture-codex","other":true}"#,
        )
        .unwrap();
        let script = |name: &str, body: &str| {
            let path = root.join(name);
            fs::write(&path, format!("#!/bin/sh\nset -eu\n{body}")).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        };
        script(
            "claude",
            r#"
case "$*" in *fixture-*) exit 1 ;; esac
test -z "${ANTHROPIC_API_KEY:-}"
test "$HOME" = "$PWD" || test "$(cd "$HOME" && pwd -P)" = "$(pwd -P)"
if test "$CLAUDE_CODE_OAUTH_TOKEN" != fixture-claude; then
    echo "$CLAUDE_CODE_OAUTH_TOKEN" >&2
    echo '{"is_error":true}'
else
    echo '{"type":"result","subtype":"success","is_error":false}'
fi"#,
        );
        script(
            "gh",
            r#"
case "$2" in
    token) echo fixture-github ;;
    login) test "$(cat)" = fixture-github ;;
    setup-git) touch "$HOME/github-ok" ;;
    *) exit 1 ;;
esac"#,
        );
        script(
            "boat",
            r#"
case "$*" in *fixture-*) exit 1 ;; esac
case "$2" in
    info) echo '{"sandbox":{"id":"bx_fixture","access":"owner","visibility":"private","monitoring":false,"holdsCreatorLogins":true,"wipePendingUntilRestart":false,"environment":"base","environmentVersion":1,"labels":{"carbon_task":"9e1b1f71-2991-4ef6-a1c4-46f23ccf6101"}}}' ;;
    env) echo '{"environment":{"latestVersionNumber":1,"safeForThirdParties":false,"effective":{"passGithub":true,"passAgentsCredentials":true}}}' ;;
    ssh) shift 4; HOME="$HOME/remote" exec "$@" ;;
    *) exit 1 ;;
esac"#,
        );
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("cloud::logins::tests::sync_from_isolated_mac")
            .env_clear()
            .env("HOME", &root)
            .env("CARBON_HOME", root.join("carbon"))
            .env("PATH", format!("{}:/usr/bin:/bin", root.display()))
            .env("ANTHROPIC_API_KEY", "fixture-fallback")
            .env("CARBON_LOGIN_FIXTURE", &root)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(remote.join("github-ok").exists());
        let read = |file| {
            let path = remote.join(file);
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap()
        };
        assert_eq!(
            read(".codex/auth.json"),
            json!({"OPENAI_API_KEY":"fixture-codex"})
        );
        assert_eq!(
            read(".claude/settings.json"),
            json!({"theme":"dark","env":{"CLAUDE_CODE_OAUTH_TOKEN":"fixture-claude"}})
        );
        fs::remove_dir_all(root).unwrap();
    }
}
