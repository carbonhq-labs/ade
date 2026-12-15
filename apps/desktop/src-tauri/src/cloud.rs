use crate::{binpath, git, servers};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

#[cfg(target_os = "macos")]
pub(crate) mod claude;
pub(crate) mod logins;

const ROOT: &str = "/home/user/carbon-task";
const CONNECT: &str = "Couldn’t connect to Cloud. Try again.";
const ACCESS: &str = "Check your Cloud sign-in and available credits, then try again.";
const PUSH: &str = "Push this branch to GitHub before starting Cloud.";
const CLEANUP: &str = "Couldn’t delete the unused Cloud machine. Check your Cloud account.";

/// Keep completion across dev port changes, separate from other Carbon homes.
#[tauri::command]
pub async fn cloud_onboarding_complete(finish: bool) -> Result<u8, String> {
    let path = crate::store::get_home_app_dir()
        .await
        .map_err(|e| e.to_string())?
        .join("cloud-onboarding-complete");
    if finish {
        tokio::fs::write(&path, b"2").await.map_err(|e| e.to_string())?;
        return Ok(2);
    }
    match tokio::fs::read(path).await {
        Ok(bytes) if bytes == b"2" => Ok(2),
        Ok(_) => Ok(1),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.to_string()),
    }
}

async fn cli() -> Result<Command, String> {
    let bin = binpath::resolve("boat")
        .await
        .ok_or("Install the Cloud CLI and sign in first.")?;
    let mut command = binpath::command(bin);
    command
        .arg("--no-update")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    Ok(command)
}

/// Neither CLI diagnostics nor setup output should reach the webview. Both can include secrets.
async fn run(args: &[&str], seconds: u64, error: &str) -> Result<String, String> {
    let mut cmd = cli().await?;
    cmd.args(args);
    let out = timeout(Duration::from_secs(seconds), cmd.output())
        .await
        .map_err(|_| format!("Cloud timed out. {error}"))?
        .map_err(|_| error)?;
    if !out.status.success() {
        return Err(error.into());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

struct Source {
    repo: String,
    branch: String,
    commit: String,
}

fn slug(origin: &str) -> Option<&str> {
    let repo = origin.strip_prefix("github.com/")?;
    let (owner, name) = repo.split_once('/')?;
    [owner, name]
        .iter()
        .all(|part| {
            !matches!(*part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
        .then_some(repo)
}

/// Pin the clone to the commit the local checkout knows was pushed.
async fn source(cwd: &str, base: Option<&str>) -> Result<Source, String> {
    let origin = git::github_origin(cwd).await.unwrap_or_default();
    let repo = slug(&origin)
        .ok_or("Choose a project with a GitHub origin.")?
        .to_owned();
    let remote = base.and_then(|name| name.strip_prefix("origin/"));
    let branch = match remote.or(base) {
        Some(name) => name.to_owned(),
        None => git::head_branch(cwd).await.ok_or(PUSH)?,
    };
    let commit = git::resolve_commit(cwd, &format!("refs/remotes/origin/{branch}"))
        .await
        .ok_or(PUSH)?;
    let local = git::resolve_commit(cwd, &format!("refs/heads/{branch}")).await;
    if remote.is_none() && local.as_ref() != Some(&commit) {
        return Err(PUSH.into());
    }
    Ok(Source {
        repo,
        branch,
        commit,
    })
}

fn ready_id(output: &str) -> Option<String> {
    output
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|v| v["event"] == "ready")?["id"]
        .as_str()
        .filter(|s| {
            s.starts_with("bx_") && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
        .map(str::to_owned)
}

async fn start_server(machine: &str) -> Result<(), String> {
    run(
        &[
            "exec",
            machine,
            "--detach",
            r#"exec "$HOME/.local/bin/carbon-serve" --port 7317"#,
        ],
        30,
        CONNECT,
    )
    .await?;
    run(&["exec", machine, "--", "sh", "-c", r#"
        for i in $(seq 1 30); do
            if test -s "$HOME/.carbon/serve-token" && python3 -c 'import socket; socket.create_connection(("127.0.0.1",7317),1)' 2>/dev/null; then exit 0; fi
            sleep 0.5
        done
        exit 1"#], 25, CONNECT).await?;
    Ok(())
}

/// A task uses the checkout directly, so setup runs here once before the agent can start.
async fn configure(machine: &str, source: &Source, server: &str) -> Result<(), String> {
    servers::cloud_progress(
        server,
        &format!("Cloning {} · {}…", source.repo, source.branch),
    );
    run(
        &[
            "exec",
            machine,
            "--timeout",
            "180",
            "--",
            "sh",
            "-ec",
            r#"
        export GIT_TERMINAL_PROMPT=0
        git -c credential.https://github.com.helper='!gh auth git-credential' clone --single-branch --branch "$2" -- "https://github.com/$1.git" "$4" >/dev/null 2>&1
        test "$(git -C "$4" rev-parse HEAD)" = "$3"
        test "$(git -C "$4" branch --show-current)" = "$2"
    "#,
            "carbon",
            &source.repo,
            &source.branch,
            &source.commit,
            ROOT,
        ],
        195,
        "Couldn’t clone the pushed branch. Check GitHub access and sync the project.",
    )
    .await?;
    servers::cloud_progress(server, "Installing Carbon…");
    run(
        &[
            "exec",
            machine,
            "--timeout",
            "120",
            "--",
            "sh",
            "-ec",
            r#"
        curl -fsSL https://carbonhq.sh/install.sh -o /tmp/install-carbon.sh
        CARBON_UPDATING=1 sh /tmp/install-carbon.sh >/dev/null 2>&1
        test -x "$HOME/.local/bin/carbon-serve"
    "#,
        ],
        135,
        "Couldn’t install Carbon on Cloud. Try again.",
    )
    .await?;
    servers::cloud_progress(server, "Checking project setup…");
    run(&["exec", machine, "--timeout", "600", "--", "python3", "-c", r#"
import json, os, pathlib, subprocess, sys
os.chdir(sys.argv[1])
os.environ.update(CARBON_PROJECT_ROOT=os.getcwd(), CARBON_WORKTREE_PATH=os.getcwd())
config = pathlib.Path("carbon.json")
if config.exists():
    task = (json.loads(config.read_text()).get("worktree") or {}).get("setup")
    if task is not None and task.strip():
        subprocess.run(["bash", "-lc", task], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
"#, ROOT], 615, "Project setup failed. Check worktree.setup in carbon.json.").await?;
    servers::cloud_progress(server, "Connecting to Cloud…");
    start_server(machine).await?;
    servers::add_cloud(server, machine).await?;
    servers::server_invoke(server.into(), "add_project".into(), json!({"path": ROOT}))
        .await
        .map_err(|_| "Couldn’t open the Cloud project.")?;
    Ok(())
}

// Only unsent drafts have a cancellation handle. A late Cancel can never delete a sent session.
static DRAFTS: LazyLock<Mutex<HashMap<String, oneshot::Sender<bool>>>> =
    LazyLock::new(Default::default);

pub(crate) fn is_draft(id: &str) -> bool {
    DRAFTS.lock().unwrap().contains_key(id)
}

/// Transfer ownership from the composer to the session before sending the first prompt.
pub(crate) fn claim(id: &str) -> bool {
    DRAFTS
        .lock()
        .unwrap()
        .remove(id)
        .is_some_and(|tx| tx.send(true).is_ok())
}

/// Releases only an unsent task, including one still waiting for creation.
#[tauri::command]
pub async fn discard_cloud(server: String) {
    if let Some(tx) = DRAFTS.lock().unwrap().remove(&server) {
        let _ = tx.send(false);
    }
}

/// Wait for creation even on cancellation so the resulting machine can be deleted by id.
#[tauri::command]
pub async fn prepare_cloud(
    request_id: String,
    cwd: String,
    base: Option<String>,
) -> Result<Value, String> {
    let key = Uuid::parse_str(&request_id).map_err(|_| "Invalid Cloud request.")?;
    let server = format!("cloud-{key}");
    if servers::list_servers().iter().any(|s| s.id == server) {
        return Err("This Cloud task already exists.".into());
    }
    let (tx, mut rx) = oneshot::channel();
    {
        let mut drafts = DRAFTS.lock().unwrap();
        if drafts.contains_key(&server) {
            return Err("Cloud is already starting.".into());
        }
        drafts.insert(server.clone(), tx);
    }
    let prepared = async {
        let source = source(&cwd, base.as_deref()).await?;
        let status = run(&["status", "--json"], 15, ACCESS).await?;
        let account: Value = serde_json::from_str(&status).map_err(|_| ACCESS)?;
        if account["account"]["signedIn"] != true {
            return Err(ACCESS.into());
        }
        if rx.try_recv().is_ok() {
            return Err("Cloud setup cancelled.".into());
        }
        servers::cloud_progress(&server, "Creating a fresh Cloud machine…");
        let label = format!("carbon_task={}", Uuid::new_v4());
        let output = run(
            &[
                "new",
                "--json",
                "--visibility",
                "private",
                "--no-monitoring",
                "--label",
                &label,
            ],
            150,
            ACCESS,
        )
        .await;
        let Some(machine) = output.as_deref().ok().and_then(ready_id) else {
            clean_up(&["delete", "--label", &label, "--yes"]).await?;
            return Err(output.err().unwrap_or_else(|| ACCESS.into()));
        };
        let result = tokio::select! {
            biased;
            _ = &mut rx => Err("Cloud setup cancelled.".to_owned()),
            result = async {
                servers::cloud_progress(&server, "Setting up Cloud logins…");
                logins::sync(&machine).await?;
                configure(&machine, &source, &server).await
            } => result,
        };
        if let Err(e) = result {
            delete(&server, &machine).await?;
            return Err(e);
        }
        let id = server.clone();
        tokio::spawn(async move {
            if matches!(rx.await, Ok(false)) {
                if let Err(e) = delete(&id, &machine).await {
                    eprintln!("{e}");
                }
            }
        });
        Ok(json!({"server":server,"path":ROOT,"branch":source.branch}))
    }
    .await;
    if prepared.is_err() {
        DRAFTS.lock().unwrap().remove(&server);
    }
    prepared
}

/// A cancelled composer no longer has a setup row to show a cleanup error.
async fn clean_up(args: &[&str]) -> Result<(), String> {
    if run(args, 45, CLEANUP).await.is_err() {
        servers::cloud_cleanup_failed(CLEANUP);
        return Err(CLEANUP.into());
    }
    Ok(())
}

async fn delete(server: &str, machine: &str) -> Result<(), String> {
    let removed = servers::remove_server(server.into()).await;
    clean_up(&["delete", machine, "--yes"]).await?;
    removed
}

async fn running(machine: &str) -> Result<bool, String> {
    let state = run(&["info", machine, "--json"], 15, CONNECT).await?;
    let info: Value = serde_json::from_str(&state).map_err(|_| CONNECT)?;
    Ok(matches!(
        info["sandbox"]["state"].as_str(),
        Some("idle" | "running" | "busy")
    ))
}

/// A network interruption can drop the tunnel to a machine that is still running.
pub(crate) async fn resume(machine: &str) -> Result<(), String> {
    if !running(machine).await? {
        run(
            &["resume", machine],
            120,
            "Couldn’t resume Cloud. Check your account.",
        )
        .await?;
    }
    logins::sync(machine).await?;
    start_server(machine).await
}

pub(crate) struct Forward {
    pub url: String,
    pub token: String,
    _child: Child,
}

/// Listing first keeps reconnects and app launches from waking a stopped machine.
pub(crate) async fn forward(machine: &str) -> Result<Forward, String> {
    if !running(machine).await? {
        return Err("Resume Cloud to continue this task.".into());
    }
    let raw = run(
        &[
            "exec",
            machine,
            "--json",
            "--",
            "cat",
            "/home/user/.carbon/serve-token",
        ],
        15,
        CONNECT,
    )
    .await?;
    let reply: Value = serde_json::from_str(&raw).map_err(|_| CONNECT)?;
    let token = reply["stdout"].as_str().ok_or(CONNECT)?.trim().to_owned();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CONNECT.into());
    }
    let addr = TcpListener::bind(("127.0.0.1", 0))
        .await
        .and_then(|s| s.local_addr())
        .map_err(|_| CONNECT)?;
    let mut child = cli()
        .await?
        .args([
            "forward",
            machine,
            "--remote",
            "7317",
            "--local",
            &addr.port().to_string(),
        ])
        .stdout(Stdio::null())
        .spawn()
        .map_err(|_| CONNECT)?;
    for _ in 0..100 {
        sleep(Duration::from_millis(100)).await;
        if child.try_wait().map_err(|_| CONNECT)?.is_some() {
            return Err(CONNECT.into());
        }
        if TcpStream::connect(addr).await.is_ok() {
            return Ok(Forward {
                url: format!("ws://{addr}"),
                token,
                _child: child,
            });
        }
    }
    Err(CONNECT.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_github_repositories() {
        assert_eq!(
            slug("github.com/carbonhq-labs/ade"),
            Some("carbonhq-labs/ade")
        );
        for origin in [
            "example.com/org/repo",
            "github.com/../repo",
            "github.com/o/r/extra",
            "github.com/o/r?token",
        ] {
            assert_eq!(slug(origin), None);
        }
    }

    #[tokio::test]
    async fn only_a_pushed_head_or_an_explicit_remote_base() {
        let path = std::env::temp_dir().join(format!("cloud-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let cwd = path.to_str().unwrap();
        let git = |args: &[&str]| {
            let result = std::process::Command::new("git")
                .args([
                    "-c",
                    "user.email=test@example.com",
                    "-c",
                    "user.name=Test",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .current_dir(&path)
                .output()
                .unwrap();
            assert!(result.status.success());
        };
        git(&["init", "-b", "topic"]);
        git(&["remote", "add", "origin", "git@github.com:org/sample.git"]);
        git(&["commit", "--allow-empty", "-m", "pushed"]);
        assert!(source(cwd, None).await.is_err());
        git(&["update-ref", "refs/remotes/origin/topic", "HEAD"]);
        let pushed = source(cwd, None).await.unwrap();
        assert_eq!(pushed.repo, "org/sample");
        git(&["commit", "--allow-empty", "-m", "local"]);
        assert!(source(cwd, None).await.is_err());
        let explicit = source(cwd, Some("origin/topic")).await.unwrap();
        assert_eq!(explicit.commit, pushed.commit);
        assert_eq!(explicit.branch, "topic");
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn only_a_ready_machine() {
        assert_eq!(
            ready_id("{\"event\":\"starting\"}\n{\"event\":\"ready\",\"id\":\"bx_123\"}")
                .as_deref(),
            Some("bx_123")
        );
        assert_eq!(ready_id(r#"{"event":"starting","id":"bx_123"}"#), None);
    }

    #[tokio::test]
    async fn sent_tasks_survive_late_cancel() {
        let id = format!("cloud-{}", Uuid::new_v4());
        let (tx, rx) = oneshot::channel();
        DRAFTS.lock().unwrap().insert(id.clone(), tx);
        assert!(claim(&id));
        assert!(!claim(&id));
        discard_cloud(id).await;
        assert!(rx.await.unwrap());
    }

    #[tokio::test]
    #[ignore = "requires a dedicated, disposable machine and an isolated CARBON_HOME"]
    async fn cloud_smoke() {
        let machine = std::env::var("CARBON_TEST_CLOUD_ID").unwrap();
        assert!(std::env::var_os("CARBON_HOME").is_some());
        let server = format!("cloud-{}", Uuid::new_v4());
        let source = Source {
            repo: "octocat/Hello-World".into(),
            branch: "master".into(),
            commit: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d".into(),
        };
        logins::install(
            &machine,
            json!({
                "codex": {"OPENAI_API_KEY":"test-only"},
                "claude": {"CLAUDE_CODE_OAUTH_TOKEN":"test-only"},
            }),
        )
        .await
        .unwrap();
        configure(&machine, &source, &server).await.unwrap();
        let accounts =
            servers::server_invoke(server.clone(), "agent_accounts".into(), json!({"cwd":ROOT}))
                .await
                .unwrap();
        for harness in ["codex", "claude_code"] {
            assert!(
                accounts
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|a| a["harness"] == harness && a["accounts"][0]["state"] == "logged_in"),
                "{harness} missing from Cloud"
            );
        }
        let branches =
            servers::server_invoke(server.clone(), "list_branches".into(), json!({"cwd":ROOT}))
                .await
                .unwrap();
        assert_eq!(branches["current"], source.branch);
        let projects = servers::server_invoke(server.clone(), "list_projects".into(), json!({}))
            .await
            .unwrap();
        assert_eq!(projects[0]["path"], ROOT);
        servers::remove_server(server).await.unwrap();
    }
}
