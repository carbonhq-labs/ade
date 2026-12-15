use crate::{
    events::ApprovalPolicy,
    harness::claude_code::commands::SlashCommand,
    models::{Effort, Model, ModelId},
    session::{manager, Harness, QueuedMessage, SendOutcome},
    sink::Sink,
    store::{SessionIndexItem, SessionSnapshot, SessionStatus},
};
use std::collections::HashMap;
#[cfg(feature = "desktop")]
use tauri::{Manager, WindowEvent};

/// `anyhow::bail!` for a function returning [`Fail`]: `bail!` returns the bare
/// `anyhow::Error`, which does not coerce, where `?` would have converted it.
macro_rules! fail {
    ($($t:tt)*) => {
        return Err(anyhow::anyhow!($($t)*).into())
    };
}

pub mod accounts;
mod provider_connections;
pub mod message_edit;
pub mod subscription_usage;
pub mod agent_updates;
pub mod analytics;
pub mod apps;
#[cfg(all(feature = "desktop", windows))]
mod island_windows;
#[cfg(all(feature = "desktop", windows))]
mod windows_window;
pub mod attachments;
pub mod auto_continue;
#[cfg(any(feature = "serve", feature = "desktop"))]
mod atoms;
#[cfg(any(feature = "serve", feature = "desktop"))]
mod automations;
#[path = "board/board.rs"]
mod board;
pub mod binpath;
#[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
#[path = "cef/cef.rs"]
pub mod cef;
// Compiled without the feature too: it needs nothing of CEF's, and that is
// what keeps its types in `events.ts` and its tests in a bare `cargo test`.
#[cfg(all(feature = "desktop", any(target_os = "macos", windows)))]
pub mod chromium;
#[cfg(all(feature = "desktop", target_os = "linux"))]
#[path = "cef/linux_runtime.rs"]
pub mod chromium;
#[cfg(all(feature = "desktop", any(target_os = "macos", windows)))]
mod trackpad;
#[cfg(feature = "desktop")]
#[cfg_attr(windows, path = "windows_cli.rs")]
mod cli;
// `carbon browser` on a server: a headless Chromium under the same verbs the
// Mac's CEF answers. In the desktop build too, since that binary is also the
// Mac's background server. See HEADLESS-PLAN.md.
#[cfg(any(feature = "serve", feature = "desktop"))]
#[path = "headless/headless.rs"]
pub mod headless;
// Without a browser too, for the same reason: its tests need no Chromium.
#[cfg_attr(not(any(feature = "cef", feature = "serve")), allow(dead_code))]
pub mod recording;
mod local_servers;
mod canvas_library;
mod session_canvases;
mod surfaces;
mod reply_start;
mod canvas_commands;
mod canvas_media;
pub mod docs;
pub mod pages;
#[path = "videos/videos.rs"]
pub mod videos;
pub mod pages_linear;
pub mod pages_sync;
pub mod download;
#[path = "events/events.rs"]
pub mod events;
pub mod files;
#[cfg(feature = "desktop")]
pub mod fonts;
mod continuation;
mod machine_usage;
pub mod git;
pub mod github;
#[path = "harness/harness.rs"]
pub mod harness;
#[path = "issues/issues.rs"]
pub mod issues;
#[path = "models/models.rs"]
pub mod models;
#[cfg(feature = "desktop")]
pub mod markdown_export;
#[cfg(feature = "desktop")]
pub mod notifications;
pub mod orchestration;
pub(crate) mod peer;
pub(crate) mod pr_watch;
pub mod recovery;
pub mod secrets;
pub mod drafts;
pub mod paths;
pub mod projects;
pub mod mcp_servers;
pub mod mcp_mentions;
#[path = "mcp/mcp.rs"]
pub mod mcp;
#[cfg(feature = "desktop")]
pub mod quit;
#[cfg(feature = "desktop")]
#[cfg_attr(windows, path = "windows_server.rs")]
#[cfg_attr(target_os = "linux", path = "linux_service.rs")]
#[cfg_attr(target_os = "macos", path = "launchd.rs")]
pub mod desktop_service;
// The desktop app serves too, behind Remote access (remote_access.rs).
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod serve;
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod remote_access;
// Every server reaches other machines on its own (#760).
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod machines;
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod wake;
#[cfg(feature = "desktop")]
pub mod servers;
#[cfg(feature = "desktop")]
mod cloud;
pub mod session;
pub mod worktree_setup;
pub mod share;
pub mod tunnel;
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod ssh;
pub mod settings;
pub mod sink;
pub mod skills;
pub mod store;
mod profile_usage;
mod token_ledger;
mod terminal;
#[cfg(feature = "desktop")]
mod terminal_client;
pub mod title;
#[cfg(feature = "desktop")]
#[path = "transcription/transcription.rs"]
pub mod transcription;
#[cfg(feature = "desktop")]
pub mod updater;

/// Whether this is a `tauri dev` build. Always false off the desktop: the dev
/// split exists so a dev app can run beside the release one, and a server
/// gets the same through `CARBON_HOME`.
pub fn is_dev() -> bool {
    #[cfg(feature = "desktop")]
    let dev = tauri::is_dev();
    #[cfg(not(feature = "desktop"))]
    let dev = false;
    dev
}

pub(crate) static SERVER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether this process is a server — `carbon-serve`, or the app's binary run
/// as the Mac's background server — rather than the app with a window. One
/// binary is both on a Mac, so this is a reading at runtime, not a feature.
pub fn is_server() -> bool {
    SERVER.load(std::sync::atomic::Ordering::Relaxed)
}

/// Spawns onto the async runtime from anywhere, including a thread that is
/// not one of its workers — CEF's main thread calls `analytics::track`.
/// Tauri's runtime is global for that reason; the server only ever calls from
/// inside its own.
pub fn spawn<F>(task: F)
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    #[cfg(feature = "desktop")]
    tauri::async_runtime::spawn(task);
    #[cfg(not(feature = "desktop"))]
    tokio::spawn(task);
}

/// A command's failure as the frontend sees it: the outermost message, as a
/// string. `anyhow::Error` cannot cross the bridge itself, and the alternative
/// was a wrapper per command mapping it to `String`. Converts both ways, so a
/// function returning this still reads as `anyhow` to every caller in the crate.
pub struct Fail(anyhow::Error);

impl From<anyhow::Error> for Fail {
    fn from(e: anyhow::Error) -> Self {
        Self(e)
    }
}

impl From<Fail> for anyhow::Error {
    fn from(f: Fail) -> Self {
        f.0
    }
}

impl std::fmt::Debug for Fail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl serde::Serialize for Fail {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0.to_string())
    }
}

/// The app's one HTTP client, shared because a `Client` owns the connection
/// pool. No timeout here: each caller sets its own on the request. Every
/// request goes through it, never `reqwest::Client::new()` or `reqwest::get`:
/// `reqwest` is built with `rustls-no-provider` and panics building a client
/// before a provider is installed, and this is the one place that installs it.
pub fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

    CLIENT.get_or_init(|| {
        // Ring, not reqwest's own aws-lc-rs: opentunnel and the updater already
        // use ring. Err means one of them installed it first.
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .user_agent(concat!("Carbon/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("reqwest client")
    })
}

#[derive(serde::Deserialize)]
struct CanvasPrompt {
    text: String,
    target: CanvasTarget,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct CanvasTarget {
    project: String,
    folder: String,
    canvas: String,
}

#[cfg_attr(feature = "desktop", tauri::command)]
async fn send_msg(
    session_id: &str,
    prompt: &str,
    canvas_prompt: Option<CanvasPrompt>,
    attachment_paths: Vec<String>,
    // What Ask marked on a browser page. Optional so a client from before
    // annotations still sends.
    annotations: Option<Vec<events::AnnotationInput>>,
    // Deserialized straight into the enum rather than matched off a string: the
    // wire spelling is `Harness`'s own `snake_case`, so a third arm here was a
    // third list to keep in step and its failure was one word — "invalid
    // harness" — for a name the enum could have named.
    harness: Harness,
    model: ModelId,
    effort: Option<Effort>,
    permission_mode: ApprovalPolicy,
    fast: bool,
    cwd: &str,
    branch: Option<&str>,
    use_worktree: bool,
    worktree_name: Option<&str>,
    // The selected starting ref, or a session id saved by `carbon draft new --base`.
    base_ref: Option<&str>,
    existing_worktree: Option<&str>,
    is_new_session: bool,
    // Steer or queue, for a prompt sent while a turn runs. Optional so the iOS
    // app and older clients still send; absent keeps each harness's default.
    delivery: Option<session::PromptDelivery>,
    sink: Sink,
) -> Result<SendOutcome, Fail> {
    // The tolerant `Deserialize` reads a name this build doesn't know as
    // `Other`, which is right off the index and wrong here: this is the
    // composer naming a harness to *start*, so an unknown one is a caller
    // error rather than a session some other build wrote.
    if !harness.names_a_cli() {
        fail!("invalid harness");
    }

    // A projectless task needs a stable working directory of its own on resume.
    let scratch;
    let cwd = if is_new_session && cwd.is_empty() {
        let Ok(id) = uuid::Uuid::parse_str(session_id) else { fail!("Invalid task id."); };
        scratch = store::app_subdir(&format!("tasks/{id}")).await?;
        scratch.to_str().ok_or_else(|| anyhow::anyhow!("Invalid task folder."))?
    } else { cwd };

    // Reported here rather than inside `SessionManager::send_msg`, which is the
    // chokepoint for *prompts* and not for people: the orchestration socket
    // reaches that function directly, both to relay a `carbon send` and to start
    // a session `carbon new` asked for, and an agent finishing at 3am would mark
    // the day active with nobody in the room. A Tauri command is reachable from
    // the webview alone, so getting here means somebody pressed send. Not for
    // another Mac's app sending here: that reader was active on their own
    // install, not this one.
    if !analytics::client_counts() {
        analytics::track_active_day();
    }

    // A draft keeps its base as written, a session id among the spellings, so
    // it is resolved here the way `carbon draft start` resolves it.
    let base_ref = match base_ref {
        Some(base) if is_new_session => Some(orchestration::resolve_base(base, cwd).await?),
        _ => None,
    };

    let checkout = match (existing_worktree, use_worktree) {
        (Some(path), false) if is_new_session && worktree_name.is_none() && base_ref.is_none() =>
            session::Checkout::Existing(path),
        (Some(_), _) => fail!("An existing worktree is only valid for a new task without a base."),
        (None, true) => session::Checkout::New { name: worktree_name, base: base_ref.as_deref() },
        (None, false) if base_ref.is_some() => fail!("A base ref needs a new worktree."),
        (None, false) => session::Checkout::Current,
    };

    let canvas_target = canvas_prompt.as_ref().map(|canvas| serde_json::json!(&canvas.target).to_string());
    let prompt = canvas_prompt.as_ref().map_or(prompt, |canvas| canvas.text.as_str());
    let mut outcome = manager()
        .send_msg(
            session_id,
            prompt,
            canvas_target.as_deref(),
            annotations.as_deref().unwrap_or_default(),
            &attachment_paths,
            // Nothing named, ever: the app tags its issues in the prompt
            // text, the composer's `#` picker being the only route, so there is
            // one rule on this side of the bridge. `--issue` on the CLI is the
            // other caller, and it names them because a flag is not prose.
            &[],
            harness,
            model,
            effort,
            permission_mode,
            fast,
            cwd,
            branch,
            checkout,
            is_new_session,
            // The composer never has a parent, and its prompts are the user's
            // own; only the orchestration socket sets either — or hides one.
            None,
            false,
            None,
            None,
            None,
            delivery,
            &sink,
        )
        .await?;
    if let Some(canvas) = canvas_prompt {
        let target = canvas.target;
        let file = session_canvases::CanvasLink { project: target.project, folder: target.folder, name: target.canvas, archived: false };
        if let Some(item) = session_canvases::record(session_id, file, &sink).await {
            if let Some(snapshot) = outcome.snapshot.as_mut() { snapshot.index_item = item; }
        }
    }
    // The new entry rides back to the caller alone, so every other client — the
    // app beside an Island or a phone that started it — hears of it as `carbon new`'s
    // sessions are heard of. The caller's own copy replaces itself.
    if let Some(snap) = &outcome.snapshot {
        sink.emit(orchestration::SESSION_CREATED, &snap.index_item).ok();
    }
    Ok(outcome)
}

/// Which agents can actually be run on this machine, and what to say about
/// one that can't.
///
/// Read when the composer mounts, so an agent with no CLI behind it is marked
/// before anybody writes a prompt for it. The resolution is cached in
/// `binpath`, so this is a filesystem check on the first call and free after —
/// but the first call can spawn a login shell, hence `async` and hence a
/// command rather than something the picker computes per render.
///
/// The cure travels with the answer. A row saying "not installed" and nothing
/// else is the errno reworded; naming the command and the page is the whole
/// point of asking.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn agent_availability() -> Vec<AgentAvailability> {
    let mut out = Vec::new();
    for harness in harness::Harness::ALL { out.push(native_agent_availability(harness).await); }
    out.extend(harness::agents::catalog::list().await.into_iter()
        .filter(|a| a.enabled && a.supported).map(acp_agent_availability));
    out
}

/// A model page must not probe unrelated executables or the whole ACP registry.
async fn agent_availability_for(harness: Harness) -> Option<AgentAvailability> {
    if Harness::ALL.contains(&harness) { return Some(native_agent_availability(harness).await); }
    let Harness::Acp(id) = harness else { return None; };
    harness::agents::catalog::get(id).await
        .filter(|agent| agent.enabled && agent.supported).map(acp_agent_availability)
}

async fn native_agent_availability(harness: Harness) -> AgentAvailability {
    let (reason, curable) = unavailable_reason(harness).await;
    AgentAvailability {
        harness,
        available: binpath::agent_available(harness).await,
        label: harness.label().to_string(),
        reason,
        install_command: curable.then(|| harness.install_command()),
        docs_url: curable.then(|| harness.docs_url().to_string()),
        login_command: harness.login_command().to_string(),
        login_hint: harness.login_hint().map(str::to_string),
    }
}

fn acp_agent_availability(agent: harness::agents::catalog::AcpAgent) -> AgentAvailability {
    AgentAvailability {
        harness: agent.harness,
        available: agent.ready,
        label: agent.name.clone(),
        reason: if agent.ready { String::new() } else { format!("{} could not start: {} is not available on this server.", agent.name, agent.executable) },
        install_command: None,
        docs_url: agent.website,
        login_command: String::new(),
        login_hint: None,
    }
}

/// What to say about an agent that cannot run, and whether the install command
/// is what fixes it.
///
/// Three answers wearing one word before this, and each wants a different cure.
/// A CLI that is not on the machine is fixed by installing it. One that is
/// present and too old is fixed by *re-running* the same installer, so the
/// buttons still help — but a sentence saying "not installed" tells the reader
/// to fix something they already have. And a harness this build cannot drive
/// yet is fixed by neither, so it draws the sentence alone: sending someone to
/// an installer for a CLI that is sitting right there is the worst of the
/// three.
async fn unavailable_reason(harness: harness::Harness) -> (String, bool) {
    let label = harness.label();
    if cfg!(windows) && harness == harness::Harness::Fx {
        return ("Local fx is not supported on Windows yet.".into(), false);
    }

    // Asked before drivability, and the order is the whole of it. A CLI that is
    // not on the machine is missing whatever this build could do with it, and
    // the install command is the answer — the same one Claude and Codex give.
    // Checking drivability first told a reader with no pi at all that Carbon
    // cannot run pi, which is true, useless, and hides the one thing they could
    // have done about it.
    if !binpath::agent_installed(harness).await {
        return (
            format!("{label} isn't installed, so this session can't start."),
            true,
        );
    }

    (format!("Carbon can't run {label} sessions yet."), false)
}

#[derive(serde::Serialize, ts_rs::TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
struct AgentAvailability {
    harness: harness::Harness,
    available: bool,
    label: String,
    /// The sentence the composer's notice draws. Built here for the reason the
    /// cure travels with the answer: a row saying "unavailable" and nothing
    /// else is the errno reworded.
    reason: String,
    /// What fixes it, where installing is what fixes it. `None` where the CLI
    /// is not the problem, so the notice draws no buttons rather than buttons
    /// that change nothing.
    install_command: Option<String>,
    docs_url: Option<String>,
    /// Read by a different notice from the two fields above it: those cure a
    /// CLI that is missing, this cures one that is logged out. Both are facts
    /// about the harness rather than about the machine, so they ride one read.
    login_command: String,
    /// What is left to do once `login_command` has run, for a harness whose
    /// command is not the whole cure. `None` for the two whose command is.
    login_hint: Option<String>,
}

/// The models a harness can run here.
///
/// Async because one harness's answer is not a table: pi is multi-provider, so
/// its list depends on which providers the reader has logged into and only pi
/// can say. That read is cached and cheap after the first, and it answers empty
/// rather than erroring — a reader with no provider configured is in an
/// ordinary state, and the picker draws its own empty row for it.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn list_models(sink: Sink, harness: Option<harness::Harness>) -> Vec<Model> {
    // Defaulted rather than required so a caller that predates the second
    // harness still gets the list it always got.
    match harness.unwrap_or(harness::Harness::ClaudeCode) {
        harness::Harness::Pi => harness::pi::models::list().await,
        harness::Harness::Fx => {
            harness::fx::models::check_table(&sink).await;
            harness::fx::models::list().await
        }
        harness::Harness::Grok => harness::grok::models::list().await,
        harness::Harness::Codex => harness::codex::models::list().await,
        harness::Harness::ClaudeCode => harness::claude_code::models::list(&sink).await,
        harness::Harness::Vibe => harness::vibe::models().await,
        acp @ harness::Harness::Acp(_) => harness::agents::list_models(acp),
        other => models::models_for(other),
    }
}

/// Drops pi's cached model list, so the next read asks pi again.
///
/// For the refresh a reader asks for by hand: they have just logged a provider
/// in, and waiting out the freshness window would read as the list being wrong.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn refresh_models() {
    harness::pi::models::forget();
    // Not just `forget`: fx serves the subscription providers from static
    // tables, so dropping the cache alone would still answer from a table. A
    // manual Refresh means "ask fx again", so probe the active provider now.
    harness::fx::models::refresh().await;
    // grok's is one `initialize` on a throwaway child, so the next read simply
    // asks again.
    harness::grok::models::forget();
    harness::vibe::forget();
    harness::codex::models::forget();
    harness::claude_code::models::forget();
}

/// Switches fx's active provider, which is what its model list is drawn from.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn set_fx_provider(provider: String) -> Result<(), String> {
    harness::fx::models::set_provider(&provider)
        .await
        .map_err(|e| format!("{e:#}"))
}


/// Reports a feature whose only chokepoint is in the frontend.
///
/// The backend reports its own — this exists for the handful, like the handoff
/// row's buttons, where the thing being measured is a click handler and nothing
/// in Rust can see it happen. Consent and the install id are still read inside
/// [`analytics::track`], so a call from the webview cannot report anything a
/// call from here would not.
///
/// Takes the feature as a `String` and does not validate it. The only caller is
/// this app's own frontend, and a list of permitted names here would be a
/// second copy of one the call sites already are. `target` is the one property
/// it carries, and it is an enum so the webview can only ever send its two
/// words — never a URL or a host.
#[cfg_attr(feature = "desktop", tauri::command)]
fn track_feature(feature: String, target: Option<BrowserTarget>) {
    let mut props = serde_json::json!({ "feature": feature });
    if let Some(target) = target {
        props["target"] = serde_json::json!(target);
    }
    analytics::track("feature_used", props);
}

/// What a page the reader opened in Carbon's browser was, as `browser_open`
/// reports it: a dev server on this machine or its network, or anything else.
#[derive(serde::Deserialize, serde::Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum BrowserTarget {
    Localhost,
    Site,
}

/// Reports a render error the frontend's crash screen caught: React's error
/// code and the component stack as `name@bundle:line:col` frames of our own
/// bundle. The frontend already drops anything else; this keeps only frames
/// spelled from that alphabet too, so no message text or path can reach the
/// event whatever the caller sends (see [`analytics::error`]).
#[cfg_attr(feature = "desktop", tauri::command)]
fn track_render_error(code: Option<u32>, frames: Vec<String>) {
    let frames: Vec<String> = frames
        .into_iter()
        .filter(|f| {
            f.len() <= 120
                && f.contains(".js:")
                && f.chars().all(|c| c.is_ascii_alphanumeric() || "_$.@:-".contains(c))
        })
        .take(8)
        .collect();
    analytics::error("render", serde_json::json!({ "react_code": code, "frames": frames }));
}

/// The slash commands available in a directory, for the harness that will run
/// there. Cached per directory in the backend, so the composer may call this
/// whenever the project or the harness changes.
///
/// The harness is what makes this answer anything true. Every picker used to be
/// filled from Claude Code's `initialize` whatever the session ran on, so a pi
/// session offered `/compact`, `/dataviz` and 145 others pi has never heard of
/// — and typing one sent it as a prompt, because pi expands no command it does
/// not know.
///
/// Codex and fx answer with their **skills**, since the rest of what each draws
/// behind a slash is TUI actions Carbon already owns in its chrome. Codex is asked
/// (`skills/list`); fx publishes nothing on the wire at all, so its roots are
/// walked on disk. Only `Other` answers none, which is the honest picker for a
/// CLI this build has never heard of.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn list_slash_commands(cwd: &str, harness: Harness) -> Result<Vec<SlashCommand>, Fail> {
    Ok(match harness {
        Harness::ClaudeCode => harness::claude_code::commands::list_commands(cwd).await?,
        Harness::Pi => harness::pi::commands::list_commands(cwd).await,
        Harness::Codex => harness::codex::commands::list_commands(cwd).await,
        Harness::Fx => harness::fx::commands::list_commands(cwd).await,
        // grok's list is the *wire's* — its own built-ins plus every skill it
        // found, published once a session opens — so it is read out of what a
        // live session last said rather than probed for. A directory no grok
        // session has run in answers an error, which the picker reads as a
        // probe that has not landed: the menu stays shut rather than claiming
        // grok has no commands. See `harness/grok/commands.rs`.
        Harness::Grok => harness::grok::commands::list_commands(cwd).await?,
        // The wire's, like grok's, and pending until a session has published it.
        acp @ (Harness::Vibe | Harness::Acp(_)) => harness::agents::list_commands(acp, cwd)?,
        Harness::Other(_) => Vec::new(),
    })
}

/// The committed side of the repo view's uncommitted list. Paired with a `None`
/// head on [`changes_since`], which snapshots the working tree to answer — so
/// the two together are "what have I changed but not committed".
///
/// Takes an owned `cwd` where every command around it borrows: an async command
/// with a borrowed argument has to return `Result`, and this cannot fail — a
/// `Result` here would be a lie the caller then has to handle.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn head_tree(cwd: String) -> Option<String> {
    git::head_tree(&cwd).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
async fn work_status(cwd: String) -> git::WorkStatus {
    git::work_status(&cwd).await
}

/// One session's index entry, settled or not. The frontend holds one side of
/// the settled split, so a notice about a session on the other side asks here.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn session_index_item(session_id: &str) -> Result<Option<SessionIndexItem>, Fail> {
    Ok(store::get_session_index_item(session_id).await?)
}

/// What removing this session's worktree would cost, for the dialog that asks.
///
/// Answers for a session with no worktree too — an all-zero, `exists: false`
/// reading — so the caller has one shape to render rather than a null to
/// branch on.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn worktree_disposition(session_id: &str) -> Result<git::WorktreeDisposition, Fail> {
    let item = store::get_session_index_item(session_id).await?;

    let Some(item) = item.filter(|i| i.worktree_name.is_some()) else {
        return Ok(git::WorktreeDisposition::default());
    };

    let path = store::worktree_path(&item.project_path, item.worktree_name.as_deref().unwrap());

    let mut disposition = git::worktree_disposition(&path, &item.project_path).await;
    if disposition.locked_by.is_none() && session::shared_worktree(&item).await? {
        disposition.locked_by = Some("Another task is using this worktree.".into());
    }
    Ok(disposition)
}

/// Deletes the session's worktree and its branch, and moves the session to its
/// project root. The session, its transcript and its log all survive.
///
/// Returns the relocated index entry so the frontend replaces its row from
/// what the disk holds rather than from what it hoped the write would do —
/// `set_session_flags` makes the same bargain.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn remove_session_worktree(
    session_id: &str,
) -> Result<SessionIndexItem, Fail> {
    Ok(manager().remove_worktree(session_id).await?)
}

/// Copies the files and runs setup again in a session's worktree, from its
/// setup row's Run again.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn rerun_worktree_setup(session_id: &str) -> Result<(), Fail> {
    Ok(worktree_setup::rerun(session_id).await?)
}

/// The reader's rename: written, locked against later generated titles, and
/// announced on `session_title` like any other title so every row follows.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn rename_session(session_id: String, title: String, sink: Sink) -> Result<(), Fail> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err(anyhow::anyhow!("A session title cannot be empty").into());
    }
    if store::rename_session(&session_id, &title).await?.is_some() {
        let event = title::SessionTitleEvent { session_id, title, title_locked: true };
        if let Err(e) = sink.emit("session_title", &event) {
            eprintln!("[rename emit err] {e}");
        }
    }
    Ok(())
}

/// Writes the flags, and on settle stops the session — child, its process
/// tree, browser tabs. The stop is best-effort and after the write: the flag
/// has landed either way, and failing the command would tell the frontend a
/// settle that happened did not.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn set_session_flags(
    session_id: &str,
    archived: Option<bool>,
    pinned: Option<bool>,
    hidden: Option<bool>,
    aside: Option<bool>,
) -> Result<Option<SessionIndexItem>, Fail> {
    let updated = store::set_session_flags(session_id, archived, pinned, hidden, aside).await?;
    if updated.is_none() {
        return Ok(None);
    }
    // A hidden child settles and unsettles with its parent, since only the
    // parent's crew draws it. Here off the whole index, where the frontend
    // holds one side of the split and can miss a child on the other.
    let mut settling = vec![session_id.to_string()];
    if let Some(archived) = archived {
        settling.extend(store::archive_hidden_descendants(session_id, archived).await?);
    }
    if archived == Some(true) {
        for id in &settling {
            if let Err(e) = manager().settle(id).await {
                eprintln!("could not stop settled session {id}: {e}");
            }
        }
    }
    if archived == Some(false) {
        for id in &settling {
            crate::worktree_setup::reopen(id).await;
        }
    }
    Ok(updated)
}

/// Removes a session for good: its child, its index entry, and its log. `false`
/// means the index never held the id, which the sidebar treats the same as a
/// success — either way the row it was asked to remove is gone.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn delete_session(
    session_id: &str,
) -> Result<bool, Fail> {
    Ok(manager().delete(session_id).await?)
}

/// Copies a session onto `fork_id`, to be carried on separately from the one it
/// came from. `worktree` gives the fork a tree of its own rather than leaving it
/// in the parent's directory.
///
/// The id comes from the caller for the same reason a new session's does: this
/// app chooses session ids and the CLI adopts them. Claude Code's
/// `--fork-session` honours `--session-id` like any other spawn, and grok's
/// `_x.ai/session/fork` takes a `newSessionId`; both are checked against the id
/// asked for rather than taken on trust.
///
/// Returns what the fork replays — the parent's log, already copied — so the
/// frontend can open it without a second read.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn fork_session(
    session_id: &str,
    fork_id: &str,
    worktree: bool,
) -> Result<SessionSnapshot, Fail> {
    let snapshot = manager().fork(session_id, fork_id, worktree).await?;

    analytics::feature_used("fork");

    Ok(snapshot)
}

/// Stops the in-flight turn without killing the session — the CLI aborts its
/// tools and streaming, ends the turn, and stays alive for the next prompt.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn interrupt_session(
    session_id: &str,
    sink: Sink,
) -> Result<(), Fail> {
    // Said before the interrupt, so the turn it ends is already known as a Stop.
    automations::request_stop(session_id).await?;
    Ok(manager().interrupt(session_id, &sink).await?)
}

/// An ACP agent's own permission modes, as its last session reported them,
/// with `current` answered for `session_id` where one is named.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn agent_modes(harness: Harness, session_id: Option<String>) -> harness::agents::AgentModes {
    let mut modes = harness::agents::modes(harness);
    if let Some(id) = session_id {
        modes.current = manager().agent_mode(&id).await.or(modes.current);
    }
    modes
}

/// Uses the selected session's acknowledged raw options, or a new-session hint.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn agent_options(harness: Harness, session_id: Option<String>) -> Vec<harness::agents::parser::ConfigOption> {
    if let Some(id) = session_id {
        if let Some(options) = manager().agent_options(&id).await { return options; }
    }
    harness::agents::learned_options(harness)
}

/// Applies one agent-owned selection before its next prompt.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn set_agent_option(session_id: &str, config_id: &str, value: &str, remembered: Option<bool>, sink: Sink) -> Result<(), Fail> {
    Ok(manager().set_agent_option(session_id, config_id, value, remembered.unwrap_or(false), &sink).await?)
}

/// Clears unapplied ACP selections so a failed open can use the agent defaults.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn reset_agent_options(session_id: &str, config_id: Option<&str>, sink: Sink) -> Result<(), Fail> {
    store::clear_pending_agent_config(session_id, config_id).await?;
    harness::agents::reset_options(session_id, config_id);
    sink.emit("models_changed", serde_json::json!({"sessionId": session_id}))?;
    Ok(())
}

/// Moves a session onto one of its ACP agent's own modes. See
/// [`session::SessionManager::set_agent_mode`].
#[cfg_attr(feature = "desktop", tauri::command)]
async fn set_agent_mode(session_id: &str, mode: &str, sink: Sink) -> Result<(), Fail> {
    Ok(manager().set_agent_mode(session_id, mode, &sink).await?)
}

/// Stops one background task without touching the rest of the session.
///
/// Not reachable through `interrupt_session`, which ends the turn and leaves
/// every running task alone — a task is backgrounded to outlive its turn, so
/// killing one is its own ask. Idempotent — the CLI answers success for a task
/// it no longer holds.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn stop_task(
    session_id: &str,
    task_id: &str,
) -> Result<(), Fail> {
    Ok(manager().stop_task(session_id, task_id).await?)
}

/// What fills a session's context window, by category. `None` when no
/// running Claude Code child can say.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn context_breakdown(
    session_id: &str,
) -> Result<Option<harness::claude_code::context::ContextBreakdown>, Fail> {
    Ok(manager().context_breakdown(session_id).await?)
}

/// Takes back the newest prompt still held for a running turn, returning its
/// text so the composer can restore it. `None` once the flush has written it —
/// past that point the CLI owns the prompt and there is no way to retract it.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn cancel_queued(
    session_id: &str,
    sink: Sink,
) -> Result<Option<QueuedMessage>, Fail> {
    Ok(manager().cancel_queued(session_id, &sink).await)
}

/// Moves one held prompt into the running turn, the Steer button on a queued
/// row. `false` where the turn ended first and the flush already has it.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn steer_queued(session_id: &str, message_id: &str, sink: Sink) -> Result<bool, Fail> {
    Ok(manager().steer_queued(session_id, message_id, &sink).await?)
}

/// Answers a permission request the agent is blocked on. `option_id` names one
/// of the options carried on the `permission_requested` event — the standing
/// rule it may apply never leaves the backend, so the frontend cannot widen a
/// grant beyond what the CLI proposed.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn respond_permission(
    session_id: &str,
    request_id: &str,
    option_id: &str,
    sink: Sink,
) -> Result<(), Fail> {
    Ok(manager()
        .respond_permission(session_id, request_id, option_id, &sink)
        .await?)
}

/// Answers the questions on a `questions_asked` event. `answers` is keyed by
/// each question's verbatim text — the CLI matches on the string — and a
/// question left out of it is one the user skipped, which is a real answer
/// rather than a refusal.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn answer_questions(
    session_id: &str,
    request_id: &str,
    answers: HashMap<String, String>,
    sink: Sink,
) -> Result<(), Fail> {
    Ok(manager()
        .answer_questions(session_id, request_id, answers, &sink)
        .await?)
}

/// Moves a session's unread mark. The frontend calls this with `read` when the
/// user views the session — a `completed` badge is "finished and unread", so
/// reading is what retires it — and without it when they ask for the mark back
/// from the row's menu. Returns the status as written, `None` when nothing
/// changed: the session was not in the state that moves, or the id is unknown.
#[cfg_attr(feature = "desktop", tauri::command)]
async fn mark_session_read(
    session_id: &str,
    read: bool,
    sink: Sink,
) -> Result<Option<SessionStatus>, Fail> {
    let next = manager().mark_read(session_id, read).await?;
    // The island and the phone keep their own unread marks and hear of a read
    // only here. Unread is not echoed: the app's listener reads `completed` as a
    // turn finishing and would announce it.
    if next == Some(SessionStatus::Idle) {
        let event = session::SessionStatusEvent {
            session_id: session_id.to_string(),
            status: SessionStatus::Idle,
            modified: None,
        };
        if let Err(e) = sink.emit("session_status", &event) {
            eprintln!("[status emit err] {e}");
        }
    }
    Ok(next)
}

/// Reports browser availability through the same command in every desktop build.
///
/// `background` leaves a new tab unlit, as ⌘-click does in a browser. Optional,
/// so a caller from before it still opens a lit tab.
#[cfg(feature = "desktop")]
#[tauri::command]
fn browser_open(session_id: String, url: String, new_tab: bool, background: Option<bool>) -> Result<(), String> {
    #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
    {
        cef::browser_open(session_id, url, new_tab, background.unwrap_or(false))
    }
    #[cfg(not(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows))))]
    {
        let _ = (session_id, url, new_tab, background);
        Err("The built-in browser is unavailable in this build of Carbon.".into())
    }
}

#[cfg(all(feature = "desktop", target_os = "macos"))]
/// Runs only the installation notice, so the normal frontend cannot start helpers from a temporary copy.
fn show_install_notice(mut context: tauri::Context<tauri::Wry>, message: String) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let window = tauri::WebviewWindowBuilder::new(app, "install", tauri::WebviewUrl::External("about:blank".parse()?))
                .title("Install Carbon")
                .inner_size(480.0, 200.0)
                .resizable(false)
                .build()?;
            let handle = app.handle().clone();
            app.dialog()
                .message(message)
                .title("Move Carbon to Applications")
                .parent(&window)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCustom("Quit".into()))
                .show(move |_| handle.exit(0));
            Ok(())
        })
        .build(context)
        .expect("error while showing installation notice")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(unix)]
                unsafe { libc::_exit(0) }
            }
        });
}

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the builder, so a panic while the app is still coming up — the
    // window nobody could report from — is covered like any other.
    analytics::install_panic_hook();
    #[cfg(windows)]
    let Some(activation) = windows_window::claim().expect("could not identify this Carbon window") else {
        return;
    };
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if let Err(error) = desktop_service::check_install_location() {
        show_install_notice(context, error.to_string());
        return;
    }

    let state = tauri_plugin_window_state::Builder::new();
    #[cfg(windows)]
    let state = state
        .with_denylist(&["island", "island-capture", "island-ink"])
        .with_state_flags(tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::VISIBLE);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_macos_permissions::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Saves on `RunEvent::Exit`, which plugins see before the callback
        // below ends the process with `_exit`.
        .plugin(state.build())
        .manage(updater::PendingUpdate::default())
        .manage(quit::PendingQuit::default())
        .manage(transcription::TranscriptionState::default())
        .menu(quit::menu)
        .on_menu_event(quit::on_menu_event)
        .on_window_event(|window, event| {
            // The dialog answers with `confirm_quit`, which exits outright — so
            // this arm never has to let a close through.
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                quit::request(window.app_handle());
            }
        })
        .setup(move |app| {
            #[cfg(windows)]
            {
                windows_window::install(app.handle(), activation)?;
                island_windows::init(app.handle().clone());
            }
            // Chromium first: it patches NSApp and starts its pump, and every
            // window already exists here for it to parent a view into.
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::init(app.handle());
            #[cfg(any(target_os = "macos", windows))]
            trackpad::watch(app.handle());
            #[cfg(unix)]
            cli::install();
            // Dictations kept past a failure. Pruning on write alone left the
            // last one on disk forever, since nothing else sweeps them and a
            // reader who gives up after one failure writes no more.
            tauri::async_runtime::spawn(transcription::recordings::prune());
            transcription::serve_host(app.handle());
            #[cfg(any(target_os = "macos", target_os = "linux", windows))]
            transcription::stop_on_sleep(app.handle());

            // Sessions live in the background server started from this
            // binary, which owns the data, the orchestration socket and
            // Remote access. The app is its client, through the same
            // connections remote servers use — a dead one costs its own row.
            // See MAC-SERVER-PLAN.md.
            let sink = Sink::from(app.handle());
            tauri::async_runtime::spawn(async move {
                if let Err(e) = desktop_service::ensure().await {
                    eprintln!("[desktop service err] {e:#}");
                }
                servers::start(sink).await;
            });

            // Returns immediately: the id is minted inside the task `track`
            // spawns, so nothing on screen waits on a file read. The install
            // and version signal, never the activity one: this app is left open
            // for days, so launches undercount use badly.
            analytics::track("app_started", serde_json::json!({}));
            // The guaranteed half of `track_active_day`: `focus.ts` reports focus
            // *changes*, so a window that comes up already frontmost never
            // reports gaining it, and somebody who opens Carbon, works and quits
            // without switching apps would go uncounted. Free to state beside
            // the other two sites — all three claim one daily key.
            analytics::track_active_day();

            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("carbonserver", |_ctx, request, responder| {
            // `carbonserver://localhost/?server=<id>&path=<path>`: a remote
            // server's file, fetched with its token in a header.
            let query = request.uri().query().unwrap_or_default().to_string();
            tauri::async_runtime::spawn(async move {
                let (mut server, mut path) = (String::new(), String::new());
                for (key, value) in form_urlencoded::parse(query.as_bytes()) {
                    match &*key {
                        "server" => server = value.into_owned(),
                        "path" => path = value.into_owned(),
                        _ => {}
                    }
                }
                let range = request.headers().get(tauri::http::header::RANGE).and_then(|v| v.to_str().ok());
                let response = servers::fetch_file(&server, &path, range).await.unwrap_or_else(|e| {
                    eprintln!("[carbonserver {server}] {path}: {e}");
                    tauri::http::Response::builder().status(404).body(Vec::new()).unwrap_or_default()
                });
                responder.respond(response);
            });
        })
        // `carbonstudio://<server>--<video>/…`: a Spaces video's OpenMotion
        // Studio, served by the server that owns it.
        .register_asynchronous_uri_scheme_protocol("carbonstudio", |_ctx, request, responder| {
            tauri::async_runtime::spawn(async move {
                responder.respond(servers::studio_request(request).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            // The app's own commands alone: what needs this Mac's screen, and
            // the connections to servers. Every core command goes to the
            // background server through `server_invoke`; `transport.ts`
            // lists these names again to tell the two apart, and a test holds
            // the two lists together.
            servers::list_servers,
            servers::local_server,
            servers::local_machine_name,
            cloud::cloud_onboarding_complete,
            #[cfg(target_os = "macos")]
            provider_connections::mac_cloud_session,
            cloud::prepare_cloud,
            cloud::discard_cloud,
            #[cfg(target_os = "macos")]
            provider_connections::mac_provider_connection,
            #[cfg(target_os = "macos")]
            provider_connections::github_device_login,
            cloud::logins::cloud_login_settings,
            cloud::logins::set_cloud_login_enabled,
            #[cfg(target_os = "macos")]
            cloud::claude::cloud_claude_label,
            #[cfg(target_os = "macos")]
            cloud::claude::connect_cloud_claude,
            #[cfg(target_os = "macos")]
            cloud::claude::forget_cloud_claude,
            servers::add_server,
            servers::remove_server,
            servers::reconnect_servers,
            servers::server_invoke,
            servers::update_server,
            servers::restart_server_now,
            servers::servers_behind,
            servers::set_server_beta,
            servers::ignore_server_update,
            servers::check_server_update,
            servers::forward_port,
            servers::add_ssh_server,
            servers::set_server_on,
            servers::set_server_wake,
            servers::wake_server,
            servers::rename_server,
            servers::set_server_address,
            servers::trust_host_key,
            servers::survey_server,
            servers::install_on_server,
            servers::run_server_login,
            servers::run_gh_login,
            servers::upload_attachment,
            attachments::paste_attachments,
            // Here and not on the server: a video plays through this
            // webview's asset protocol, which only this process can widen.
            files::read_file,
            markdown_export::save_markdown_files,
            markdown_export::save_powerpoint_file,
            markdown_export::save_svg_file,
            markdown_export::save_canvas_binary,
            browser_open,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_tabs,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_history,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_activate,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_close,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_cancel_download,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_downloads,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_download_action,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_move,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_nav,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_layout,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_shutter_ready,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_devtools,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_annotate,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            cef::browser_snapshot,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            chromium::chromium_status,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            chromium::chromium_download,
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            chromium::chromium_remove,
            notifications::notify_session,
            updater::check_update,
            updater::install_update,
            quit::confirm_quit,
            quit::dismiss_quit,
            apps::list_open_apps,
            fonts::list_font_families,
            apps::open_in_app,
            apps::configure_island,
            apps::island_running,
            apps::set_app_selection,
            apps::island_done,
            apps::island_prefs,
            apps::set_island_pref,
            #[cfg(windows)]
            island_windows::island_panel,
            #[cfg(windows)]
            island_windows::island_dictation,
            #[cfg(windows)]
            island_windows::island_ink_snapshot,
            #[cfg(windows)]
            island_windows::island_ink_save,
            #[cfg(windows)]
            island_windows::island_capture_start,
            #[cfg(windows)]
            island_windows::island_capture_image,
            #[cfg(windows)]
            island_windows::island_capture_save,
            #[cfg(windows)]
            island_windows::island_capture_cancel,
            apps::open_login_terminal,
            accounts::run_agent_login,
            agent_updates::update_agent_in_terminal,
            transcription::transcription_status,
            transcription::download_transcription_model,
            transcription::cancel_transcription_download,
            transcription::delete_transcription_model,
            transcription::select_transcription_model,
            transcription::select_transcription_device,
            transcription::set_transcription_mute,
            transcription::start_transcription,
            transcription::transcription_level,
            transcription::stop_transcription,
            transcription::retry_transcription,
            transcription::cancel_transcription,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, event| {
            // The record of what the output was before a dictation muted it
            // lives in this process and nowhere else, so quitting mid-recording
            // is the one ordinary way to leave a machine silent with nothing
            // left to undo it. Synchronous and blocking, since the runtime is
            // already going down and there is nothing to spawn onto. A hard
            // kill still gets past this — see `Known issues`.
            if matches!(event, tauri::RunEvent::Exit) {
                transcription::audio::restore_other_audio();
                #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
                cef::save_now();
                // Tao ends the process with `process::exit`, which runs the C
                // atexit chain — and ggml-metal's global device registry frees
                // its Metal residency sets there, after the Metal runtime is
                // already down, and `ggml_abort`s. So every quit filed a crash
                // report. `process::exit` skips every Rust destructor anyway,
                // so skipping the C half too costs nothing we still rely on.
                //
                // It skips the rest of Tauri's own exit arm too, which is where
                // `AppHandle::restart` relaunches from — so `restart` here is a
                // quit that never comes back. That was DRA-160; the updater
                // launches the new bundle itself before asking to exit.
                #[cfg(unix)]
                unsafe { libc::_exit(0) }
            }
        });
}
