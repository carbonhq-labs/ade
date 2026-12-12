use super::{
    agent_path, agents::parser::SessionOptions, codex::rpc::RpcClient, Harness, ProbeCache,
};
use crate::{
    events::ApprovalPolicy,
    models::{Effort, Model, ModelId},
};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{process::Stdio, sync::LazyLock, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
};

static MODELS: LazyLock<ProbeCache<Vec<Model>>> =
    LazyLock::new(|| ProbeCache::new(Duration::from_secs(300)));

/// Vibe calls its edit-only approval policy Accept Edits.
pub fn mode(policy: ApprovalPolicy) -> &'static str {
    match policy {
        ApprovalPolicy::Manual | ApprovalPolicy::Plan => "ask",
        ApprovalPolicy::Auto | ApprovalPolicy::DontAsk => "accept-edits",
        ApprovalPolicy::BypassPermissions => "auto-approve",
    }
}

/// Keep the settings Vibe acknowledged before a later choice failed.
pub(super) fn confirmed_settings(options: &SessionOptions) -> (ModelId, Option<Effort>) {
    let model = options
        .model
        .as_ref()
        .and_then(|s| s.current.clone())
        .map(ModelId::new)
        .unwrap_or_default();
    let effort = options
        .effort
        .as_ref()
        .and_then(|s| s.current.as_deref())
        .and_then(Effort::from_arg);
    (model, effort)
}

/// A manual refresh after setup should pick up newly available models.
pub fn forget() {
    MODELS.forget();
}

/// Read model aliases from Vibe so custom providers work before the first turn.
pub async fn models() -> Vec<Model> {
    MODELS
        .get_or_probe("", probe)
        .await
        .unwrap_or_else(|_| super::agents::list_models(Harness::Vibe))
}

/// Only session/new reports models. Never authenticate or send a prompt from the picker.
async fn probe() -> Result<Vec<Model>> {
    let home = crate::store::get_home_app_dir().await?;
    let cwd = home.join("vibe-probe");
    tokio::fs::create_dir_all(&cwd).await?;
    with_client(&cwd, |client, init| {
        let cwd = cwd.clone();
        async move {
            anyhow::ensure!(
                init.pointer("/agentCapabilities/sessionCapabilities/delete")
                    .is_some(),
                "Vibe cannot remove a temporary session"
            );
            let answer = client
                .request("session/new", json!({"cwd":cwd,"mcpServers":[]}))
                .await?;
            let id = answer["sessionId"]
                .as_str()
                .context("missing Vibe session id")?;
            client
                .request("session/delete", json!({"sessionId":id}))
                .await?;
            Ok(catalog(&answer))
        }
    })
    .await
}

/// Vibe locks the parent to its process. Release the copy before Carbon opens it.
pub async fn fork(live: Option<&RpcClient>, parent: &str, cwd: &str) -> Result<String> {
    let params = json!({"sessionId":parent, "cwd":cwd, "mcpServers":[]});
    if let Some(client) = live {
        return fork_attached(client, parent, params).await;
    }
    with_client(cwd.as_ref(), |client, _| async move {
        client.request("session/resume", params.clone()).await?;
        fork_attached(&client, parent, params).await
    })
    .await
}

async fn fork_attached(client: &RpcClient, parent: &str, params: Value) -> Result<String> {
    let child = client.request("session/fork", params).await?;
    let id = child["sessionId"]
        .as_str()
        .context("missing Vibe fork id")?;
    anyhow::ensure!(
        !id.is_empty() && id != parent,
        "Vibe did not create a new session"
    );
    client
        .request("session/close", json!({"sessionId":id}))
        .await?;
    Ok(id.into())
}

/// Short-lived ACP client for requests outside a running conversation.
async fn with_client<T, F: std::future::Future<Output = Result<T>>>(
    cwd: &std::path::Path,
    run: impl FnOnce(RpcClient, Value) -> F,
) -> Result<T> {
    let bin = crate::binpath::agent_binary(Harness::Vibe).await;
    anyhow::ensure!(bin.is_absolute(), "Vibe isn't installed");
    let mut command = crate::binpath::command(&bin);
    command.env("PATH", agent_path(&bin))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (mut child, _tree) = crate::local_servers::ProcessTree::spawn(&mut command)?;
    let client = RpcClient::new(child.stdin.take().context("missing Vibe stdin")?);
    let mut lines = BufReader::new(child.stdout.take().context("missing Vibe stdout")?).lines();
    let reader = client.clone();
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            reader.accept(&line).await;
        }
        reader.disconnect();
    });
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        let init = client
            .request(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{}}),
            )
            .await?;
        run(client, init).await
    })
    .await;
    if let Some(pid) = child.id() {
        crate::local_servers::kill_descendants(pid).await;
    }
    let _ = child.kill().await;
    result?
}

/// The top-level thinking selector only describes the active model.
fn catalog(answer: &Value) -> Vec<Model> {
    let options = SessionOptions::of(answer);
    let Some(setting) = options.model else {
        return vec![];
    };
    let choices = answer["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["category"] == "model")
        .and_then(|c| c["options"].as_array());
    let mut models: Vec<_> = setting
        .choices
        .iter()
        .map(|choice| {
            let levels = choices
                .into_iter()
                .flatten()
                .find(|c| c["value"] == choice.value)
                .and_then(|c| c.pointer("/_meta/thinking_levels"))
                .and_then(Value::as_array);
            let efforts: Vec<_> = match levels {
                Some(levels) => levels
                    .iter()
                    .filter_map(Value::as_str)
                    .filter_map(Effort::from_arg)
                    .collect(),
                None if setting.current.as_ref() == Some(&choice.value) => options
                    .effort
                    .iter()
                    .flat_map(|s| &s.choices)
                    .filter_map(|c| Effort::from_arg(&c.value))
                    .collect(),
                None => vec![],
            };
            Model {
                id: ModelId::new(choice.value.clone()),
                label: choice.name.clone().unwrap_or_else(|| choice.value.clone()),
                default_effort: options
                    .effort
                    .as_ref()
                    .filter(|_| setting.current.as_ref() == Some(&choice.value))
                    .and_then(|s| s.current.as_deref())
                    .and_then(Effort::from_arg)
                    .filter(|level| efforts.contains(level)),
                efforts,
                arg: choice.value.clone(),
                provider: String::new(),
                accepts_images: true,
                secondary: false,
                supports_fast: false,
            }
        })
        .collect();
    models.sort_by_key(|model| setting.current.as_ref() != Some(&model.arg));
    models
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vibe_controls_match_the_advertised_options() {
        let line = include_str!("agents/fixtures/vibe_turn.jsonl")
            .lines()
            .next()
            .unwrap();
        let reply: Value = serde_json::from_str(line.strip_prefix("<< ").unwrap()).unwrap();
        let result = &reply["result"];
        assert_eq!(
            confirmed_settings(&SessionOptions::of(result)),
            (ModelId::new("test"), Some(Effort::High))
        );
        let models = catalog(result);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].arg, "test");
        assert_eq!(models[0].default_effort, Some(Effort::High));
        assert_eq!(models[1].default_effort, None);
        assert_eq!(models[0].efforts, [Effort::Low, Effort::High]);
        assert_eq!(
            models[1].efforts,
            [Effort::Low, Effort::Medium, Effort::High]
        );
        assert!(models[0].accepts_images && !models[0].supports_fast);
        let modes = SessionOptions::of(result).mode.unwrap();
        for policy in &Harness::Vibe.controls().modes {
            assert!(modes.choices.iter().any(|c| c.value == mode(*policy)));
        }
        assert_eq!(mode(ApprovalPolicy::Manual), "ask");
        assert_eq!(mode(ApprovalPolicy::Auto), "accept-edits");
        assert_eq!(mode(ApprovalPolicy::BypassPermissions), "auto-approve");
        assert_eq!(mode(ApprovalPolicy::Plan), "ask");
        assert_eq!(mode(ApprovalPolicy::DontAsk), "accept-edits");
    }
}
