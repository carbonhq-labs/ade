//! Any ACP agent, run as data.
//!
//! fx and grok are hand-written because each has extensions worth driving. This
//! is the other road: an agent named by the ACP registry (or added by the
//! reader) is started from its catalog entry and spoken to in standard ACP
//! alone — `initialize`, `session/new`, `session/load`/`resume`,
//! `session/prompt`, `session/cancel`, `session/set_config_option` and
//! `session/request_permission`. What an agent can do is read off its own
//! `initialize` reply rather than a table.
//!
//! Measured against Devin 3000.11.92 (`devin acp`):
//! - **The agent mints the session id**, so it rides `thread_id` as fx's does.
//! - **`session/load` replays the whole conversation** as updates. They arrive
//!   before the load answers, and the read loop maps nothing until the session
//!   is open, so Carbon's own log stays the only copy drawn.
//! - **Models and modes ride `session/new`'s `configOptions`**, never
//!   `initialize`, and Devin persists a session on `session/new` — so they are
//!   learned from the first live session rather than probed for.
//! - **Permission request ids are strings**, which [`RequestId`] carries.
//!
//! [`RequestId`]: crate::harness::codex::rpc::RequestId

pub mod catalog;
pub mod mapper;
pub mod parser;

use crate::events::{AgentEventPayload, ApprovalPolicy};
use crate::harness::claude_code::commands::SlashCommand;
use crate::harness::claude_code::permissions::{rpc_request_id, PendingPermissions};
use crate::harness::codex::rpc::{Incoming, RequestId, RpcClient};
use crate::harness::{mentions_any, read_stderr, record_failure, Harness};
use crate::models::{Effort, Model, ModelId};
use crate::session::{QueuedMessages, Session, StatusTracker, Transport};
use crate::sink::Sink;
use crate::store::next_seq_by_session_id;
use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::process::Stdio;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::ChildStdout,
    sync::Mutex,
};
use ts_rs::TS;

use parser::{AcpEvent, SessionOptions, SessionUpdate, Setting};

const PROTOCOL_VERSION: u64 = 1;
/// Opening a session can start the agent's MCP servers before it answers.
const OPEN_TIMEOUT: Duration = Duration::from_secs(120);
/// A browser sign-in waits on the reader.
const AUTH_TIMEOUT: Duration = Duration::from_secs(300);

/// What an agent's sessions were last seen able to be set to, by agent id.
static LEARNED: LazyLock<std::sync::Mutex<HashMap<String, SessionOptions>>> =
    LazyLock::new(Default::default);
/// Slash commands by `<agent id>\0<cwd>`, published by live sessions.
static COMMANDS: LazyLock<std::sync::Mutex<HashMap<String, Vec<SlashCommand>>>> =
    LazyLock::new(Default::default);
/// Modes picked for a session before its child exists, by Carbon session id.
static PENDING_MODES: LazyLock<std::sync::Mutex<HashMap<String, String>>> =
    LazyLock::new(Default::default);

static REMEMBERED_OPTIONS: LazyLock<std::sync::Mutex<HashMap<String, BTreeMap<String, String>>>> =
    LazyLock::new(Default::default);

static PENDING_OPTIONS: LazyLock<std::sync::Mutex<HashMap<String, BTreeMap<String, String>>>> =
    LazyLock::new(Default::default);

static REJECTIONS: LazyLock<std::sync::Mutex<HashMap<String, BTreeMap<String, String>>>> =
    LazyLock::new(Default::default);

/// The connection every write is addressed to.
#[derive(Clone, Debug)]
pub struct AcpSession {
    pub client: RpcClient,
    /// The agent's own session id.
    pub id: String,
    pub harness: Harness,
    carbon_session_id: String,
    prompt_id: Arc<std::sync::Mutex<Option<i64>>>,
    /// Where the session's settings stand and what they may be set to.
    options: Arc<std::sync::Mutex<SessionOptions>>,
}

fn agent_id(harness: Harness) -> Result<&'static str> {
    match harness {
        Harness::Vibe => Ok("builtin:vibe"),
        Harness::Acp(id) => Ok(id),
        other => bail!("{} is not an ACP agent", other.label()),
    }
}

/// Spawns an ACP agent and opens or reloads its session.
#[allow(clippy::too_many_arguments)]
pub async fn init(
    session_id: &str,
    harness: Harness,
    model: Option<&Model>,
    effort: Option<Effort>,
    permission_mode: ApprovalPolicy,
    cwd: &str,
    session_cwd: &str,
    is_new_session: bool,
    app: &Sink,
    mcp: &crate::mcp::proxy::SessionProxy,
) -> Result<Session> {
    let id = agent_id(harness)?;
    let seq_start = if is_new_session {
        0
    } else {
        next_seq_by_session_id(session_id).await?
    };

    let launch = if harness == Harness::Vibe {
        catalog::Launch {
            program: crate::binpath::agent_binary(harness).await,
            args: vec![],
            env: BTreeMap::new(),
            package: None,
        }
    } else {
        catalog::launch(id).await?
    };
    // A custom agent's own PATH leads, so tool dirs its owner named still win.
    let path = match catalog::env_path(&launch.env).filter(|p| !p.is_empty()) {
        Some(own) => {
            let inherited = crate::harness::agent_path(&launch.program);
            let dirs = std::env::split_paths(own).chain(std::env::split_paths(&inherited));
            std::env::join_paths(dirs)
                .context("invalid custom agent PATH")?
                .to_string_lossy()
                .into_owned()
        }
        None => crate::harness::agent_path(&launch.program),
    };
    let mut command = crate::binpath::command(&launch.program);
    command
        .args(&launch.args)
        .envs(&launch.env)
        .env("PATH", path)
        .env("CARBON_SESSION_ID", session_id)
        .envs(crate::worktree_setup::child_env(session_id).await);
    if let Some(endpoint) = crate::orchestration::child_endpoint() {
        command.env("CARBON_ENDPOINT", endpoint);
    }

    command
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::provider_connections::configure(&mut command, Some(harness)).await;
    let (mut child, _process_tree) = crate::local_servers::ProcessTree::spawn_agent(&mut command)
        .with_context(|| format!("couldn't start {}", harness.label()))?;

    let stdin = child.stdin.take().context("failed to take stdin")?;
    let stdout = child.stdout.take().context("failed to take stdout")?;
    let stderr = child.stderr.take().context("failed to take stderr")?;

    let client = RpcClient::new(stdin);
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let pending: PendingPermissions = Default::default();
    let seq = Arc::new(AtomicU64::new(seq_start));
    let status: Arc<Mutex<StatusTracker>> = Arc::new(Mutex::new(StatusTracker::default()));
    let queued: QueuedMessages = Arc::new(Mutex::new(Vec::new()));

    let handles = ReaderHandles {
        client: client.clone(),
        session_id: session_id.to_string(),
        session_cwd: session_cwd.to_string(),
        harness,
        pending: pending.clone(),
        app: app.clone(),
    };
    tokio::spawn({
        let (status, queued, seq) = (status.clone(), queued.clone(), seq.clone());
        async move {
            let exit_id = handles.session_id.clone();
            let exit_app = handles.app.clone();
            if let Err(error) = read_stdout(stdout, handles, ready_rx, status.clone(), queued.clone(), seq.clone()).await {
                eprintln!("Failed to read ACP agent stdout: {error}");
            }
            crate::session::settle_dead_child(&exit_id, harness, &seq, &status, &queued,
                "ACP agent stopped before the turn finished", &exit_app).await;
        }
    });
    tokio::spawn(async move {
        if let Err(error) = read_stderr(harness, stderr).await {
            eprintln!("Failed to read ACP agent stderr: {error}");
        }
    });

    if let Some(package) = launch.package {
        let event = mapper::Mapper::new(session_id.into(), harness, seq.clone()).synthesize(
            AgentEventPayload::Notice {
                text: format!("Starting {package}. First launch downloads it if it is not cached."),
                model: None,
            },
        );
        app.emit("agent_event", &event)?;
        if is_new_session {
            if let Err(error) = crate::store::append_session_event(session_id, event).await {
                eprintln!("[acp launch notice write err] {error:#}");
            }
        }
    }

    let opened = match open_session(&client, session_id, session_cwd, is_new_session, mcp).await {
        Ok(opened) => opened,
        Err(error) => {
            // The agent may have started MCP servers of its own by now.
            if let Some(root) = child.id() {
                crate::local_servers::kill_descendants(root).await;
            }
            let _ = child.kill().await;
            return Err(error.context(format!("{} could not open the session", harness.label())));
        }
    };

    let session = AcpSession {
        client,
        id: opened.0,
        harness,
        carbon_session_id: session_id.into(),
        prompt_id: Arc::new(std::sync::Mutex::new(None)),
        options: Arc::new(std::sync::Mutex::new(opened.1)),
    };
    let applied: Result<()> = async {
        let indexed = crate::store::get_session_index_item(session_id).await?;
        let (attached_tx, attached_rx) = tokio::sync::oneshot::channel();
        ready_tx.send((session.clone(), attached_tx)).map_err(|_| anyhow::anyhow!("The agent disconnected while opening the session"))?;
        attached_rx.await.context("The agent disconnected while opening the session")?;
        learn(&session, app);
        let mut values = indexed.as_ref().and_then(|i| i.pending_agent_config.clone()).unwrap_or_default();
        values.extend(PENDING_OPTIONS.lock().unwrap().get(session_id).cloned().unwrap_or_default());
        if let Some(model) = model.filter(|m| !m.arg.is_empty() && !options(&session).iter().any(|o| o.category.as_deref() == Some("model") && values.contains_key(&o.id))) {
            set_model(&session, model, app).await?;
        }
        if let Some(effort) = effort {
            set_effort(&session, effort, app).await?;
        }
        if harness == Harness::Vibe {
            set_mode(&session, crate::harness::vibe::mode(permission_mode), app).await?;
            return persist_options(&session).await;
        }
        let mode = PENDING_MODES.lock().unwrap().get(session_id).cloned();
        if let Some(mode) = &mode { set_mode(&session, mode, app).await?; }
        let mut remembered = indexed.as_ref().map(|item| item.agent_config.clone()).unwrap_or_default();
        if let Some(item) = &indexed {
            for option in options(&session) {
                let value = match option.category.as_deref() {
                    Some("model") if !item.model.is_unset() => Some(item.model.to_string()),
                    Some("mode") => item.agent_mode.clone(),
                    _ => None,
                };
                if let Some(value) = value { remembered.entry(option.id).or_insert(value); }
            }
        }
        for option in options(&session) {
            if matches!(option.category.as_deref(), Some("model")) && model.is_some()
                || matches!(option.category.as_deref(), Some("thought_level")) && effort.is_some()
                || matches!(option.category.as_deref(), Some("mode")) && mode.is_some() {
                remembered.remove(&option.id);
            }
        }
        remembered.extend(REMEMBERED_OPTIONS.lock().unwrap().get(session_id).cloned().unwrap_or_default());
        let mut selections = remembered;
        selections.extend(values.clone());
        let mut selections: Vec<_> = selections.into_iter().collect();
        selections.sort_by_key(|(id, _)| option_priority(&session, id));
        for (config_id, value) in &selections {
            if let Err(error) = set_option(&session, config_id, value, app).await {
                if values.contains_key(config_id) {
                    REJECTIONS.lock().unwrap().entry(session_id.into()).or_default().insert(config_id.clone(), format!("{error:#}"));
                    app.emit("models_changed", json!({"harness": harness}))?;
                    return Err(error);
                }
                let event = mapper::Mapper::new(session_id.into(), harness, seq.clone()).synthesize(AgentEventPayload::Notice {
                    text: format!("{} no longer accepts {value} for {config_id}. Using its default. {error}", harness.label()), model: None,
                });
                app.emit("agent_event", &event)?;
                crate::store::append_session_event(session_id, event).await?;
            }
        }
        let acknowledged = options(&session);
        for (id, value) in &values {
            if !acknowledged.iter().any(|o| o.id == *id && o.current_value.as_deref() == Some(value)) {
                let message = format!("The agent changed setting {id} while applying your selections. Your prompt was not sent.");
                REJECTIONS.lock().unwrap().entry(session_id.into()).or_default().insert(id.clone(), message.clone());
                app.emit("models_changed", json!({"harness": harness}))?;
                bail!(message);
            }
        }
        persist_options(&session).await?;
        crate::store::clear_pending_agent_config(session_id, None).await?;
        Ok(())
    }.await;
    if let Err(error) = applied {
        if let Some(root) = child.id() {
            crate::local_servers::kill_descendants(root).await;
        }
        let _ = child.kill().await;
        if harness == Harness::Vibe {
            let (model, effort) =
                crate::harness::vibe::confirmed_settings(&session.options.lock().unwrap());
            // A failed startup leaves no live child to enforce the requested stance on retry.
            crate::store::touch_session_index_item(
                session_id, model, effort, ApprovalPolicy::Manual, false,
            ).await?;
            bail!("Vibe could not apply your selection. Your prompt was not sent. {error:#}");
        }
        return Err(error.context("Your selection could not be applied. Your prompt was not sent"));
    }
    PENDING_OPTIONS.lock().unwrap().remove(session_id);
    REMEMBERED_OPTIONS.lock().unwrap().remove(session_id);
    REJECTIONS.lock().unwrap().remove(session_id);
    PENDING_MODES.lock().unwrap().remove(session_id);
    let acknowledged_model = session
        .options
        .lock()
        .unwrap()
        .model
        .as_ref()
        .and_then(|s| s.current.clone());

    Ok(Session {
        mcp: None,
        id: session_id.to_string(),
        child,
        #[cfg(windows)]
        process_tree: Some(Arc::new(_process_tree)),
        stdin: Transport::Acp(session),
        harness,
        model: acknowledged_model.map(ModelId::new).unwrap_or_default(),
        effort,
        permission_mode,
        fast: false,
        seq,
        status,
        pending_permissions: pending,
        queued,
    })
}

/// Rejects unsupported wire versions before any session can be created.
fn validate_initialize(reply: &Value) -> Result<()> {
    match reply.get("protocolVersion").and_then(Value::as_u64) {
        Some(PROTOCOL_VERSION) => {}
        Some(version) => {
            bail!("The agent speaks ACP v{version}. Carbon supports ACP v{PROTOCOL_VERSION}.")
        }
        None => bail!(
            "The agent sent an invalid initialize reply: protocolVersion is missing or invalid."
        ),
    }
    anyhow::ensure!(
        reply.get("agentCapabilities").is_some_and(Value::is_object),
        "The agent sent invalid capabilities."
    );
    Ok(())
}

/// Raw agent settings for a live session, including legacy model and mode lists.
pub fn options(session: &AcpSession) -> Vec<parser::ConfigOption> {
    option_list(&session.options.lock().unwrap())
}

fn option_list(options: &SessionOptions) -> Vec<parser::ConfigOption> {
    let mut result = options.configs.clone();
    for (category, name, slot) in [
        ("model", "Model", &options.model),
        ("mode", "Mode", &options.mode),
        ("thought_level", "Thinking", &options.effort),
    ] {
        if !result
            .iter()
            .any(|c| c.category.as_deref() == Some(category))
        {
            if let Some(setting) = slot {
                result.push(parser::ConfigOption {
                    id: setting
                        .config_id
                        .clone()
                        .unwrap_or_else(|| format!("${category}")),
                    name: name.into(),
                    description: None,
                    category: Some(category.into()),
                    current_value: setting.current.clone(),
                    options: setting.choices.clone(),
                    pending_value: None,
                    rejection: None,
                });
            }
        }
    }
    result
}

async fn persist_options(session: &AcpSession) -> Result<()> {
    let offered = options(session);
    let values: BTreeMap<String, String> = offered
        .iter()
        .filter(|o| {
            matches!(
                o.category.as_deref(),
                Some("model" | "mode" | "thought_level")
            )
        })
        .filter_map(|o| o.current_value.clone().map(|value| (o.id.clone(), value)))
        .collect();
    let model = offered
        .iter()
        .find(|o| o.category.as_deref() == Some("model"))
        .and_then(|o| o.current_value.clone())
        .map(ModelId::new)
        .unwrap_or_default();
    crate::store::replace_session_agent_config(
        &session.carbon_session_id,
        values,
        model,
        current_mode(session),
    )
    .await
}

/// An empty published catalog differs from an agent Carbon has never opened.
pub fn has_learned_options(harness: Harness) -> bool {
    agent_id(harness).ok().is_some_and(|id| LEARNED.lock().unwrap().contains_key(id))
}

/// Last observed options are a hint until a new session confirms them.
pub fn learned_options(harness: Harness) -> Vec<parser::ConfigOption> {
    agent_id(harness)
        .ok()
        .and_then(|id| LEARNED.lock().unwrap().get(id).map(option_list))
        .unwrap_or_default()
}

/// Keeps a new session's picks until its agent has advertised its options.
pub fn hold_option(session_id: &str, config_id: &str, value: &str, remembered: bool) {
    if let Some(rejected) = REJECTIONS.lock().unwrap().get_mut(session_id) {
        rejected.remove(config_id);
    }
    let pending = if remembered {
        &REMEMBERED_OPTIONS
    } else {
        &PENDING_OPTIONS
    };
    pending
        .lock()
        .unwrap()
        .entry(session_id.into())
        .or_default()
        .insert(config_id.into(), value.into());
}

fn option_priority(session: &AcpSession, id: &str) -> u8 {
    match options(session)
        .iter()
        .find(|o| o.id == id)
        .and_then(|o| o.category.as_deref())
    {
        Some("model") => 0,
        Some("mode") => 1,
        Some("thought_level") => 2,
        _ => 3,
    }
}

/// Restores agent defaults after a rejected deferred selection.
pub fn reset_options(session_id: &str, config_id: Option<&str>) {
    for store in [&*PENDING_OPTIONS, &*REMEMBERED_OPTIONS, &*REJECTIONS] {
        let mut pending = store.lock().unwrap();
        if let Some(id) = config_id {
            if let Some(values) = pending.get_mut(session_id) {
                values.remove(id);
            }
        } else {
            pending.remove(session_id);
        }
    }
    if config_id.is_none() || config_id == Some("$mode") {
        PENDING_MODES.lock().unwrap().remove(session_id);
    }
}

/// A stopped session keeps its own values while borrowing only learned choices.
pub fn saved_options(item: &crate::store::SessionIndexItem) -> Vec<parser::ConfigOption> {
    let mut offered = learned_options(item.harness);
    for option in &mut offered {
        option.current_value =
            item.agent_config.get(&option.id).cloned().or_else(|| {
                match option.category.as_deref() {
                    Some("model") if !item.model.is_unset() => Some(item.model.to_string()),
                    Some("mode") => item.agent_mode.clone(),
                    _ => None,
                }
            });
    }
    for (category, name, value) in [
        (
            "model",
            "Model",
            (!item.model.is_unset()).then(|| item.model.to_string()),
        ),
        ("mode", "Mode", item.agent_mode.clone()),
    ] {
        if !offered
            .iter()
            .any(|o| o.category.as_deref() == Some(category))
        {
            if let Some(value) = item
                .agent_config
                .get(&format!("${category}"))
                .cloned()
                .or(value)
            {
                offered.push(parser::ConfigOption {
                    id: format!("${category}"),
                    name: name.into(),
                    category: Some(category.into()),
                    description: None,
                    current_value: Some(value.clone()),
                    options: vec![parser::ConfigChoice {
                        value,
                        name: None,
                        description: None,
                    }],
                    pending_value: None,
                    rejection: None,
                });
            }
        }
    }
    let mut pending = item.pending_agent_config.clone().unwrap_or_default();
    pending.extend(
        PENDING_OPTIONS
            .lock()
            .unwrap()
            .get(&item.session_id)
            .cloned()
            .unwrap_or_default(),
    );
    let rejected = REJECTIONS
        .lock()
        .unwrap()
        .get(&item.session_id)
        .cloned()
        .unwrap_or_default();
    for (id, value) in pending {
        let index = offered
            .iter()
            .position(|option| option.id == id)
            .unwrap_or_else(|| {
                offered.push(parser::ConfigOption {
                    id: id.clone(),
                    name: id.clone(),
                    category: None,
                    description: None,
                    current_value: None,
                    options: vec![],
                    pending_value: None,
                    rejection: None,
                });
                offered.len() - 1
            });
        offered[index].pending_value = Some(value);
        offered[index].rejection = rejected.get(&id).cloned();
    }
    offered
}

/// Applies an agent's raw option value without interpreting vendor-specific levels.
pub async fn set_option(
    session: &AcpSession,
    config_id: &str,
    value: &str,
    app: &Sink,
) -> Result<()> {
    let config = options(session)
        .into_iter()
        .find(|o| o.id == config_id)
        .with_context(|| {
            format!(
                "{} no longer offers setting {config_id}",
                session.harness.label()
            )
        })?;
    anyhow::ensure!(
        config.options.iter().any(|c| c.value == value),
        "{} no longer offers {} for {}",
        session.harness.label(),
        value,
        config.name
    );
    if !config_id.starts_with('$') {
        if config.current_value.as_deref() == Some(value) {
            return Ok(());
        }
        let answer = session
            .client
            .request(
                "session/set_config_option",
                json!({"sessionId": session.id, "configId": config_id, "value": value}),
            )
            .await?;
        let next = if answer.get("configOptions").is_some() {
            SessionOptions::of(&answer)
        } else {
            let mut next = session.options.lock().unwrap().clone();
            if let Some(option) = next.configs.iter_mut().find(|o| o.id == config_id) {
                option.current_value = Some(value.into());
            }
            SessionOptions::from_configs(&next.configs)
        };
        anyhow::ensure!(
            next.configs
                .iter()
                .any(|o| o.id == config_id && o.current_value.as_deref() == Some(value)),
            "{} did not apply {}: {value}",
            session.harness.label(),
            config.name
        );
        *session.options.lock().unwrap() = next;
        persist_options(session).await?;
        learn(session, app);
        return Ok(());
    }
    let which = match config.category.as_deref() {
        Some("model") => Which::Model,
        Some("mode") => Which::Mode,
        Some("thought_level") => Which::Effort,
        _ => bail!("This setting is not supported in Carbon's composer."),
    };
    set(session, which, value, app).await
}

#[cfg(test)]
mod lifecycle_tests;

/// `initialize`, then `session/new`, `session/resume` or `session/load`.
/// Answers the agent's session id and what the session can be set to.
async fn open_session(
    client: &RpcClient,
    session_id: &str,
    session_cwd: &str,
    is_new_session: bool,
    mcp: &crate::mcp::proxy::SessionProxy,
) -> Result<(String, SessionOptions)> {
    let init = client
        .request_within(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                // No `fs`, no `terminal`: the agent reads, writes and runs
                // through its own tools, and advertising either invites
                // requests this build cannot serve.
                "clientCapabilities": {},
                "clientInfo": {"name": "carbon", "title": "Carbon", "version": env!("CARGO_PKG_VERSION")},
            }),
            OPEN_TIMEOUT,
        )
        .await?;
    validate_initialize(&init)?;
    let caps = &init["agentCapabilities"];
    let mcp_servers = mcp.acp(caps.pointer("/mcpCapabilities/http").and_then(Value::as_bool) == Some(true))?;
    let auth_methods = init.get("authMethods").cloned().unwrap_or(json!([]));

    if is_new_session {
        let params = json!({"cwd": session_cwd, "mcpServers": mcp_servers});
        let answer = with_auth(client, &auth_methods, "session/new", params).await?;
        let id = answer
            .get("sessionId")
            .and_then(Value::as_str)
            .context("session/new answered with no session id")?
            .to_string();
        // Before the first prompt, so a child dying mid-turn leaves a session
        // to reopen rather than one that silently starts over.
        crate::store::set_session_thread_id(session_id, &id).await?;
        return Ok((id, SessionOptions::of(&answer)));
    }

    let recorded = crate::store::get_session_index_item(session_id)
        .await?
        .and_then(|item| item.thread_id)
        .context("this session has no agent session to reopen")?;
    // `resume` where the agent offers it: it restores without replaying.
    let method = if caps.pointer("/sessionCapabilities/resume").is_some() {
        "session/resume"
    } else if caps.get("loadSession").and_then(Value::as_bool) == Some(true) {
        "session/load"
    } else {
        bail!("this agent cannot reopen a session it ran before");
    };
    let params = json!({"sessionId": recorded, "cwd": session_cwd, "mcpServers": mcp_servers});
    let answer = with_auth(client, &auth_methods, method, params).await?;
    Ok((recorded, SessionOptions::of(&answer)))
}

/// Sends `method`, signing in through ACP's `authenticate` once where the agent
/// refuses for want of it.
///
/// Only a method the agent runs itself (no `type`, or `"agent"`) is tried — a
/// browser login like Devin's. A terminal method wants a terminal this pipe has
/// not got, so the agent's own refusal stands and says what to do.
async fn with_auth(
    client: &RpcClient,
    methods: &Value,
    method: &str,
    params: Value,
) -> Result<Value> {
    let first = client
        .request_within(method, params.clone(), OPEN_TIMEOUT)
        .await;
    let Err(err) = first else {
        return first;
    };
    let message = format!("{err:#}");
    if !(message.contains("code -32000")
        || mentions_any(&message, &["authenticat", "log in", "sign in"]))
    {
        return Err(err);
    }
    let Some(auth) = methods
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| matches!(m.get("type").and_then(Value::as_str), None | Some("agent")))
    else {
        return Err(err.context("Sign in through the agent in a terminal, then retry in Carbon."));
    };
    let method_id = auth
        .get("id")
        .and_then(Value::as_str)
        .context("an auth method with no id")?;
    client
        .request_within("authenticate", json!({"methodId": method_id}), AUTH_TIMEOUT)
        .await
        .context("signing in to the agent")?;
    client.request_within(method, params, OPEN_TIMEOUT).await
}

/// Records what this session can be set to, telling the composer where the
/// answer changed what it draws.
fn learn(session: &AcpSession, app: &Sink) {
    let Ok(id) = agent_id(session.harness) else {
        return;
    };
    let options = session.options.lock().unwrap().clone();
    LEARNED.lock().unwrap().insert(id.to_string(), options);
    // Each session owns its current values even when another session matches them.
    if let Err(err) = app.emit("models_changed", json!({"harness": session.harness})) {
        eprintln!("[acp models_changed emit err] {err}");
    }
}

#[derive(Clone, Copy)]
enum Which {
    Model,
    Mode,
    Effort,
}

fn setting(options: &SessionOptions, which: Which) -> Option<&Setting> {
    match which {
        Which::Model => options.model.as_ref(),
        Which::Mode => options.mode.as_ref(),
        Which::Effort => options.effort.as_ref(),
    }
}

/// Moves one setting on a live session, and keeps the answer it gives back.
async fn set(session: &AcpSession, which: Which, value: &str, app: &Sink) -> Result<()> {
    let (config_id, current) = {
        let options = session.options.lock().unwrap();
        let setting = setting(&options, which);
        (
            setting.and_then(|s| s.config_id.clone()),
            setting.and_then(|s| s.current.clone()),
        )
    };
    if current.as_deref() == Some(value) {
        return Ok(());
    }

    match (config_id, which) {
        (Some(config_id), _) => {
            let answer = session
                .client
                .request(
                    "session/set_config_option",
                    json!({"sessionId": session.id, "configId": config_id, "value": value}),
                )
                .await?;
            let next = SessionOptions::of(&answer);
            if answer.get("configOptions").is_some() {
                let current = setting(&next, which).and_then(|s| s.current.as_deref());
                anyhow::ensure!(
                    current == Some(value),
                    "{} did not apply the selected setting {value}",
                    session.harness.label()
                );
                *session.options.lock().unwrap() = next;
            } else {
                note_current(session, which, value);
            }
        }
        // The older forms, for agents that publish `modes`/`models` alone.
        (None, Which::Mode) => {
            session
                .client
                .request(
                    "session/set_mode",
                    json!({"sessionId": session.id, "modeId": value}),
                )
                .await?;
            note_current(session, which, value);
        }
        (None, Which::Model) => {
            session
                .client
                .request(
                    "session/set_model",
                    json!({"sessionId": session.id, "modelId": value}),
                )
                .await?;
            note_current(session, which, value);
        }
        (None, Which::Effort) => bail!("{} takes no effort setting", session.harness.label()),
    }
    persist_options(session).await?;
    learn(session, app);
    Ok(())
}

fn note_current(session: &AcpSession, which: Which, value: &str) {
    let mut options = session.options.lock().unwrap();
    let slot = match which {
        Which::Model => &mut options.model,
        Which::Mode => &mut options.mode,
        Which::Effort => &mut options.effort,
    };
    let config_id = slot.as_ref().and_then(|s| s.config_id.clone());
    if let Some(setting) = slot {
        setting.current = Some(value.to_string());
    }
    if let Some(config_id) = config_id {
        if let Some(config) = options.configs.iter_mut().find(|c| c.id == config_id) {
            config.current_value = Some(value.to_string());
        }
    }
}

pub async fn set_model(session: &AcpSession, model: &Model, app: &Sink) -> Result<()> {
    set(session, Which::Model, &model.arg, app).await
}

pub async fn set_effort(session: &AcpSession, effort: Effort, app: &Sink) -> Result<()> {
    set(session, Which::Effort, effort.as_arg(), app).await
}

pub async fn set_mode(session: &AcpSession, mode: &str, app: &Sink) -> Result<()> {
    set(session, Which::Mode, mode, app).await
}

/// Writes one prompt as a turn. The answer is the turn's end, read by the loop.
pub async fn start_turn(session: &AcpSession, text: &str, images: &[crate::attachments::PreparedImage]) -> Result<()> {
    let mut prompt = vec![json!({"type": "text", "text": text})];
    if session.harness == Harness::Vibe {
        prompt.extend(images.iter().map(|image| {
            json!({"type": "image", "mimeType": image.mime_type, "data": image.data})
        }));
    }
    let mut running = session.prompt_id.lock().expect("acp prompt id poisoned");
    let id = session.client.request_detached(
        "session/prompt",
        json!({"sessionId": session.id, "prompt": prompt}),
    )?;
    *running = Some(id);
    Ok(())
}

/// Stops the running turn. The agent answers the prompt `cancelled`.
pub fn cancel(session: &AcpSession) -> Result<()> {
    session
        .client
        .notify("session/cancel", json!({"sessionId": session.id}))
}

/// The models an agent was last seen offering, or none before its first
/// session — the picker then draws the agent's own default.
pub fn list_models(harness: Harness) -> Vec<Model> {
    let Ok(id) = agent_id(harness) else {
        return Vec::new();
    };
    let learned = LEARNED.lock().unwrap();
    let Some(options) = learned.get(id) else {
        return Vec::new();
    };
    let efforts: Vec<Effort> = options
        .effort
        .iter()
        .flat_map(|s| s.choices.iter())
        .filter_map(|c| Effort::from_arg(&c.value))
        .collect();
    options
        .model
        .iter()
        .flat_map(|s| s.choices.iter())
        .map(|choice| Model {
            id: ModelId::new(choice.value.clone()),
            label: choice.name.clone().unwrap_or_else(|| choice.value.clone()),
            efforts: efforts.clone(),
            default_effort: None,
            arg: choice.value.clone(),
            provider: String::new(),
            accepts_images: harness == Harness::Vibe,
            secondary: false,
            supports_fast: false,
        })
        .collect()
}

/// A model by id, taken as written where nothing has been learned — the agent
/// is the judge of its own models, and refusing one this build has not seen
/// would make a restart forget every session's pick.
pub fn find_model(harness: Harness, id: &ModelId) -> Option<Model> {
    if id.is_unset() {
        return None;
    }
    list_models(harness)
        .into_iter()
        .find(|m| &m.id == id)
        .or_else(|| {
            Some(Model {
                id: id.clone(),
                label: id.to_string(),
                efforts: Vec::new(),
                default_effort: None,
                arg: id.to_string(),
                provider: String::new(),
                accepts_images: harness == Harness::Vibe,
                secondary: false,
                supports_fast: false,
            })
        })
}

/// One of an agent's own permission modes.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct AgentMode {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

/// What the stance picker draws for an ACP agent.
#[derive(Debug, Clone, Default, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct AgentModes {
    pub modes: Vec<AgentMode>,
    /// Where the agent's last session started, which is its default.
    pub current: Option<String>,
}

/// The mode this live session is on, as the agent last said.
pub fn current_mode(session: &AcpSession) -> Option<String> {
    session
        .options
        .lock()
        .unwrap()
        .mode
        .as_ref()?
        .current
        .clone()
}

pub fn modes(harness: Harness) -> AgentModes {
    let Ok(id) = agent_id(harness) else {
        return AgentModes::default();
    };
    let learned = LEARNED.lock().unwrap();
    let Some(mode) = learned.get(id).and_then(|o| o.mode.as_ref()) else {
        return AgentModes::default();
    };
    AgentModes {
        modes: mode
            .choices
            .iter()
            .map(|c| AgentMode {
                id: c.value.clone(),
                name: c.name.clone().unwrap_or_else(|| c.value.clone()),
                description: c.description.clone(),
            })
            .collect(),
        current: mode.current.clone(),
    }
}

/// Holds a mode for a session whose child does not exist yet.
pub fn hold_mode(session_id: &str, mode: &str) {
    PENDING_MODES
        .lock()
        .unwrap()
        .insert(session_id.to_string(), mode.to_string());
}

/// The slash commands a session of this agent last published in `cwd`, or an
/// error where none has — read by the picker as "not answered yet".
pub fn list_commands(harness: Harness, cwd: &str) -> Result<Vec<SlashCommand>> {
    let id = agent_id(harness)?;
    COMMANDS
        .lock()
        .unwrap()
        .get(&format!("{id}\0{cwd}"))
        .cloned()
        .context("this agent has not published its commands here yet")
}

/// The commands Carbon already draws in its own chrome, or whose effect never
/// comes back on the wire. Devin advertises each of these over ACP.
const WITHHELD: &[&str] = &[
    "login", "logout", "status", "model", "mode", "compact", "context", "help", "bug",
];

fn remember_commands(harness: Harness, cwd: &str, published: Vec<parser::AvailableCommand>) {
    let Ok(id) = agent_id(harness) else {
        return;
    };
    let rows: Vec<SlashCommand> = published
        .into_iter()
        .filter(|c| !c.name.is_empty())
        .filter(|c| !WITHHELD.contains(&c.name.as_str()) || (harness == Harness::Vibe && c.name == "compact"))
        .map(|c| SlashCommand {
            description: crate::harness::claude_code::commands::first_sentence(&c.description),
            argument_hint: c.input.and_then(|i| i.hint).unwrap_or_default(),
            aliases: Vec::new(),
            name: c.name,
        })
        .collect();
    COMMANDS
        .lock()
        .unwrap()
        .insert(format!("{id}\0{cwd}"), rows);
}

struct ReaderHandles {
    client: RpcClient,
    session_id: String,
    session_cwd: String,
    harness: Harness,
    pending: PendingPermissions,
    app: Sink,
}

async fn read_stdout(
    stdout: ChildStdout,
    handles: ReaderHandles,
    ready: tokio::sync::oneshot::Receiver<(AcpSession, tokio::sync::oneshot::Sender<()>)>,
    status: Arc<Mutex<StatusTracker>>,
    queued: QueuedMessages,
    seq: Arc<AtomicU64>,
) -> Result<()> {
    let harness = handles.harness;
    let mut lines = BufReader::new(stdout).lines();
    let mut mapper = mapper::Mapper::new(handles.session_id.clone(), harness, seq.clone());
    let mut ready = Some(ready);
    let mut transport: Option<Transport> = None;
    let mut startup_options = None;
    let mut startup_mode: Option<String> = None;

    loop {
        let next_line = tokio::select! {
            attached = async { ready.as_mut().unwrap().await }, if ready.is_some() => {
                ready = None;
                if let Ok((session, attached_tx)) = attached {
                    if let Some(options) = startup_options.take() {
                        *session.options.lock().unwrap() = options;
                    }
                    if let Some(mode) = startup_mode.take() {
                        note_current(&session, Which::Mode, &mode);
                    }
                    transport = Some(Transport::Acp(session));
                    let _ = attached_tx.send(());
                }
                continue;
            }
            line = lines.next_line() => line,
        };
        let line = match next_line {
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(err) => {
                eprintln!("[acp stdout err] {err}");
                break;
            }
        };
        if line.trim().is_empty() {
            continue;
        }

        let session = match transport.as_ref() {
            Some(Transport::Acp(session)) => Some(session),
            _ => None,
        };
        let event = match session.and_then(|s| prompt_answer(s, &line)) {
            Some(done) => done,
            None => match handles.client.accept(&line).await {
                Incoming::Notification { method, params } => {
                    match parser::parse_notification(&method, params) {
                        Ok(note) => {
                            if session.is_some_and(|s| {
                                !note.session_id.is_empty() && note.session_id != s.id
                            }) {
                                continue;
                            }
                            // Facts about the session rather than events in it, read
                            // even while a load replays.
                            match note.update {
                                SessionUpdate::SessionInfoUpdate { title } => {
                                    if let (Some(title), Some(_)) = (title, session) {
                                        note_title(&handles, title).await;
                                    }
                                    continue;
                                }
                                SessionUpdate::AvailableCommandsUpdate { available_commands } => {
                                    remember_commands(
                                        harness,
                                        &handles.session_cwd,
                                        available_commands,
                                    );
                                    continue;
                                }
                                SessionUpdate::ConfigOptionUpdate { config_options } => {
                                    let next = SessionOptions::from_configs(&config_options);
                                    if let Some(session) = session {
                                        *session.options.lock().unwrap() = next;
                                        if let Err(error) = persist_options(session).await {
                                            eprintln!("[acp settings write err] {error:#}");
                                        }
                                        learn(session, &handles.app);
                                    } else {
                                        startup_options = Some(next);
                                    }
                                    continue;
                                }
                                // The agent moved itself, so the record follows and the
                                // picker is told to read it again.
                                SessionUpdate::CurrentModeUpdate {
                                    current_mode_id: Some(mode),
                                } => {
                                    if let Some(session) = session {
                                        note_current(session, Which::Mode, &mode);
                                        if let Err(error) = persist_options(session).await {
                                            eprintln!("[acp settings write err] {error:#}");
                                        }
                                        let _ = crate::store::set_session_agent_mode(
                                            &handles.session_id,
                                            &mode,
                                        )
                                        .await;
                                        let _ = handles
                                            .app
                                            .emit("models_changed", json!({"harness": harness}));
                                    } else {
                                        startup_mode = Some(mode);
                                    }
                                    continue;
                                }
                                update => AcpEvent::Update(update),
                            }
                        }
                        Err(parser::ParseOutcome::Ignored) => continue,
                        Err(parser::ParseOutcome::Unknown) => {
                            record_failure(
                                harness,
                                &handles.session_id,
                                "unknown_method",
                                &method,
                                &line,
                            )
                            .await;
                            continue;
                        }
                        Err(parser::ParseOutcome::Malformed(err)) => {
                            record_failure(
                                harness,
                                &handles.session_id,
                                "map",
                                &err.to_string(),
                                &line,
                            )
                            .await;
                            continue;
                        }
                    }
                }

                // Every request blocks the agent until it is answered.
                Incoming::Request { id, method, params } => {
                    if let Err(err) =
                        raise_request(&handles, &mapper, id.clone(), &method, params).await
                    {
                        record_failure(
                            harness,
                            &handles.session_id,
                            "unsupported_request",
                            &err.to_string(),
                            &line,
                        )
                        .await;
                        let _ = match method.as_str() {
                            "session/request_permission" => handles
                                .client
                                .respond(id, json!({"outcome": {"outcome": "cancelled"}})),
                            _ => handles.client.respond_err(
                                id,
                                -32601,
                                "This client cannot answer that request.",
                            ),
                        };
                    }
                    continue;
                }

                Incoming::Response { id, matched: false } => {
                    let detail = format!("no caller waiting on id {id}");
                    record_failure(
                        harness,
                        &handles.session_id,
                        "stray_response",
                        &detail,
                        &line,
                    )
                    .await;
                    continue;
                }
                Incoming::Response { .. } | Incoming::Foreign => continue,
                Incoming::Malformed => {
                    record_failure(
                        harness,
                        &handles.session_id,
                        "parse",
                        "not a JSON-RPC message",
                        &line,
                    )
                    .await;
                    continue;
                }
            },
        };

        let Some(transport) = transport.as_ref() else {
            continue;
        };
        let ingest = crate::session::Ingest {
            session_id: &handles.session_id,
            harness,
            session_cwd: &handles.session_cwd,
            status: &status,
            queued: &queued,
            flush_seq: &seq,
            flush_transport: transport,
        };
        for agent_event in mapper.map(event) {
            crate::session::ingest(&ingest, agent_event, &handles.app).await;
        }
    }

    handles.client.disconnect();

    if let Some(Transport::Acp(session)) = transport.as_ref() {
        session.prompt_id.lock().expect("prompt id poisoned").take();
    }

    Ok(())
}

/// The agent's title for the session, which it writes itself.
async fn note_title(handles: &ReaderHandles, title: String) {
    match crate::store::set_session_title(&handles.session_id, &title).await {
        Ok(None) => {}
        Ok(Some(_)) => {
            let payload =
                json!({"sessionId": handles.session_id, "title": title, "titleLocked": false});
            if let Err(err) = handles.app.emit("session_title", payload) {
                eprintln!("[acp title emit err] {err}");
            }
        }
        Err(err) => eprintln!("[acp title write err] {err}"),
    }
}

fn prompt_answer(session: &AcpSession, line: &str) -> Option<AcpEvent> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("method").is_some() {
        return None;
    }
    let id = value.get("id").and_then(Value::as_i64)?;
    let mut running = session.prompt_id.lock().expect("acp prompt id poisoned");
    if *running != Some(id) {
        return None;
    }
    *running = None;

    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The agent could not run this prompt");
        let message = match error
            .get("data")
            .and_then(Value::as_str)
            .filter(|d| !d.is_empty())
        {
            Some(detail) => format!("{message}: {detail}"),
            None => message.to_string(),
        };
        return Some(AcpEvent::PromptFailed { message });
    }
    let response = value
        .get("result")
        .cloned()
        .and_then(|r| serde_json::from_value(r).ok())
        .unwrap_or_default();
    Some(AcpEvent::PromptDone(response))
}

/// Turns a permission request into the card that answers it.
async fn raise_request(
    handles: &ReaderHandles,
    mapper: &mapper::Mapper,
    rpc_id: RequestId,
    method: &str,
    params: Value,
) -> Result<()> {
    if method != "session/request_permission" {
        bail!("{method}");
    }
    let request: parser::PermissionRequest = serde_json::from_value(params)?;
    let call_id = request.tool_call.tool_call_id.clone();
    let known = mapper.call(&call_id);
    let input = request
        .tool_call
        .raw_input
        .clone()
        .or_else(|| known.map(|k| k.input.clone()))
        .unwrap_or(json!({}));
    let command = input
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string);
    let path = input
        .get("file_path")
        .or_else(|| input.get("path"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let title = command
        .or(path.clone())
        .or(request.tool_call.title.clone())
        .or_else(|| known.and_then(|k| k.title.clone()));

    let tool_name = handles.harness.label();
    let (pending, options) =
        crate::harness::acp::pending_for("acp", &call_id, tool_name, &request.options, rpc_id);
    let request_id = rpc_request_id();
    handles
        .pending
        .lock()
        .expect("pending permissions mutex poisoned")
        .insert(request_id.clone(), pending);

    let event = mapper.synthesize(AgentEventPayload::PermissionRequested {
        request_id,
        tool_use_id: call_id,
        tool_name: tool_name.to_string(),
        display_name: None,
        title,
        description: None,
        input,
        blocked_path: path,
        decision_reason: None,
        decision_reason_type: None,
        agent_id: None,
        options,
    });
    // Emitted, never logged — only the child that asked can answer.
    handles.app.emit("agent_event", &event)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopped_sessions_keep_acknowledged_and_pending_values_separate() {
        let harness = Harness::Acp("saved-options-test");
        LEARNED.lock().unwrap().insert("saved-options-test".into(), SessionOptions::of(&json!({"configOptions": [{
            "id":"model", "name":"Model", "type":"select", "category":"model", "currentValue":"other-session",
            "options":[{"value":"mine"}, {"value":"other-session"}]
        }]})));
        let mut item = crate::store::SessionIndexItem::new(
            "saved-options-session",
            harness,
            "/p",
            "/p",
            None,
            None,
            "Task",
            ModelId::new("mine"),
            None,
            ApprovalPolicy::Manual,
            false,
            None,
        );
        item.agent_config.insert("model".into(), "mine".into());
        item.pending_agent_config = Some(BTreeMap::from([
            ("model".into(), "requested".into()),
            ("withdrawn-id".into(), "old".into()),
        ]));
        REJECTIONS.lock().unwrap().insert(
            item.session_id.clone(),
            BTreeMap::from([("model".into(), "Refused model".into())]),
        );
        let offered = saved_options(&item);
        assert_eq!(offered[0].current_value.as_deref(), Some("mine"));
        assert_eq!(offered[0].pending_value.as_deref(), Some("requested"));
        assert_eq!(offered[0].rejection.as_deref(), Some("Refused model"));
        let removed = offered.iter().find(|o| o.id == "withdrawn-id").unwrap();
        assert!(removed.options.is_empty());
        assert_eq!(removed.pending_value.as_deref(), Some("old"));
        hold_option(&item.session_id, "thought", "adaptive", false);
        hold_option(&item.session_id, "model", "requested", false);
        reset_options(&item.session_id, Some("model"));
        let held = PENDING_OPTIONS
            .lock()
            .unwrap()
            .get(&item.session_id)
            .cloned()
            .unwrap();
        assert_eq!(
            held,
            BTreeMap::from([("thought".into(), "adaptive".into())])
        );
        assert!(!REJECTIONS
            .lock()
            .unwrap()
            .get(&item.session_id)
            .unwrap()
            .contains_key("model"));
        reset_options(&item.session_id, None);
    }

    #[test]
    fn empty_and_withheld_command_publications_remove_old_commands() {
        let harness = Harness::Acp("commands-withdrawal-test");
        let publish = |name: &str| {
            vec![parser::AvailableCommand {
                name: name.into(),
                ..Default::default()
            }]
        };
        remember_commands(harness, "/test", publish("review"));
        assert_eq!(list_commands(harness, "/test").unwrap().len(), 1);
        remember_commands(harness, "/test", vec![]);
        assert!(list_commands(harness, "/test").unwrap().is_empty());
        remember_commands(harness, "/test", publish("review"));
        remember_commands(harness, "/test", publish("login"));
        assert!(list_commands(harness, "/test").unwrap().is_empty());
    }

    #[tokio::test]
    async fn each_session_notifies_even_when_another_session_has_the_same_options() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let session = AcpSession {
            client: RpcClient::over(tx),
            id: "a".into(),
            carbon_session_id: "a".into(),
            harness: Harness::Acp("per-session-refresh-test"),
            prompt_id: Default::default(),
            options: Arc::new(std::sync::Mutex::new(SessionOptions::of(
                &json!({"modes": {
                    "currentModeId": "code", "availableModes": [{"id":"code", "name":"Code"}, {"id":"plan", "name":"Plan"}]
                }}),
            ))),
        };
        let mut other = session.clone();
        other.id = "b".into();
        other.options = Arc::new(std::sync::Mutex::new(
            session.options.lock().unwrap().clone(),
        ));
        let events = Arc::new(AtomicUsize::new(0));
        let sink = Sink::new({
            let events = events.clone();
            move |name, _| {
                if name == "models_changed" {
                    events.fetch_add(1, Ordering::Relaxed);
                }
            }
        });
        learn(&session, &sink);
        note_current(&other, Which::Mode, "plan");
        learn(&other, &sink);
        note_current(&session, Which::Mode, "plan");
        learn(&session, &sink);
        assert_eq!(events.load(Ordering::Relaxed), 3);
    }

    /// What a Devin session teaches the picker: its model and its five modes,
    /// under Devin's own names.
    #[test]
    fn a_session_teaches_its_models_and_modes() {
        let new = include_str!("fixtures/devin_turn.jsonl")
            .lines()
            .filter_map(|l| l.strip_prefix("<< "))
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find_map(|l| {
                l.pointer("/result/sessionId")
                    .is_some()
                    .then(|| l["result"].clone())
            })
            .unwrap();
        let harness = Harness::Acp("devin-test");
        LEARNED
            .lock()
            .unwrap()
            .insert("devin-test".into(), SessionOptions::of(&new));

        let models = list_models(harness);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].arg, "swe-1-6-slow");

        let modes = modes(harness);
        assert_eq!(modes.current.as_deref(), Some("accept-edits"));
        assert_eq!(
            modes
                .modes
                .iter()
                .find(|m| m.id == "accept-edits")
                .unwrap()
                .name,
            "Code"
        );
        assert_eq!(modes.modes.len(), 5);
    }

    /// A model nothing has taught yet is still run as written.
    #[test]
    fn an_unlearned_model_is_taken_as_written() {
        let model = find_model(Harness::Acp("never-seen"), &ModelId::new("opus")).unwrap();
        assert_eq!(model.arg, "opus");
        assert!(find_model(Harness::Acp("never-seen"), &ModelId::default()).is_none());
    }
}
