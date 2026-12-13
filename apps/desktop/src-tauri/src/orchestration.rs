//! The socket an agent reaches Carbon through.
//!
//! Every other command in this app travels frontend → Rust. This one travels
//! the other way: the `carbon` CLI connects, asks for a session, and the frontend
//! learns about it from an event rather than from the return value of something
//! it called. That inversion is the whole of what this module adds — the work
//! itself goes through [`SessionManager::send_msg`], the same function the
//! composer reaches, so a session created here is not a second kind of session.
//!
//! Newline-delimited JSON over a local Unix socket or a user-restricted Windows
//! named pipe, one request per connection. The transport establishes access
//! control before accepting a request.

#[path = "orchestration/discovery.rs"]
mod discovery;
#[path = "orchestration/local.rs"]
mod local;
#[path = "orchestration/receipts.rs"]
pub(crate) mod receipts;
#[path = "orchestration/inbox.rs"]
pub(crate) mod inbox;
#[path = "orchestration/tasks.rs"]
pub(crate) mod tasks;
#[path = "orchestration/transcript.rs"]
mod transcript;
pub(crate) use transcript::conversation;
#[path = "orchestration/questions.rs"]
pub(crate) mod questions;
#[cfg(any(feature = "serve", feature = "desktop"))]
#[path = "orchestration/collect.rs"]
mod collect;

use crate::{
    drafts::{self, StoredDraft, DRAFTS_CHANGED},
    events::{ApprovalPolicy, MessageSender},
    issues::{self, IssueRef, IssueTracker},
    models::{default_model_for, id_for_arg, models_for, runs_on, Effort, ModelId},
    session::{manager, Harness},
    sink::Sink,
    store::{self, SessionIndexItem},
};
use anyhow::{bail, Context, Result};
use carbon_proto::{
    encode_line, CreateDraft, CreateSession, DraftSummary, Envelope, IssueInput, IssueLink,
    LinkIssues, ListSessions, Request, Response, SendMessage, SessionSummary, StartDraft,
    WriteIssue, MAX_LINE, OLDEST_SPOKEN, PROTOCOL_VERSION,
};
use std::path::Path;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
};

/// Emitted when a session is created by something other than the composer, so
/// the sidebar gains the row without a refetch.
///
/// Carries the index item alone, not a `SessionSnapshot`. The frontend's
/// `agent_event` listener writes into sessions it already holds and drops
/// events for ids it doesn't — so shipping a snapshot would open a window where
/// the transcript is half-built in memory and half only on disk. An index item
/// leaves the transcript unread until the row is clicked, and
/// `handleSelectSessionIndexItem` already loads it whole from disk at that
/// point.
pub const SESSION_CREATED: &str = "session_created";

/// A session's index entry changed from here — settled, unsettled, set aside —
/// carrying the entry as it now stands. The sidebar's own buttons need none:
/// the frontend made those writes and merges what they answered.
pub const SESSION_CHANGED: &str = "session_changed";

/// Emitted when `carbon issue link` or `carbon issue unlink` changes what a session
/// is tagged with, so the panel's Issue tab appears, redraws or goes away
/// without a reselect.
///
/// This socket is the one channel that reaches Rust without the frontend
/// asking, so a link made over it was invisible until the next send answered
/// with `SendOutcome.issues` — see #256. The *whole* list rides along rather
/// than a delta, which is the rule that answer already follows: re-tagging
/// replaces an entry rather than appending one.
pub const ISSUES_CHANGED: &str = "issues_changed";

/// A comment or a status write from `carbon issue`. No session rides it — the
/// write is about the issue, not a tag — so the panel drops its cache and
/// re-reads. The panel's own `update_issue` does not emit this: that path
/// paints the new status before the re-read, and forgetting the cache there
/// would wipe the paint.
pub const ISSUES_STALE: &str = "issues_stale";

/// The payload of [`ISSUES_CHANGED`].
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct IssuesChangedEvent {
    pub session_id: String,
    pub issues: Vec<IssueRef>,
}

/// A spawned session may spawn; its children may not. Walked off
/// `parent_session_id` rather than stored as a number, so there is no depth
/// field free to disagree with the chain it describes.
const MAX_DEPTH: usize = 2;

/// The socket this build listens on: `carbon-dev.sock` under `pnpm tauri dev`,
/// `carbon.sock` otherwise.
///
/// Split by build because the release app is normally running while this one is
/// being developed, and one path between them means whichever started last owns
/// the channel — `bind` unlinks the other's socket, so the app left behind
/// keeps a listener no `carbon` will ever reach again.
///
/// Under `CARBON_HOME` the socket moves with the data, so a second process on
/// its own directory takes no channel from the app's.
pub fn socket_path() -> Option<std::path::PathBuf> {
    if let Some(home) = store::home_override() {
        return carbon_proto::endpoint_in(&home, carbon_proto::SOCKET_NAME);
    }
    carbon_proto::socket_path(crate::is_dev())
}

/// What a spawned agent's `CARBON_ENDPOINT` is set to.
///
/// Injected rather than left to the CLI's own default, so a session started by
/// the dev app reaches the dev app. Without it every `carbon` call inside a dev
/// session would go to the release app's socket and create sessions in the
/// wrong sidebar.
pub fn child_endpoint() -> Option<String> {
    socket_path().map(|path| path.to_string_lossy().into_owned())
}

/// Binds the socket and serves it for the life of the process.
///
/// Errors are logged and swallowed by the caller: orchestration is a side
/// channel, and an app that refuses to start because a socket is in use would
/// be trading the whole product for a feature.
pub async fn serve(app: Sink) -> Result<()> {
    let path = socket_path().context("could not resolve the socket path")?;

    store::get_home_app_dir().await?;

    let mut listener = local::Listener::bind(&path).await
        .with_context(|| format!("could not bind {}", path.display()))?;

    tasks::start(app.clone()).await?;
    questions::start();
    inbox::start(app.clone()).await?;
    crate::pr_watch::start();
    #[cfg(any(feature = "serve", feature = "desktop"))]
    collect::start(app.clone());

    loop {
        let stream = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                eprintln!("[orchestration accept err] {e}");
                continue;
            }
        };

        let app = app.clone();
        // Per connection, so one slow create cannot hold the next caller off.
        tokio::spawn(async move {
            if let Err(e) = handle(stream, &app).await {
                eprintln!("[orchestration conn err] {e:#}");
            }
        });
    }
}

/// Reconcile durable work before the server accepts clients or starts delivery workers.
pub(crate) async fn recover_startup(app: &Sink) {
    if let Err(error) = inbox::recover_startup().await { eprintln!("[inbox recovery err] {error:#}"); }
    if let Err(error) = questions::recover_startup().await { eprintln!("[child question recovery err] {error:#}"); }
    if let Err(error) = tasks::recover_startup(app).await { eprintln!("[task recovery err] {error:#}"); }
    if let Err(error) = receipts::recover_startup().await { eprintln!("[receipt recovery err] {error:#}"); }
}

/// Which side is behind decides the cure, so the line names one command rather
/// than leaving the reader — usually an agent, reading this as tool output — to
/// work out which half to touch.
fn mismatch(theirs: u32) -> String {
    let cure = if theirs < PROTOCOL_VERSION {
        "run `carbon update`"
    } else {
        "update the Carbon app"
    };

    format!(
        "this carbon CLI speaks protocol v{theirs}, the app speaks v{PROTOCOL_VERSION} — {cure}"
    )
}

/// Answered before the request is even looked at: a CLI older than
/// [`OLDEST_SPOKEN`] must be told to upgrade, not handed a guess at what it
/// meant — and one newer than this app must be told the same, which is why `v`
/// is read on its own first. `Envelope` flattens the request in, so a variant
/// this build cannot spell fails the whole parse and the version would never
/// be seen. Anything in between is answered: the CLI stamps each request with
/// the oldest version that carries it, so an in-range line means what it says.
fn refusal(line: &str) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Version {
        v: u32,
    }
    let Version { v } = serde_json::from_str(line).ok()?;
    (!(OLDEST_SPOKEN..=PROTOCOL_VERSION).contains(&v)).then(|| mismatch(v))
}

/// Reads one request, answers it, closes. A connection carries one command so
/// that a client crashing mid-line costs nothing but itself.
async fn handle(stream: local::Stream, app: &Sink) -> Result<()> {
    #[cfg(unix)]
    { crate::peer::with_caller(crate::peer::peer_pid(&stream), handle_from(stream, app)).await }
    #[cfg(windows)]
    {
        let process = carbon_proto::windows::client_process(&stream)
            .context("could not verify the named pipe client")?;
        crate::peer::with_process(process, handle_from(stream, app)).await
    }
}

async fn handle_from(stream: local::Stream, app: &Sink) -> Result<()> {
    let (read_half, mut write_half) = tokio::io::split(stream);

    let mut line = String::new();
    let mut reader = BufReader::new(read_half.take(MAX_LINE));
    reader
        .read_line(&mut line)
        .await
        .context("could not read the request")?;

    #[cfg(all(windows, any(feature = "serve", feature = "desktop")))]
    if line == carbon_proto::windows::STOP_SERVER {
        crate::serve::shut_down(0).await;
    }

    let response = match refusal(&line) {
        Some(error) => Response::error(error),
        None => match serde_json::from_str::<Envelope>(&line) {
            // A caller's shell tool can give up long before the wait's own
            // timeout; nothing then would read the answer, so stop polling.
            // Safe only because no client half-closes after its request.
            Ok(Envelope { request: request @ Request::WaitSession(_), .. }) => {
                let mut byte = [0u8; 1];
                tokio::select! {
                    answered = route(request, app) => answered.unwrap_or_else(|e| Response::error(format!("{e:#}"))),
                    _ = reader.read(&mut byte) => return Ok(()),
                }
            }
            Ok(envelope) => match route(envelope.request, app).await {
                Ok(response) => response,
                // Reported rather than logged: the caller is an agent, and this
                // string is what it reads back as tool output.
                Err(e) => Response::error(format!("{e:#}")),
            },
            Err(e) => Response::error(format!("could not parse the request: {e}")),
        },
    };

    write_half
        .write_all(encode_line(&response)?.as_bytes())
        .await
        .context("could not write the response")?;

    Ok(())
}

/// What the socket answers: a request for another machine goes there, and one
/// naming a session this index has never heard of goes to whichever connected
/// machine holds it — asked only on that miss, so an ordinary call costs no
/// round trip. A forwarded request never comes through here, so it cannot
/// bounce on to a third machine.
async fn route(request: Request, app: &Sink) -> Result<Response> {
    // Read here and nowhere deeper: only the socket has a caller to read, and
    // the server's own relays (a task's result going home) are held to none.
    let ceiling = ceiling_for(&request).await?;
    if let Request::OnMachine(on) = request {
        return on_machine(&on.machine, *on.request, ceiling.as_ref()).await;
    }
    #[cfg(any(feature = "serve", feature = "desktop"))]
    if let Some(id) = session_named(&request) {
        if store::get_session_index_item(id).await?.is_none() {
            if let Some(machine) = elsewhere::locate(id).await {
                return on_machine(&machine, request, ceiling.as_ref()).await;
            }
        }
    }
    dispatch(request, app, ceiling).await
}

/// The broadest permission mode the work a session starts or steers may run
/// in: its own. Carried with a request forwarded to another machine, which
/// cannot ask this kernel who is calling.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ceiling {
    pub mode: ApprovalPolicy,
    /// The session the caller runs as, whose own parent chain it may still message.
    pub session_id: String,
}

impl Ceiling {
    /// What a forwarded caller's row says, for a forward from a server that
    /// carried no ceiling of its own. `None` where it restricts nothing.
    fn of(session: &SessionIndexItem) -> Option<Self> {
        (session.permission_mode != ApprovalPolicy::BypassPermissions).then(|| Ceiling {
            mode: session.permission_mode,
            session_id: session.session_id.clone(),
        })
    }
}

/// The ceiling a socket request is held to, for the requests that start or
/// steer work: the narrowest mode of the session the kernel puts the caller
/// under and the session it claims, so clearing `CARBON_SESSION_ID` lifts
/// nothing and a claim the kernel contradicts is refused. A caller under no
/// agent and claiming none is a terminal, and holds no ceiling — which a
/// process detached from its agent's tree also reads as. Bypass holds none.
async fn ceiling_for(request: &Request) -> Result<Option<Ceiling>> {
    use carbon_proto::AutomationRequest as A;
    let claimed = match request {
        Request::OnMachine(on) => return Box::pin(ceiling_for(&on.request)).await,
        Request::CreateSession(create) => create.parent_session_id.as_deref(),
        Request::CreateDraft(create) => create.parent_session_id.as_deref(),
        Request::StartDraft(start) => start.parent_session_id.as_deref(),
        Request::SendMessage(send) => send.from_session_id.as_deref(),
        Request::Automation(A::Create { parent_session_id, .. }) => parent_session_id.as_deref(),
        Request::Automation(A::Edit { .. } | A::Run { .. } | A::Resume { .. }) => None,
        _ => return Ok(None),
    };
    let kernel = crate::peer::calling_session(claimed).await;
    // A claim the kernel contradicts is refused, not merely narrowed: the claim
    // also becomes the child's recorded parent, and a parent is the one session
    // a narrower one may always message.
    if let (Some(kernel), Some(claimed)) = (kernel.as_deref(), claimed) {
        if kernel != claimed {
            bail!("CARBON_SESSION_ID names session {claimed}, but this command runs under session {kernel}. Leave the variable as Carbon set it.");
        }
    }
    let mut rows = Vec::new();
    for id in [kernel.as_deref(), claimed].into_iter().flatten() {
        if let Some(row) = store::get_session_index_item(id).await? {
            rows.push(row);
        }
    }
    let Some(mode) = rows.iter().map(|r| r.permission_mode).reduce(ApprovalPolicy::narrowest) else {
        return Ok(None);
    };
    // The kernel's session comes first where it named one, and its lineage is the one that counts.
    Ok((mode != ApprovalPolicy::BypassPermissions).then(|| Ceiling { mode, session_id: rows[0].session_id.clone() }))
}

/// Refuses steering a session freer than the caller. Its own parent chain is
/// the exception: the parent chose this child's narrower mode and asked for
/// its report, which is how a read-only reviewer hands its findings back.
async fn check_target(ceiling: Option<&Ceiling>, target: &SessionIndexItem) -> Result<()> {
    let Some(ceiling) = ceiling else { return Ok(()) };
    // What it runs as, not what it records: pi runs `auto` ungated.
    let runs = target.harness.controls().effective(target.permission_mode);
    if runs.rank() <= ceiling.mode.rank() || is_ancestor(&target.session_id, &ceiling.session_id).await? {
        return Ok(());
    }
    bail!(
        "session {} runs in {}, broader than this session's {}. A session may message one as \
         free as itself or narrower, and its own parent, never one freer. Ask the user to send it.",
        target.session_id,
        runs.as_arg(),
        ceiling.mode.as_arg(),
    )
}

/// Whether `target` sits above `session` in the chain of creates. Bounded,
/// like [`depth_of`], so an index pointing at itself cannot hang the call.
async fn is_ancestor(target: &str, session: &str) -> Result<bool> {
    let mut at = session.to_string();
    for _ in 0..=MAX_DEPTH {
        let Some(parent) = store::get_session_index_item(&at).await?.and_then(|row| row.parent_session_id) else {
            return Ok(false);
        };
        if parent == target {
            return Ok(true);
        }
        at = parent;
    }
    Ok(false)
}

/// The session a verb acts on, for [`route`] to look for elsewhere.
#[cfg(any(feature = "serve", feature = "desktop"))]
fn session_named(request: &Request) -> Option<&str> {
    match request {
        Request::Recovery(carbon_proto::RecoveryRequest::List { session_id }) => session_id.as_deref(),
        Request::Recovery(carbon_proto::RecoveryRequest::Resume { session_id, .. } | carbon_proto::RecoveryRequest::Retry { session_id, .. } | carbon_proto::RecoveryRequest::Dismiss { session_id, .. }) => Some(session_id),
        Request::DeliveryStatus(r) | Request::CancelDelivery(r) => Some(&r.session_id),
        Request::Question(carbon_proto::QuestionRequest::List { session_id, .. } | carbon_proto::QuestionRequest::Answer { session_id, .. }) => Some(session_id),
        Request::SendMessage(r) => Some(&r.session_id),
        Request::ReadSession(r) => Some(&r.session_id),
        Request::WaitSession(r) => Some(&r.session_id),
        Request::LinkIssues(r) => Some(&r.session_id),
        Request::RenameSession(r) => Some(&r.session_id),
        Request::StopSession(r) => Some(&r.session_id),
        Request::SettleSession(r) => Some(&r.session_id),
        Request::WorktreeSetup(r) => Some(&r.session_id),
        Request::SetAside(r) => Some(&r.session_id),
        Request::Share(r) => Some(&r.session_id),
        Request::Browser(r) => Some(&r.session_id),
        Request::Secret(carbon_proto::SecretRequest::Create { session_id, .. }
            | carbon_proto::SecretRequest::Status { session_id, .. }
            | carbon_proto::SecretRequest::Cancel { session_id, .. }) => Some(session_id),
        _ => None,
    }
}

/// Requests about the machine they run on — its server list, its listener,
/// which of its sessions a task reports to — which no other machine may make
/// for it.
fn this_machine_only(request: &Request) -> bool {
    matches!(
        request,
        Request::OnMachine(_)
            | Request::AddServer(_)
            | Request::ListServers
            | Request::RemoveServer(_)
            | Request::RenameServer(_)
            | Request::SetServerOn(_)
            | Request::SetServerWake(_)
            | Request::SetRemoteAccess(_)
            | Request::Task(carbon_proto::TaskRequest::Adopt { .. })
    )
}

#[cfg(any(feature = "serve", feature = "desktop"))]
async fn on_machine(machine: &str, request: Request, ceiling: Option<&Ceiling>) -> Result<Response> {
    if this_machine_only(&request) {
        bail!("`carbon machine` and `carbon server` act on this machine alone — drop --machine");
    }
    if machine == "all" {
        let Request::ListSessions(list) = request else {
            bail!("only `carbon session ls` takes --machine all");
        };
        return elsewhere::list_everywhere(list).await;
    }
    let key = request_id(&request).map(str::to_owned);
    // Before anything leaves, so a reply lost on the way back still leaves
    // the delegation for its result to be pulled by.
    let bound = collect::bind(machine, &request).await?;
    let result = async {
        // Before the receipt probe, which needs the machine answering too.
        if matches!(request, Request::CreateSession(_) | Request::StartDraft(_)) {
            crate::machines::wake_if_asleep(machine).await.map_err(anyhow::Error::msg)?;
        }
        if key.is_some() {
            let mut probe = elsewhere::identity(&request).await?;
            probe.line = encode_line(&Envelope::new(Request::LookupReceipt(carbon_proto::ReceiptLookup {
                request: Box::new(request.clone()),
            })))?.trim_end().to_string();
            let response = elsewhere::forward(machine, &probe).await?;
            if !matches!(response, Response::ReceiptMissing) {
                return Ok(response);
            }
        }
        // A send is judged here, against the row the far side holds, so a
        // server from before the ceiling still refuses what this one would.
        if let (Request::SendMessage(send), Some(_)) = (&request, ceiling) {
            if let Some(target) = elsewhere::row(machine, &send.session_id).await? {
                check_target(ceiling, &target).await?;
            }
        }
        elsewhere::forward(machine, &elsewhere::prepare(request, ceiling).await?).await
    }.await;
    if let Ok(response) = &result {
        collect::note(machine, bound.as_ref(), response).await;
    }
    result.map_err(|error: anyhow::Error| {
        match key {
            Some(key) => anyhow::anyhow!("{error:#}. No receipt was received for request {key:?}; retry only with the same --request-id and unchanged arguments. Inspect the target before using a new ID."),
            None => error,
        }
    })
}

/// The machine holding `session`, for a task's push to its parent.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn locate(session: &str) -> Option<String> {
    elsewhere::locate(session).await
}

/// Whether a machine this one reaches says it deleted `session`, from its own
/// deletion record. A machine from before `session_deleted` says nothing.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn deleted_elsewhere(session: &str) -> bool {
    let list: Vec<_> = crate::machines::load().await.into_iter().filter(|m| !m.off).collect();
    let asks = list.iter().map(|m| async move {
        let answer = tokio::time::timeout(
            crate::machines::SWEEP,
            crate::machines::call(m, "session_deleted", serde_json::json!({ "sessionId": session })),
        )
        .await;
        matches!(answer, Ok(Ok(serde_json::Value::Bool(true))))
    });
    futures_util::future::join_all(asks).await.into_iter().any(|deleted| deleted)
}

#[cfg(any(feature = "serve", feature = "desktop"))]
async fn adopt(task_id: &str, machine: &str, session: &str, request_id: Option<&str>) -> Result<Response> {
    collect::adopt(task_id, machine, session, request_id).await
}

#[cfg(not(any(feature = "serve", feature = "desktop")))]
async fn adopt(_task_id: &str, _machine: &str, _session: &str, _request_id: Option<&str>) -> Result<Response> {
    bail!("this build reaches no other machines")
}

/// A build with no serve wire has no client half to reach one with.
#[cfg(not(any(feature = "serve", feature = "desktop")))]
async fn on_machine(_machine: &str, _request: Request, _ceiling: Option<&Ceiling>) -> Result<Response> {
    bail!("this build reaches no other machines")
}

/// What a machine forwarding a request knows and the one it lands on cannot
/// look up: the calling session, the sender, and which repository a path
/// there names. The serve command `orchestrate` takes it as its arguments.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Forward {
    /// The envelope, judged by version on the far side as the socket would.
    pub line: String,
    /// The project's `origin`, so the far side finds its own checkout.
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub caller: Option<Caller>,
    #[serde(default)]
    pub sender: Option<MessageSender>,
    /// Original caller payload, before paths and base refs are localized.
    #[serde(default)]
    pub request_fingerprint: Option<String>,
    /// Stable home identity of the original forwarding server.
    #[serde(default)]
    pub request_source: Option<String>,
    /// What the caller may start: read off this kernel, which the far side
    /// cannot ask. Absent from an older server, where the far side reads it
    /// off `caller` instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ceiling: Option<Ceiling>,
}

/// The calling session's row, carried whole with its depth, since the
/// machine making its child has no index entry to walk.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Caller {
    pub session: SessionIndexItem,
    pub depth: usize,
}

/// The serve command `orchestrate`: a request a Mac forwarded, answered as the
/// socket answers one, with what the Mac carried standing in for the lookups
/// this index cannot make.
pub async fn answer_forward(forward: Forward, app: Sink) -> Response {
    let answered = async {
        if let Some(error) = refusal(&forward.line) {
            bail!(error);
        }
        let envelope: Envelope =
            serde_json::from_str(&forward.line).context("could not parse the request")?;
        let request = match envelope.request {
            Request::LookupReceipt(lookup) => return lookup_receipt(
                &lookup.request, forward.request_fingerprint.as_deref(), forward.request_source.as_deref(),
            ).await,
            request => request,
        };
        with_receipt(
            request,
            forward.request_fingerprint.clone(),
            forward.request_source.clone(),
            |mut request, receipt| async move {
                if this_machine_only(&request) {
                    bail!("that acts on the machine it runs on, so run it there");
                }
                localize(&mut request, forward.origin.as_deref()).await?;
                if let Request::WaitSession(wait) = &mut request {
                    wait.timeout_secs = wait.timeout_secs.min(transcript::FORWARDED_WAIT_SECS);
                }
                // A session `--base` from the Mac arrives as its branch, which this
                // checkout may hold only as the copy pushed to `origin`. A session id
                // this index holds is left for `resolve_base`.
                match &mut request {
                    Request::CreateSession(CreateSession {
                        base: Some(base),
                        project_path: Some(project),
                        ..
                    })
                    | Request::CreateDraft(CreateDraft {
                        base: Some(base),
                        project_path: Some(project),
                        ..
                    }) if store::get_session_index_item(base).await?.is_none() => {
                        *base = crate::git::pushed_branch(project, base).await?;
                    }
                    _ => {}
                }
                let caller = forward.caller.as_ref();
                let ceiling = forward.ceiling.clone().or_else(|| caller.and_then(|c| Ceiling::of(&c.session)));
                let ceiling = ceiling.as_ref();
                match request {
                    Request::CreateSession(create) => create_session(create, caller, receipt.as_ref(), &app, ceiling).await,
                    Request::CreateDraft(create) => create_draft(create, caller, &app, ceiling).await,
                    Request::Automation(request) => automation(request, caller, &app, ceiling).await,
                    Request::StartDraft(start) => start_draft(start, caller, &app, ceiling).await,
                    // Judged by the sending server, against this one's row.
                    Request::SendMessage(send) => send_message(send, forward.sender, receipt.as_ref(), &app, None).await,
                    // Keep the full local dispatcher out of every forwarded session-start frame.
                    other => Box::pin(dispatch_inner(other, None, &app, None)).await,
                }
            },
        ).await
    };
    answered
        .await
        .unwrap_or_else(|e| Response::error(format!("{e:#}")))
}

/// Points a project path from the forwarding Mac at this machine's checkout of
/// the same repository, matched on `origin`. Failing that, a path this machine
/// has is taken as named, which is how `--project` names one here.
async fn localize(request: &mut Request, origin: Option<&str>) -> Result<()> {
    let slot = match request {
        Request::CreateSession(create) => &mut create.project_path,
        Request::CreateDraft(create) => &mut create.project_path,
        Request::Automation(
            carbon_proto::AutomationRequest::Create { fields, .. }
            | carbon_proto::AutomationRequest::Edit { fields, .. },
        ) => &mut fields.project_path,
        // `--all` names no project, whatever path rode along.
        Request::ListSessions(list) | Request::ListDrafts(list) | Request::ListShares(list)
            if list.all =>
        {
            return Ok(());
        }
        Request::ListSessions(list) | Request::ListDrafts(list) | Request::ListShares(list) => {
            &mut list.project_path
        }
        _ => return Ok(()),
    };
    let Some(path) = slot.clone() else {
        return Ok(());
    };
    let projects = crate::projects::read_projects()
        .await
        .map_err(anyhow::Error::from)?;
    if let Some(origin) = origin {
        for project in &projects {
            if crate::git::origin(&project.path).await.as_deref() == Some(origin) {
                *slot = Some(project.path.clone());
                return Ok(());
            }
        }
    }
    if Path::new(&path).is_dir() {
        return Ok(());
    }
    let attached: Vec<_> = projects.iter().map(|p| p.path.as_str()).collect();
    bail!(
        "this machine has no checkout of {} — attach one in Carbon, or pass --project with a path here. Its projects: {}",
        origin.unwrap_or(&path),
        if attached.is_empty() { "none".to_string() } else { attached.join(", ") }
    )
}

/// Reaching other machines, through this server's own links to them
/// ([`crate::machines`]) — never the app's, so it works with the window closed
/// and on a server that has no app at all.
#[cfg(any(feature = "serve", feature = "desktop"))]
mod elsewhere {
    use super::*;
    use crate::machines;
    use anyhow::anyhow;
    use serde_json::json;

    /// The machine holding session `id`, where one does. Every machine is
    /// asked at once, each given [`machines::SWEEP`].
    pub async fn locate(id: &str) -> Option<String> {
        let list: Vec<_> = machines::load()
            .await
            .into_iter()
            .filter(|m| !m.off)
            .collect();
        let asks = list.iter().map(|m| async move {
            let row = tokio::time::timeout(
                crate::machines::SWEEP,
                machines::call(m, "session_index_item", json!({ "sessionId": id })),
            )
            .await;
            matches!(row, Ok(Ok(ref row)) if !row.is_null()).then(|| m.id.clone())
        });
        futures_util::future::join_all(asks)
            .await
            .into_iter()
            .flatten()
            .next()
    }

    /// Runs a prepared request on `machine`, a name or an id, and marks every
    /// session it answers with as that machine's.
    pub async fn forward(machine: &str, forward: &Forward) -> Result<Response> {
        let saved = machines::on(machine).await.map_err(anyhow::Error::msg)?;
        let answer = machines::call(&saved, "orchestrate", serde_json::to_value(forward)?)
            .await
            .map_err(|e| match e.starts_with("unknown command") {
                true => anyhow!(
                    "{}'s Carbon server is too old to take carbon requests — update it",
                    saved.name
                ),
                false => anyhow!(e),
            })?;
        let mut response: Response = serde_json::from_value(answer)?;
        mark_machine(&mut response, &saved.name);
        Ok(response)
    }

    /// Preserve the caller's identity before any mutable session or repository lookup.
    pub async fn identity(request: &Request) -> Result<Forward> {
        Ok(Forward {
            line: encode_line(&Envelope::new(request.clone()))?.trim_end().to_string(),
            request_fingerprint: request_id(request).map(|_| receipts::fingerprint(request)).transpose()?,
            request_source: if request_id(request).is_some() { Some(receipts::origin(&store::get_home_app_dir().await?).await?) } else { None },
            ..Forward::default()
        })
    }

    /// The row `machine` holds for session `id`, or `None` where it holds none.
    pub async fn row(machine: &str, id: &str) -> Result<Option<SessionIndexItem>> {
        let saved = machines::on(machine).await.map_err(anyhow::Error::msg)?;
        let row = machines::call(&saved, "session_index_item", json!({ "sessionId": id }))
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(serde_json::from_value(row)?)
    }

    /// Fills in what only this machine's index knows before a request leaves:
    /// the caller and sender carried whole, a session `--base` turned into the
    /// branch it names, and the project's `origin`.
    pub async fn prepare(mut request: Request, ceiling: Option<&Ceiling>) -> Result<Forward> {
        let mut forward = identity(&request).await?;
        let mut project = None;
        match &mut request {
            Request::CreateSession(create) => {
                let parent = parent_of(create.parent_session_id.as_deref()).await?;
                forward.caller = caller(parent.as_ref()).await?;
                create.project_path = project_from(create.project_path.as_deref(), parent.as_ref());
                project = create.project_path.clone();
                create.base = branch_of(create.base.take(), project.as_deref()).await?;
            }
            Request::CreateDraft(create) => {
                let parent = parent_of(create.parent_session_id.as_deref()).await?;
                forward.caller = caller(parent.as_ref()).await?;
                create.project_path = project_from(create.project_path.as_deref(), parent.as_ref());
                project = create.project_path.clone();
                create.base = branch_of(create.base.take(), project.as_deref()).await?;
            }
            Request::Automation(carbon_proto::AutomationRequest::Create {
                fields,
                parent_session_id,
            }) => {
                let parent = parent_of(parent_session_id.as_deref()).await?;
                forward.caller = caller(parent.as_ref()).await?;
                fields.project_path = project_from(fields.project_path.as_deref(), parent.as_ref());
                project = fields.project_path.clone();
                *parent_session_id = None;
            }
            Request::StartDraft(start) => {
                forward.caller = caller(
                    parent_of(start.parent_session_id.as_deref())
                        .await?
                        .as_ref(),
                )
                .await?;
            }
            Request::SendMessage(send) => {
                if let Some(from) = sender(send).await {
                    forward.sender = Some(MessageSender {
                        machine: Some(this_machine().await),
                        ..from
                    });
                }
            }
            Request::ListSessions(list) | Request::ListDrafts(list) | Request::ListShares(list) => {
                list.project_path = match list.all {
                    true => None,
                    false => scope_of(list).await?,
                };
                project = list.project_path.clone();
                list.parent_session_id = None;
            }
            _ => {}
        }
        if let Some(path) = project {
            forward.origin = crate::git::origin(&path).await;
        }
        let mut envelope = Envelope::new(request);
        if let Some(ceiling) = ceiling.filter(|_| holds_to_ceiling(&envelope.request)) {
            forward.ceiling = Some(ceiling.clone());
            // A far side from before the ceiling would ignore it, and inherit
            // the carried caller's mode, so that is clamped too.
            if let Some(caller) = forward.caller.as_mut() {
                caller.session.permission_mode = caller.session.permission_mode.narrowest(ceiling.mode);
            }
            // And refuses what it cannot hold to the ceiling rather than running it free.
            if !matches!(envelope.request, Request::CreateDraft(_)) {
                envelope.v = envelope.v.max(carbon_proto::PERMISSION_CEILING);
            }
        }
        forward.line = encode_line(&envelope)?.trim_end().to_string();
        Ok(forward)
    }

    /// The forwarded requests whose far side holds them to a carried ceiling.
    /// A send is judged before it leaves instead.
    fn holds_to_ceiling(request: &Request) -> bool {
        use carbon_proto::AutomationRequest as A;
        matches!(
            request,
            Request::CreateSession(_)
                | Request::CreateDraft(_)
                | Request::StartDraft(_)
                | Request::Automation(A::Create { .. } | A::Edit { .. } | A::Run { .. } | A::Resume { .. })
        )
    }

    async fn caller(parent: Option<&SessionIndexItem>) -> Result<Option<Caller>> {
        let Some(parent) = parent else {
            return Ok(None);
        };
        Ok(Some(Caller {
            session: parent.clone(),
            depth: depth_of(parent).await?,
        }))
    }

    /// A `--base` naming a session here means its branch there, which the far
    /// side can only find if that branch was pushed. A ref passes as written.
    async fn branch_of(base: Option<String>, project: Option<&str>) -> Result<Option<String>> {
        match (base, project) {
            (Some(base), Some(project))
                if store::get_session_index_item(&base).await?.is_some() =>
            {
                Ok(Some(resolve_base(&base, project).await?))
            }
            (base, _) => Ok(base),
        }
    }

    /// The name a relayed sender gives this machine, which the far side may
    /// hold under a name of its own.
    async fn this_machine() -> String {
        tokio::task::spawn_blocking(carbon_proto::machine_name)
            .await
            .unwrap_or_else(|_| "another machine".into())
    }

    /// `session ls --machine all`: this machine's sessions, then each
    /// connected one's, every row naming where it runs.
    pub async fn list_everywhere(list: ListSessions) -> Result<Response> {
        let forward = prepare(Request::ListSessions(list.clone()), None).await?;
        let Response::Listed { mut sessions } = list_sessions(list).await? else {
            bail!("listing this machine's sessions answered something else");
        };
        let list: Vec<_> = machines::load()
            .await
            .into_iter()
            .filter(|m| !m.off)
            .collect();
        let asks = list
            .iter()
            .map(|m| tokio::time::timeout(machines::SWEEP, self::forward(&m.id, &forward)));
        // ponytail: a machine that fails to answer is skipped unsaid; give
        // `Listed` a warnings field if agents start missing rows.
        for answer in futures_util::future::join_all(asks).await {
            if let Ok(Ok(Response::Listed { sessions: theirs })) = answer {
                sessions.extend(theirs);
            }
        }
        Ok(Response::Listed { sessions })
    }
}

/// The forward a push of `request` to another machine sends, for a parent's
/// server that pulls a task completion instead of receiving it.
#[cfg(any(feature = "serve", feature = "desktop"))]
pub(crate) async fn prepare_forward(request: Request) -> Result<Forward> {
    elsewhere::prepare(request, None).await
}

/// Receipt wrapping must not hide the remote machine from a created session's display.
fn mark_machine(response: &mut Response, machine: &str) {
    match response {
        Response::Recorded { response, .. } => mark_machine(response, machine),
        Response::Created { session, .. } | Response::Session { session } => session.machine = Some(machine.to_string()),
        Response::Listed { sessions } => {
            for session in sessions { session.machine = Some(machine.to_string()); }
        }
        _ => {}
    }
}

fn request_id(request: &Request) -> Option<&str> {
    match request {
        Request::CreateSession(create) => create.request_id.as_deref(),
        Request::SendMessage(send) => send.request_id.as_deref(),
        _ => None,
    }
}

/// Both socket dispatch and forwarded dispatch reserve before resolving mutable session state.
async fn with_receipt<F, Fut>(request: Request, fingerprint: Option<String>, source: Option<String>, action: F) -> Result<Response>
where
    F: FnOnce(Request, Option<carbon_proto::OperationReceipt>) -> Fut,
    Fut: std::future::Future<Output = Result<Response>>,
{
    let Some(id) = request_id(&request).map(str::to_owned) else {
        return action(request, None).await;
    };
    let fingerprint = match fingerprint {
        Some(hash) => hash,
        None => receipts::fingerprint(&request)?,
    };
    let target = match &request {
        Request::SendMessage(send) => Some(send.session_id.clone()),
        _ => None,
    };
    let root = receipt_directory(&request, source.as_deref()).await?;
    let tracked = matches!(&request, Request::CreateSession(c) if c.task.is_some()) || matches!(&request, Request::SendMessage(s) if s.task.is_some());
    let durable = matches!(&request, Request::SendMessage(send) if send.durable);
    let response = receipts::execute(&root, &id, fingerprint, target.as_deref(), |receipt| action(request, Some(receipt))).await?;
    if tracked { return refresh_task(response).await; }
    if durable {
        return refresh_delivery(response).await;
    }
    Ok(response)
}

async fn refresh_task(response: Response) -> Result<Response> {
    match &response {
        Response::Recorded { receipt, .. } | Response::Uncertain { receipt, .. } => {
            if let Ok(Some(mut task)) = tasks::by_operation(&receipt.operation_id).await {
                if let Response::Recorded { response, .. } = &response {
                    if let Response::Task { task: saved } = response.as_ref() {
                        if saved.configuration.is_some() { task.configuration = saved.configuration.clone(); }
                    }
                }
                return Ok(Response::Recorded { receipt: receipt.clone(), response: Box::new(Response::Task { task }) });
            }
        }
        _ => {}
    }
    Ok(response)
}

/// The inbox can prove acceptance even if the process died before saving the request's reply.
async fn refresh_delivery(response: Response) -> Result<Response> {
    let receipt = match &response {
        Response::Recorded { receipt, .. } | Response::Uncertain { receipt, .. } => receipt,
        _ => return Ok(response),
    };
    match inbox::find(&receipt.operation_id).await? {
        Some(delivery) => Ok(Response::Recorded {
            receipt: receipt.clone(),
            response: Box::new(Response::Delivery { delivery }),
        }),
        None => Ok(response),
    }
}

/// A probe uses the same scope as execution, before parent or base resolution can fail.
async fn lookup_receipt(request: &Request, fingerprint: Option<&str>, source: Option<&str>) -> Result<Response> {
    let id = request_id(request).context("receipt lookup requires a keyed session create or send")?;
    let fingerprint = match fingerprint {
        Some(hash) => hash.to_string(),
        None => receipts::fingerprint(request)?,
    };
    let root = receipt_directory(request, source).await?;
    let response = receipts::lookup(&root, id, &fingerprint).await?.unwrap_or(Response::ReceiptMissing);
    if matches!(request, Request::CreateSession(c) if c.task.is_some()) || matches!(request, Request::SendMessage(s) if s.task.is_some()) { return refresh_task(response).await; }
    if matches!(request, Request::SendMessage(send) if send.durable) {
        return refresh_delivery(response).await;
    }
    Ok(response)
}

/// Keep direct execution and forwarded probes in one request namespace.
async fn receipt_directory(request: &Request, source: Option<&str>) -> Result<std::path::PathBuf> {
    let caller = match request {
        Request::CreateSession(create) => create.parent_session_id.as_deref(),
        Request::SendMessage(send) => send.from_session_id.as_deref(),
        _ => None,
    };
    let scope = receipts::fingerprint(&(source.unwrap_or("local"), caller))?;
    Ok(store::get_home_app_dir().await?.join("orchestration-requests").join(scope))
}

async fn dispatch(request: Request, app: &Sink, ceiling: Option<Ceiling>) -> Result<Response> {
    with_receipt(request, None, None, |request, receipt| async move {
        dispatch_inner(request, receipt.as_ref(), app, ceiling.as_ref()).await
    }).await
}

async fn dispatch_inner(
    request: Request,
    receipt: Option<&carbon_proto::OperationReceipt>,
    app: &Sink,
    ceiling: Option<&Ceiling>,
) -> Result<Response> {
    match request {
        Request::Discover(request) => discovery::request(request, app).await,
        Request::Automation(request) => automation(request, None, app, ceiling).await,
        Request::Recovery(request) => {
            use carbon_proto::RecoveryRequest;
            let value = match request {
                RecoveryRequest::Dismiss { session_id, id } => serde_json::to_value(crate::recovery::dismiss_work_recovery(session_id, id, app.clone()).await?)?,
                RecoveryRequest::List { session_id } => serde_json::to_value(crate::recovery::list_work_recovery(session_id).await?)?,
                RecoveryRequest::Resume { session_id, id } => crate::recovery::recover_work(session_id, id, crate::recovery::RecoveryAction::Resume, app.clone()).await?,
                RecoveryRequest::Retry { session_id, id } => crate::recovery::recover_work(session_id, id, crate::recovery::RecoveryAction::Retry, app.clone()).await?,
            };
            Ok(Response::Recovery { value })
        }
        Request::Task(carbon_proto::TaskRequest::Adopt { task_id, machine, session_id, request_id }) => {
            adopt(&task_id, &machine, &session_id, request_id.as_deref()).await
        }
        Request::Task(request) => tasks::request(request).await,
        Request::Pr(request) => crate::pr_watch::request(request).await,
        Request::ReadSession(read) => transcript::read(read).await,
        Request::WaitSession(wait) => transcript::wait(wait).await,
        Request::Question(request) => questions::request(request, app).await,
        Request::DeliveryStatus(reference) => inbox::status(reference, false).await,
        Request::CancelDelivery(reference) => inbox::status(reference, true).await,
        Request::LookupReceipt(lookup) => lookup_receipt(&lookup.request, None, None).await,
        Request::CreateSession(create) => create_session(create, None, receipt, app, ceiling).await,
        Request::ListSessions(list) => list_sessions(list).await,
        Request::SendMessage(send) => send_message(send, None, receipt, app, ceiling).await,
        Request::LinkIssues(link) => link_issues(link, app).await,
        Request::WriteIssue(write) => write_issue(write, app).await,
        Request::Secret(request) => Ok(Response::Secret {
            data: crate::secrets::request(request, app).await.map_err(anyhow::Error::msg)?,
        }),
        Request::Canvas(request) => Ok(Response::Canvas { data: crate::canvas_commands::request(request, app).await? }),
        Request::Pages(request) => Ok(Response::Pages {
            data: crate::pages::request(request, app).await.map_err(anyhow::Error::msg)?,
        }),
        Request::Board(request) => Ok(Response::Board { data: crate::atoms::board::request(request).await? }),
        Request::Video(carbon_proto::VideoRequest::Save { path, session_id }) => {
            let saved = crate::videos::save_space_video(app.clone(), path, session_id).await.map_err(anyhow::Error::msg)?;
            Ok(Response::Video { data: serde_json::to_value(saved)? })
        }
        Request::CreateDraft(create) => create_draft(create, None, app, ceiling).await,
        Request::ListDrafts(list) => list_drafts(list).await,
        Request::RemoveDraft(draft) => remove_draft(&draft.id, app).await,
        Request::StartDraft(start) => start_draft(start, None, app, ceiling).await,
        Request::Share(share) => share_port(share).await,
        Request::ListShares(list) => list_shares(list).await,
        Request::RenameSession(rename) => {
            crate::rename_session(rename.session_id.clone(), rename.title, app.clone()).await?;
            answer_session(&rename.session_id).await
        }
        Request::StopSession(stop) => {
            crate::interrupt_session(&stop.session_id, app.clone()).await?;
            answer_session(&stop.session_id).await
        }
        Request::SettleSession(settle) => settle_session(settle, app).await,
        Request::WorktreeSetup(setup) => worktree_setup(setup).await,
        #[cfg(any(feature = "serve", feature = "desktop"))]
        Request::SetRemoteAccess(set) => {
            let now = crate::remote_access::set_remote_access(app.clone(), set.on)
                .await
                .map_err(anyhow::Error::msg)?;
            Ok(Response::RemoteAccess { on: now.on })
        }
        Request::SetAside(aside) => {
            crate::set_session_flags(&aside.session_id, None, None, None, Some(aside.aside))
                .await?;
            announce_change(&[aside.session_id.clone()], app).await;
            answer_session(&aside.session_id).await
        }
        // The step's picture of the tab is the session's, kept here where the
        // session lives, and never handed to the CLI.
        Request::Browser(browser) => {
            let session = browser.session_id.clone();
            let mut response = on_screen(Request::Browser(browser)).await?;
            if let Response::Browser { data, .. } = &mut response {
                crate::surfaces::keep_frame(&session, data).await;
            }
            Ok(response)
        }
        other => on_screen(other).await,
    }
}

/// A request answered where the screen is: by the app when this is the Mac's
/// server, else here.
async fn on_screen(request: Request) -> Result<Response> {
    #[cfg(feature = "desktop")]
    if crate::is_server() {
        return ask_app(request).await;
    }
    answer_on_screen(request, true).await
}

/// The Mac's server hands the app what lives in it: browser steps while the
/// app runs Chromium, and the machine list while the app is open, since the
/// app holds that list in memory and rewrites the file whole. See
/// MAC-SERVER-PLAN.md.
#[cfg(feature = "desktop")]
async fn ask_app(request: Request) -> Result<Response> {
    let browser = match &request {
        Request::Browser(browser) => Some(browser.clone()),
        _ => None,
    };
    if let Some(browser) = browser.clone().filter(|_| !crate::serve::host_browser()) {
        return browse(browser, true).await;
    }
    let mut args = serde_json::to_value(&request)?;
    // Beside `cmd`, so an app from before frames ignores it: an app that
    // attached one unasked would hand an older server's CLI the JPEG.
    args[crate::surfaces::FRAME_KEY] = serde_json::Value::Bool(true);
    match crate::serve::host_call("request", args).await {
        Some(Ok(answer)) => Ok(serde_json::from_value(answer)?),
        Some(Err(err)) => Ok(Response::error(
            err.as_str()
                .map(str::to_string)
                .unwrap_or_else(|| err.to_string()),
        )),
        // No app, or it left between the two questions: the file is this
        // server's alone until the app opens again and reads it.
        None => answer_on_screen(request, true).await,
    }
}

/// What the Mac's server asks of the app it hosts, answered in the app.
#[cfg(feature = "desktop")]
pub async fn answer_host(cmd: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
    if let Some(reply) = crate::transcription::answer_host(cmd, &args).await {
        return reply;
    }
    match cmd {
        "canvas_view" => crate::canvas_commands::window_request(args).await,
        "secret_browser" => crate::secrets::answer_browser(args).await,
        "request" => {
            let frame = args[crate::surfaces::FRAME_KEY] == true;
            let request: Request = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let response = answer_on_screen(request, frame)
                .await
                .unwrap_or_else(|e| Response::error(format!("{e:#}")));
            serde_json::to_value(response).map_err(|e| e.to_string())
        }
        "reload_servers" => {
            crate::servers::reload().await;
            Ok(serde_json::Value::Null)
        }
        "server_waking" => {
            let id = args["id"].as_str().ok_or("server_waking wants an id")?;
            let failure = serde_json::from_value::<Option<crate::wake::Failure>>(args["failure"].clone()).ok().flatten();
            // A report with no stamp cannot be placed against the others.
            let Some(stamp) = args["boot"].as_u64().zip(args["rev"].as_u64()) else {
                return Ok(serde_json::Value::Null);
            };
            crate::wake::mirror(id, args["waking"] == true, failure, stamp);
            Ok(serde_json::Value::Null)
        }
        "show_session" => {
            let id = args["sessionId"]
                .as_str()
                .ok_or("show_session wants a sessionId")?;
            let app = crate::transcription::app().ok_or("Carbon is not ready yet.")?;
            crate::notifications::activate(app, id);
            Ok(serde_json::Value::Null)
        }
        // Only while the window has focus: the island opens on Carbon's pick when
        // tapped over Carbon, and asking here rather than by bundle id there also
        // covers `tauri dev`, whose bare binary has none.
        "selected_session" => {
            use tauri::Manager;
            let app = crate::transcription::app().ok_or("Carbon is not ready yet.")?;
            let focused = app
                .get_webview_window("main")
                .and_then(|w| w.is_focused().ok())
                .unwrap_or(false);
            Ok(serde_json::json!(focused
                .then(crate::apps::app_selection)
                .flatten()))
        }
        "close_session" => {
            #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
            if let Some(id) = args["sessionId"].as_str() {
                crate::cef::close_session(id);
            }
            Ok(serde_json::Value::Null)
        }
        _ => Err(format!("the app does not answer {cmd}")),
    }
}

/// Requests answered where the screen is: the browser, and the machine list —
/// the app's own in the app, else this server's file.
async fn answer_on_screen(request: Request, frame: bool) -> Result<Response> {
    match request {
        Request::Browser(browser) => browse(browser, frame).await,
        #[cfg(feature = "desktop")]
        list if !crate::is_server() => server_list::answer(list).await,
        #[cfg(any(feature = "serve", feature = "desktop"))]
        list => machine_list(list).await,
        #[cfg(not(any(feature = "serve", feature = "desktop")))]
        other => bail!("{other:?} is not answered here"),
    }
}

/// `carbon machine` on a server with no app to ask: a Linux `carbon-serve`, a
/// headless Mac, the Mac's own server while the window is closed.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn machine_list(request: Request) -> Result<Response> {
    use crate::machines;
    let summarize = |row: machines::Row| carbon_proto::ServerSummary {
        address: row.saved.address(),
        id: row.saved.id,
        name: row.saved.name,
        status: row.status.into(),
        error: row.error,
        wake: row.saved.wake,
    };
    let row = match request {
        Request::ListServers => {
            return Ok(Response::Servers {
                servers: machines::list().await.into_iter().map(summarize).collect(),
            });
        }
        Request::AddServer(add) => machines::add(add.name, add.address, add.token, add.wake).await,
        Request::RemoveServer(server) => machines::remove(&server.name).await,
        Request::RenameServer(rename) => machines::rename(&rename.name, &rename.new_name).await,
        Request::SetServerOn(set) => machines::set_on(&set.name, set.on).await,
        Request::SetServerWake(set) => machines::set_wake(&set.server.name, set.wake).await,
        other => bail!("{other:?} is not answered here"),
    };
    Ok(Response::Server {
        server: summarize(row.map_err(anyhow::Error::msg)?),
    })
}

/// `carbon machine`, through Settings → Servers' own commands, so the CLI is
/// refused exactly where the Add dialog would be and the page hears the same
/// `servers_changed`.
#[cfg(feature = "desktop")]
mod server_list {
    use crate::servers::{self, ServerInfo, ServerStatus};
    use anyhow::{bail, Context, Result};
    use carbon_proto::{AddServer, Request, Response, ServerSummary};

    pub async fn answer(request: Request) -> Result<Response> {
        match request {
            Request::AddServer(add) => self::add(add).await,
            Request::ListServers => Ok(Response::Servers {
                servers: servers::list_servers().into_iter().map(summarize).collect(),
            }),
            Request::RemoveServer(server) => remove(&server.name).await,
            Request::RenameServer(rename) => self::rename(rename).await,
            Request::SetServerOn(set) => set_on(set).await,
            Request::SetServerWake(set) => set_wake(set).await,
            other => bail!("{other:?} is not answered here"),
        }
    }

    async fn add(add: AddServer) -> Result<Response> {
        let name = Some(add.name);
        let added = match add.token {
            Some(token) => servers::add_server(add.address, token, name, add.wake)
                .await
                .map_err(anyhow::Error::msg)?,
            None => {
                // The whole login, port and user included: `[box]:2222` is the
                // key the add needs trusted, not `box`'s.
                let login = crate::ssh::parse(&add.address)
                    .map(|t| t.line())
                    .unwrap_or_else(|_| add.address.clone());
                servers::add_ssh_server(add.address, name, add.wake)
                    .await
                    .map_err(|f| anyhow::anyhow!(crate::machines::explain(f, &login)))?
            }
        };
        Ok(Response::Server {
            server: summarize(added),
        })
    }

    /// By name, or by id where two servers share one. An id wins outright, or
    /// a server renamed to another's id would make the cure ambiguous too.
    fn find(name: &str) -> Result<ServerInfo> {
        let list = servers::list_servers();
        if let Some(server) = list.iter().find(|s| s.id == name) {
            return Ok(server.clone());
        }
        let mut matches: Vec<_> = list.into_iter().filter(|s| s.name == name).collect();
        match matches.len() {
            0 => bail!("no server named {name}"),
            1 => Ok(matches.remove(0)),
            n => bail!(
                "{n} servers are named {name} — name one by id: {}",
                matches
                    .iter()
                    .map(|s| s.id.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }

    fn current(id: &str) -> Result<ServerInfo> {
        servers::list_servers()
            .into_iter()
            .find(|s| s.id == id)
            .context("the server was removed meanwhile")
    }

    /// Takes the token with it.
    async fn remove(name: &str) -> Result<Response> {
        let server = find(name)?;
        servers::remove_server(server.id.clone())
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(Response::Server {
            server: summarize(server),
        })
    }

    async fn rename(rename: carbon_proto::RenameServer) -> Result<Response> {
        let id = find(&rename.name)?.id;
        servers::rename_server(id.clone(), rename.new_name)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(Response::Server {
            server: summarize(current(&id)?),
        })
    }

    /// On waits for the attempt to settle, so `carbon machine connect` answers
    /// whether it connected rather than "connecting". A whole SSH connect is
    /// capped at 45s; past that the answer is the row as it stands.
    async fn set_on(set: carbon_proto::SetServerOn) -> Result<Response> {
        let id = find(&set.name)?.id;
        servers::set_server_on(id.clone(), set.on)
            .await
            .map_err(anyhow::Error::msg)?;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(50);
        while set.on
            && current(&id)?.status == ServerStatus::Connecting
            && tokio::time::Instant::now() < deadline
        {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        Ok(Response::Server {
            server: summarize(current(&id)?),
        })
    }

    async fn set_wake(set: carbon_proto::SetServerWake) -> Result<Response> {
        let id = find(&set.server.name)?.id;
        servers::set_server_wake(id.clone(), set.wake)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(Response::Server {
            server: summarize(current(&id)?),
        })
    }

    fn summarize(server: ServerInfo) -> ServerSummary {
        let status = match server.on {
            true => serde_json::to_value(server.status)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default(),
            false => "off".to_string(),
        };
        ServerSummary {
            id: server.id,
            name: server.name,
            address: server.ssh.unwrap_or(server.url),
            status,
            error: server.error,
            wake: server.wake,
        }
    }
}

/// `carbon share`: a public link to one of the session's dev servers, made on
/// this machine. Every verb answers the session's links after it.
async fn share_port(request: carbon_proto::ShareRequest) -> Result<Response> {
    use carbon_proto::ShareAction;
    let session = request.session_id;
    let done = match request.action {
        ShareAction::Start { port } => crate::share::start(&session, port, "cli").await.map(drop),
        ShareAction::Stop { port } => Ok(crate::share::stop(&session, port)),
        ShareAction::List => Ok(()),
    };
    Ok(match done {
        Ok(()) => Response::Shared {
            shares: crate::share::list(Some(&session)),
        },
        Err(message) => Response::error(message),
    })
}

/// `carbon share ls`: links in the caller's project, or every one with `--all`.
async fn list_shares(list: ListSessions) -> Result<Response> {
    let scope = scope_of(&list).await?;
    let items = store::list_session_index_items(false).await?;
    let shares = crate::share::list(None)
        .into_iter()
        .filter(|s| {
            scope.as_deref().is_none_or(|p| {
                items
                    .iter()
                    .any(|i| i.session_id == s.session_id && i.project_path == p)
            })
        })
        .collect();
    Ok(Response::Shared { shares })
}

/// Settles or unsettles through the sidebar's own command, which also stops
/// a settled session's processes and carries its hidden children along.
async fn worktree_setup(setup: carbon_proto::WorktreeSetupRequest) -> Result<Response> {
    use carbon_proto::SetupAction;
    let id = setup.session_id.as_str();
    store::get_session_index_item(id).await?.with_context(|| format!("no session {id}"))?;
    let data = match setup.action {
        SetupAction::Status => crate::worktree_setup::report(id).await?,
        SetupAction::Wait { timeout_secs } => {
            crate::worktree_setup::wait(id, std::time::Duration::from_secs(timeout_secs)).await?
        }
        SetupAction::Rerun => {
            crate::worktree_setup::rerun(id).await?;
            crate::worktree_setup::report(id).await?
        }
    };
    Ok(Response::WorktreeSetup { data })
}

async fn settle_session(settle: carbon_proto::SettleSession, app: &Sink) -> Result<Response> {
    let id = settle.session_id.as_str();
    let item = store::get_session_index_item(id)
        .await?
        .with_context(|| format!("no session {id}"))?;
    if settle.settled && manager().turn_in_flight(id).await {
        bail!("session {id} is mid-turn — settle it once the turn finishes, or stop it first");
    }
    if settle.settled && settle.delete_worktree && item.worktree_name.is_none() {
        bail!("session {id} has no worktree of its own to delete");
    }
    crate::set_session_flags(id, Some(settle.settled), None, None, None).await?;
    let mut changed = vec![id.to_string()];
    changed.extend(store::hidden_descendants(id).await?);
    let removed = match settle.settled && settle.delete_worktree {
        true => manager().remove_worktree(id).await.map(drop),
        false => Ok(()),
    };
    // The settle has landed whatever the removal answered, so the sidebar
    // hears of it before a failed removal is reported.
    announce_change(&changed, app).await;
    removed.context("settled, but the worktree was not deleted")?;
    answer_session(id).await
}

/// Index entries changed from here, re-read and handed to the sidebar, which
/// otherwise only learns of a change it made itself.
async fn announce_change(ids: &[String], app: &Sink) {
    for id in ids {
        if let Ok(Some(item)) = store::get_session_index_item(id).await {
            app.emit(SESSION_CHANGED, &item).ok();
        }
    }
}

async fn answer_session(id: &str) -> Result<Response> {
    let item = store::get_session_index_item(id)
        .await?
        .with_context(|| format!("no session {id}"))?;
    Ok(Response::Session {
        session: summarize(item),
    })
}

/// One `carbon browser` step: CEF's tabs in the Mac app, a headless Chromium
/// in a server or an app built without CEF.
/// `frame` asks for a picture of the tab on the answer, for the server that
/// will take it off before the CLI sees it.
async fn browse(request: carbon_proto::BrowserRequest, frame: bool) -> Result<Response> {
    let answered = |answer: Result<_, String>| match answer {
        Ok((output, data)) => Response::Browser { output, data },
        Err(message) => Response::error(message),
    };
    #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
    if !crate::is_server() {
        return Ok(answered(
            crate::cef::automation::run(&request.session_id, request.action, frame).await,
        ));
    }
    Ok(answered(
        crate::headless::automation::run(&request.session_id, request.action, frame).await,
    ))
}

/// A comment or a status change, with the key Carbon already holds.
///
/// The key is not in the request and not in the answer. The cache drop waits
/// until something has landed: a refusal leaves the panel's copy, which is
/// still true, and a half-landed write does not.
async fn write_issue(write: WriteIssue, app: &Sink) -> Result<Response> {
    let written = match issues::write_issue(write.identifier, write.comment, write.status).await {
        Ok(written) => written,
        Err(failed) => {
            if failed.landed {
                app.emit(ISSUES_STALE, &()).ok();
            }
            return Err(failed.into());
        }
    };
    app.emit(ISSUES_STALE, &()).ok();
    Ok(Response::Issue {
        identifier: written.identifier,
        title: written.title,
        url: written.url,
        state: written.status,
        commented: written.commented,
    })
}

/// Tags a session that already exists, or untags it.
///
/// **Written down as given, with nothing asked of the tracker.** A link is a
/// local record — this session is about that work — so making it depend on a
/// reachable Linear and a stored key meant it could fail for reasons that have
/// nothing to do with what it records. The caller is an agent that has just
/// read the issue through the tracker's own MCP server and holds the title and
/// the URL already; asking a second system for what the caller has in hand is a
/// round trip whose only contribution is a way to fail.
///
/// Every issue is applied in turn and the *whole* resulting list comes back, so
/// a caller sees what the session carries rather than a diff it has to apply to
/// what it believed. One that fails stops the run: a partial tagging reported
/// as a success is the shape of failure this protocol exists to avoid, and the
/// ones already applied are on the session the answer names.
async fn link_issues(link: LinkIssues, app: &Sink) -> Result<Response> {
    if link.issues.is_empty() {
        bail!("name at least one issue, like DRA-53");
    }

    // An unknown session is answered before anything is written, so a typo in
    // the id cannot half-apply a list.
    store::get_session_index_item(&link.session_id)
        .await?
        .with_context(|| format!("no session {}", link.session_id))?;

    let mut linked = Vec::new();
    let mut applied = 0usize;
    let mut failure = None;
    for input in &link.issues {
        match apply_issue(&link, input).await {
            Ok(list) => {
                linked = list;
                applied += 1;
            }
            Err(e) => {
                failure = Some(e);
                break;
            }
        }
    }

    // Announced before the failure is returned, since each issue is its own
    // index write: one that landed is on the session whatever the next one
    // did, and leaving it unannounced is the very staleness this event exists
    // to remove. `linked` is the whole list as of the last write that worked,
    // so it needs no assembling — but it is only *news* if something wrote,
    // and an empty list is real news when the last link was the one removed.
    if applied > 0 {
        app.emit(
            ISSUES_CHANGED,
            &IssuesChangedEvent {
                session_id: link.session_id.clone(),
                issues: linked.clone(),
            },
        )
        .ok();
    }

    if let Some(e) = failure {
        return Err(e);
    }

    Ok(Response::Linked {
        issues: linked
            .into_iter()
            .map(|issue| IssueLink {
                identifier: issue.identifier,
                title: issue.title,
                url: issue.url,
            })
            .collect(),
    })
}

/// One issue applied to one session, answering the session's whole list.
///
/// Split out of [`link_issues`] so the loop there can keep hold of a failure
/// instead of returning through it — the writes before it have already landed.
async fn apply_issue(link: &LinkIssues, input: &IssueInput) -> Result<Vec<IssueRef>> {
    let identifier = issues::parse_identifier(&input.identifier)
        .with_context(|| format!("{} is not an issue identifier", input.identifier))?;

    if link.unlink {
        store::unlink_session_issue(&link.session_id, &identifier).await
    } else {
        store::link_session_issue(
            &link.session_id,
            IssueRef {
                // By shape: `carbon issue link` asks the tracker nothing, so
                // the identifier is the only thing that can say which one
                // this belongs to — `owner/repo#12` is GitHub's.
                tracker: IssueTracker::of(&identifier),
                // No tracker call, so no stable tracker id to record. The
                // identifier stands in: `unlink_session_issue` already
                // matches on either, so a link made here is removable by
                // the panel's button and by `carbon issue unlink` alike.
                id: identifier.clone(),
                identifier,
                title: input.title.clone().unwrap_or_default(),
                url: input.url.clone().unwrap_or_default(),
            },
        )
        .await
    }
}

async fn create_session(
    create: CreateSession,
    caller: Option<&Caller>,
    receipt: Option<&carbon_proto::OperationReceipt>,
    app: &Sink,
    ceiling: Option<&Ceiling>,
) -> Result<Response> {
    if create.prompt.trim().is_empty() {
        bail!("a session needs a prompt");
    }

    let calling = calling(create.parent_session_id.as_deref(), caller).await?;
    check_depth(calling.as_ref().map(|c| c.1))?;
    let parent = calling.map(|c| c.0);

    // A hidden session is drawn in its parent's crew and nowhere else, so one
    // made from a terminal would be listed nowhere at all.
    if create.hidden && parent.is_none() {
        bail!("--hidden needs a calling session: a hidden session shows only in its parent's crew");
    }

    let project_path = resolve_project(&create, parent.as_ref())?;

    // The project is deliberately *not* attached here. The sidebar's filter
    // defaults to null and lists every session whatever its project, so a
    // session under an unattached repo is already reachable — while
    // `add_project` bumps `last_selected` and resorts the list, which would
    // let an agent's call quietly reorder the user's project picker.
    let harness = resolve_harness(create.harness.as_deref(), parent.as_ref())?;
    let model = resolve_model(create.model.as_deref(), parent.as_ref(), harness).await?;

    let effort = resolve_effort(create.effort.as_deref(), parent.as_ref(), harness)?;
    let permission_mode = resolve_mode(
        create.permission_mode.as_deref(),
        parent.as_ref(),
        ceiling.map(|c| c.mode),
        harness,
    )?;
    let fast = resolve_fast(create.fast, parent.as_ref(), harness);

    // Resolved before anything is written, so a `--base` naming a session or a
    // ref that cannot be found costs an error rather than a session sitting in
    // the sidebar on the wrong base.
    let base_ref = match create.base.as_deref() {
        Some(from) => Some(resolve_base(from, &project_path).await?),
        None => None,
    };

    let session_id = receipt.map(|r| r.session_id.clone()).unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    let manager = manager();

    let tracked = if let Some(options) = &create.task {
        let parent = parent.as_ref().context("--task needs a calling session to receive the result")?;
        Some(tasks::register(receipt.context("tracked tasks require a request ID")?, &parent.session_id, options, true).await?)
    } else { None };

    let outcome = manager
        .send_msg(
            &session_id,
            &create.prompt,
            None,
            &[],
            &[],
            &create.issues,
            harness,
            model,
            effort,
            permission_mode,
            fast,
            &project_path,
            None,
            crate::session::Checkout::New {
                name: receipt.and_then(|r| r.worktree_name.as_deref()),
                base: base_ref.as_deref(),
            },
            true,
            create.parent_session_id.as_deref(),
            create.hidden,
            create.title.as_deref(),
            // The creating session is this one's *parent*, which the sidebar
            // already draws by nesting the row. Its opening prompt is the brief,
            // not a message relayed into a conversation already under way.
            None,
            None,
            None,
            app,
        )
        .await;
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => {
            if let Some(task) = &tracked { tasks::failed(&task.operation_id, &format!("{error:#}")).await?; }
            return Err(error.context(receipts::SubmissionStarted));
        }
    };

    let item = outcome
        .snapshot
        .map(|s| s.index_item)
        .context("the session was created but returned no index entry")
        .map_err(|error| error.context(receipts::SubmissionStarted))?;

    // Announced again with what the spawn resolved; the first went out at the index write.
    app.emit(SESSION_CREATED, &item).ok();

    let configuration = discovery::configuration(&item).await;
    if let Some(mut task) = tracked {
        task.configuration = Some(configuration);
        return Ok(Response::Task { task });
    }
    Ok(Response::Created {
        configuration: Some(configuration),
        session: summarize(item),
        base_ref,
    })
}

/// Saves a task for later with the picks `carbon new` would have given it, and
/// always with a worktree: an agent that leaves work for the reader has no
/// standing to put it in the reader's own checkout.
/// `carbon automation`. Project, agent and model default to the calling
/// session's, as a draft's do; the stance defaults to asking every time.
async fn automation(
    request: carbon_proto::AutomationRequest,
    caller: Option<&Caller>,
    app: &Sink,
    ceiling: Option<&Ceiling>,
) -> Result<Response> {
    use crate::automations::{self, Change, Verb};
    use carbon_proto::{AutomationFields, AutomationRequest as A};
    fn change(fields: AutomationFields) -> Result<Change> {
        Ok(Change {
            name: fields.name,
            prompt: fields.prompt,
            schedule: fields.schedule,
            timezone: fields.timezone,
            stance: fields.permission_mode.as_deref().map(stance).transpose()?,
            ..Change::default()
        })
    }
    let data = match request {
        A::List => automations::cli_list().await?,
        A::Create { fields, parent_session_id } => {
            let parent = calling(parent_session_id.as_deref(), caller).await?.map(|c| c.0);
            let project = project_from(fields.project_path.as_deref(), parent.as_ref())
                .context("no project — run this inside a git repo or pass --project")?;
            let harness = resolve_harness(fields.harness.as_deref(), parent.as_ref())?;
            let model = resolve_model(fields.model.as_deref(), parent.as_ref(), harness).await?;
            let mut change = change(fields)?;
            // Asking every time unless named, narrowed to the caller's own; a
            // named one broader than that is refused below.
            let stance = match (change.stance, ceiling) {
                (Some(named), _) => named,
                (None, Some(ceiling)) => ApprovalPolicy::Manual.narrowest(ceiling.mode),
                (None, None) => ApprovalPolicy::Manual,
            };
            check_stance(ceiling, stance)?;
            if change.stance.is_none() && !harness.controls().modes.contains(&stance) {
                bail!(
                    "this session runs in {}, and {} automations have no stance that narrow. Ask \
                     the user to create it, or pick another agent with --harness.",
                    stance.as_arg(),
                    harness.label(),
                );
            }
            change.stance = Some(stance);
            automations::create_from(Change {
                project: Some(project),
                harness: Some(harness),
                model: Some(model),
                ..change
            })
            .await?
        }
        A::Edit { id, fields } => {
            let (id, current, stance) = automations::agent_of(&id).await?;
            // The stance it runs in after the edit, named or kept: an edit to
            // a freer automation's prompt is a prompt that runs freer.
            let after = fields.permission_mode.as_deref().map(self::stance).transpose()?.unwrap_or(stance);
            check_stance(ceiling, after)?;
            let harness = fields
                .harness
                .as_deref()
                .map(|h| resolve_harness(Some(h), None))
                .transpose()?;
            let target = harness.unwrap_or(current);
            // A new agent with no model named takes that agent's default, since
            // the old model rarely runs on it.
            let model = match fields.model.as_deref() {
                Some(alias) => Some(resolve_model(Some(alias), None, target).await?),
                None if target != current => Some(resolve_model(None, None, target).await?),
                None => None,
            };
            let project = fields.project_path.as_deref().and_then(|p| project_from(Some(p), None));
            automations::edit_from(&id, Change { project, harness, model, ..change(fields)? }).await?
        }
        A::Run { id } => {
            check_stance(ceiling, automations::agent_of(&id).await?.2)?;
            automations::act(&id, Verb::Run, app).await?
        }
        A::Pause { id } => automations::act(&id, Verb::Pause, app).await?,
        A::Resume { id } => {
            check_stance(ceiling, automations::agent_of(&id).await?.2)?;
            automations::act(&id, Verb::Resume, app).await?
        }
        A::Remove { id } => automations::act(&id, Verb::Remove, app).await?,
    };
    Ok(Response::Automation { data })
}

/// Refuses an automation that would run freer than the session creating or editing it.
fn check_stance(ceiling: Option<&Ceiling>, stance: ApprovalPolicy) -> Result<()> {
    match ceiling {
        Some(ceiling) if stance.rank() > ceiling.mode.rank() => bail!(
            "the automation would run in {}, broader than this session's {}. A session may \
             schedule work as free as itself or narrower, never freer. Ask the user to set that \
             stance in the app.",
            stance.as_arg(),
            ceiling.mode.as_arg(),
        ),
        _ => Ok(()),
    }
}

/// `--permission-mode` on `carbon session new`, by the flag's names. Case and
/// separators are loose; `acceptEdits` is refused rather than read as `auto`,
/// which would widen what was asked.
fn mode_named(text: &str) -> Result<ApprovalPolicy> {
    Ok(match text.to_ascii_lowercase().replace(['-', '_', ' '], "").as_str() {
        "plan" => ApprovalPolicy::Plan,
        "manual" | "ask" | "askeverytime" => ApprovalPolicy::Manual,
        "dontask" => ApprovalPolicy::DontAsk,
        "auto" => ApprovalPolicy::Auto,
        "bypass" | "bypasspermissions" => ApprovalPolicy::BypassPermissions,
        _ => bail!("unknown permission mode {text:?} — use plan, manual, dontAsk, auto or bypassPermissions"),
    })
}

/// The mode a new session runs in: the one named, else its parent's, and
/// never broader than the calling session's `ceiling`.
///
/// A named mode broader than the ceiling is refused, and so is one the harness
/// would run as something else. An inherited one the harness lacks steps down
/// ([`HarnessControls::step_down`]), since nobody asked for it by name. With
/// neither parent nor ceiling — a terminal — the default stands, as before.
///
/// [`HarnessControls::step_down`]: crate::harness::HarnessControls::step_down
fn resolve_mode(
    requested: Option<&str>,
    parent: Option<&SessionIndexItem>,
    ceiling: Option<ApprovalPolicy>,
    harness: Harness,
) -> Result<ApprovalPolicy> {
    let controls = harness.controls();
    if let Some(text) = requested {
        let mode = mode_named(text)?;
        // An ACP agent runs its own agent mode and reads none of these.
        if matches!(harness, Harness::Acp(_)) {
            bail!("{} picks its own mode, so --permission-mode does not apply to it", harness.label());
        }
        if let Some(ceiling) = ceiling.filter(|c| mode.rank() > c.rank()) {
            bail!(
                "--permission-mode {} is broader than {}, the calling session's. A session may \
                 start one as free as itself or narrower, never freer.",
                mode.as_arg(),
                ceiling.as_arg(),
            );
        }
        let runs = controls.effective(mode);
        if runs != mode {
            let offered: Vec<_> = controls.offered().into_iter().map(ApprovalPolicy::as_arg).collect();
            bail!(
                "{} does not offer {} — it would run as {}. Use one of: {}",
                harness.label(),
                mode.as_arg(),
                runs.as_arg(),
                offered.join(", "),
            );
        }
        return Ok(mode);
    }
    let inherited = parent.map(|p| p.permission_mode);
    if inherited.is_none() && ceiling.is_none() {
        return Ok(ApprovalPolicy::default());
    }
    let mode = ceiling.into_iter().fold(inherited.unwrap_or_default(), ApprovalPolicy::narrowest);
    controls
        .step_down(mode)
        .with_context(|| format!("{} offers no mode as narrow as {}", harness.label(), mode.as_arg()))
}

/// `--permission-mode`, in the composer's words or the CLI flag's. `dontAsk`
/// is left out: the automation editor has no row for it, so it would open
/// showing a stance the automation does not run under.
fn stance(text: &str) -> Result<ApprovalPolicy> {
    Ok(match text.to_ascii_lowercase().replace(['-', '_', ' '], "").as_str() {
        "manual" | "ask" | "askeverytime" => ApprovalPolicy::Manual,
        "auto" => ApprovalPolicy::Auto,
        "plan" => ApprovalPolicy::Plan,
        "bypass" | "bypasspermissions" => ApprovalPolicy::BypassPermissions,
        _ => bail!("unknown permission mode {text:?} — use manual, auto, plan or bypassPermissions"),
    })
}

async fn create_draft(
    create: CreateDraft,
    caller: Option<&Caller>,
    app: &Sink,
    ceiling: Option<&Ceiling>,
) -> Result<Response> {
    if create.prompt.trim().is_empty() {
        bail!("a draft needs a prompt");
    }
    let parent = calling(create.parent_session_id.as_deref(), caller)
        .await?
        .map(|c| c.0);
    let project_path = project_from(create.project_path.as_deref(), parent.as_ref())
        .context("no project — run this inside a git repo or pass --project")?;
    let harness = resolve_harness(create.harness.as_deref(), parent.as_ref())?;
    // Checked now so a typo fails here rather than when the reader starts it;
    // stored as written, and resolved again at the start.
    if let Some(base) = create.base.as_deref() {
        resolve_base(base, &project_path).await?;
    }
    let draft = StoredDraft {
        id: uuid::Uuid::now_v7().to_string(),
        prompt: create.prompt,
        project_path,
        harness,
        model: resolve_model(create.model.as_deref(), parent.as_ref(), harness).await?,
        effort: resolve_effort(create.effort.as_deref(), parent.as_ref(), harness)?,
        // Held to the ceiling now, though nothing runs yet: whoever starts it
        // later is held to their own as well.
        permission_mode: resolve_mode(None, parent.as_ref(), ceiling.map(|c| c.mode), harness)?,
        fast: resolve_fast(create.fast, parent.as_ref(), harness),
        use_worktree: true,
        existing_worktree: None,
        base: create.base,
        created: crate::events::now_rfc3339(),
    };
    drafts::save_draft(serde_json::to_value(&draft)?).await?;
    app.emit(DRAFTS_CHANGED, ()).ok();
    Ok(Response::Draft {
        draft: summarize_draft(draft),
    })
}

/// Drafts in the caller's project, or every one with `--all`, newest first.
async fn list_drafts(list: ListSessions) -> Result<Response> {
    let scope = scope_of(&list).await?;
    let mut drafts: Vec<_> = drafts::stored()
        .await?
        .into_iter()
        .filter(|d| scope.as_deref().is_none_or(|p| d.project_path == p))
        .collect();
    drafts.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(Response::Drafts {
        drafts: drafts.into_iter().map(summarize_draft).collect(),
    })
}

/// The project a listing is narrowed to, or `None` for `--all`.
async fn scope_of(list: &ListSessions) -> Result<Option<String>> {
    if list.all {
        return Ok(None);
    }
    let parent = parent_of(list.parent_session_id.as_deref()).await?;
    Ok(project_from(list.project_path.as_deref(), parent.as_ref()))
}

/// Read before it is taken, so a draft this build cannot spell is refused
/// rather than deleted unseen.
async fn remove_draft(id: &str, app: &Sink) -> Result<Response> {
    let draft = find_draft(id).await?;
    drafts::take(id)
        .await?
        .with_context(|| format!("no draft {id}"))?;
    app.emit(DRAFTS_CHANGED, ()).ok();
    Ok(Response::Draft {
        draft: summarize_draft(draft),
    })
}

async fn find_draft(id: &str) -> Result<StoredDraft> {
    drafts::stored()
        .await?
        .into_iter()
        .find(|d| d.id == id)
        .with_context(|| format!("no draft {id}"))
}

/// Starts a draft as a session nested under the caller. The draft is taken off
/// the list first, so two starts racing make one session, and put back if the
/// start fails.
///
/// The worktree is the draft's own pick: off only where a person saved it so in
/// the app, which is the one way an agent can start work in the main checkout.
async fn start_draft(start: StartDraft, caller: Option<&Caller>, app: &Sink, ceiling: Option<&Ceiling>) -> Result<Response> {
    let draft = find_draft(&start.id).await?;
    // The draft's mode is a pick someone made, so it is refused, not narrowed.
    let runs = draft.harness.controls().effective(draft.permission_mode);
    if let Some(ceiling) = ceiling.filter(|c| runs.rank() > c.mode.rank()) {
        bail!(
            "draft {} runs in {}, broader than this session's {}. A session may start work as \
             free as itself or narrower, never freer. Ask the user to start it in the app.",
            draft.id,
            runs.as_arg(),
            ceiling.mode.as_arg(),
        );
    }
    check_depth(
        calling(start.parent_session_id.as_deref(), caller)
            .await?
            .map(|c| c.1),
    )?;
    let held = drafts::take(&draft.id)
        .await?
        .with_context(|| format!("no draft {}", draft.id))?;
    app.emit(DRAFTS_CHANGED, ()).ok();
    let started = start_session(&draft, start.parent_session_id.as_deref(), app).await;
    let Err(error) = started else { return started };
    // The prompt rides the error where the draft cannot go back, so the task
    // survives in the caller's output even with the file unwritable.
    if let Err(lost) = drafts::restore(held).await {
        bail!(
            "{error:#}, and the draft could not be put back ({lost:#}). It read:\n{}",
            draft.prompt
        );
    }
    app.emit(DRAFTS_CHANGED, ()).ok();
    Err(error)
}

async fn start_session(draft: &StoredDraft, parent: Option<&str>, app: &Sink) -> Result<Response> {
    // Read again at the start rather than trusted from the save: the branch a
    // session id names, or the ref itself, may have moved or gone since.
    let base_ref = match draft.base.as_deref() {
        Some(base) => Some(resolve_base(base, &draft.project_path).await?),
        None => None,
    };
    let session_id = uuid::Uuid::now_v7().to_string();
    let outcome = manager()
        .send_msg(
            &session_id,
            &draft.prompt,
            None,
            &[],
            &[],
            &[],
            draft.harness,
            draft.model.clone(),
            draft.effort,
            draft.permission_mode,
            draft.fast,
            &draft.project_path,
            draft.existing_worktree.as_ref().and_then(|tree| tree.branch.as_deref()),
            match &draft.existing_worktree {
                Some(tree) => crate::session::Checkout::Existing(&tree.path),
                None if draft.use_worktree => crate::session::Checkout::New { name: None, base: base_ref.as_deref() },
                None => crate::session::Checkout::Current,
            },
            true,
            parent,
            false,
            None,
            None,
            None,
            None,
            app,
        )
        .await?;
    let item = outcome
        .snapshot
        .map(|s| s.index_item)
        .context("the session was created but returned no index entry")?;

    app.emit(SESSION_CREATED, &item).ok();
    Ok(Response::Created {
        configuration: Some(discovery::configuration(&item).await),
        session: summarize(item),
        base_ref,
    })
}

/// What `--from` starts the new worktree at: a session id, a branch, or any
/// other ref.
///
/// A session id is tried first, because it is the address everywhere else in
/// `carbon` — `ls` prints it, `send` takes it — and an agent holding one should
/// not have to learn how Carbon names branches to point at that session's work.
/// A ref that happens to look like a session id is the only ambiguity, and a
/// v7 UUID is not a branch name anybody types.
///
/// The session's branch comes from [`store::session_branch`], the one reading
/// of that question, so this cannot start a reviewer on one branch while the
/// author's header names another.
///
/// **Committed work only**, and nothing here can change that: a worktree at a
/// branch tip carries what was committed and not what the author has open in
/// their editor. Usually right for a review, and said plainly in the skill,
/// because the failure is an agent reporting confidently on a tree that is
/// missing the very change the user is looking at.
pub(crate) async fn resolve_base(from: &str, project_path: &str) -> Result<String> {
    if let Some(item) = store::get_session_index_item(from).await? {
        // Read where the session actually runs, which is its worktree for a
        // worktree session — `session_branch` outranks it for a relocated one,
        // whose `cwd` is the shared project root.
        let observed = crate::git::current_branch(&item.cwd).await;
        let default = crate::git::default_branch(&item.cwd).await;
        let branch = store::session_branch(&item, observed.as_deref(), default.as_deref()).with_context(|| {
            format!(
                "session {from} is on no branch — a detached HEAD, or a directory that is not \
                 a repository. Pass a branch or a commit instead."
            )
        })?;

        // A session in another repo — or one whose branch has since been
        // deleted — names a branch this one has never heard of. Said here
        // rather than left to git, whose error names the branch without saying
        // that a session was what asked for it.
        if crate::git::resolve_commit(project_path, &branch)
            .await
            .is_none()
        {
            bail!(
                "session {from} is on branch {branch}, which {project_path} does not have — \
                 check the two are the same repository, and that the branch still exists"
            );
        }

        return Ok(branch);
    }

    if crate::git::resolve_commit(project_path, from)
        .await
        .is_some()
    {
        return Ok(from.to_string());
    }

    bail!("{from} is neither a session id nor a branch, tag or commit in {project_path}")
}

async fn list_sessions(list: ListSessions) -> Result<Response> {
    let items = store::list_session_index_items(false).await?;

    let scope = if list.all {
        None
    } else {
        let parent = match list.parent_session_id.as_deref() {
            Some(id) => store::get_session_index_item(id).await?,
            None => None,
        };
        project_from(list.project_path.as_deref(), parent.as_ref())
    };

    let sessions = items
        .into_iter()
        .filter(|i| scope.as_deref().is_none_or(|p| i.project_path == p))
        .map(summarize)
        .collect();

    Ok(Response::Listed { sessions })
}

/// How many creates deep this session already sits, up to [`MAX_DEPTH`]. A
/// session with no parent is depth 0, one created by an agent is depth 1.
///
/// The walk stops at the cap rather than counting on: anything past it is
/// refused whatever the number, and stopping is what keeps an index that
/// somehow points at itself from hanging the caller's turn.
/// Refuses a create from a caller already [`MAX_DEPTH`] deep.
fn check_depth(depth: Option<usize>) -> Result<()> {
    let Some(depth) = depth else { return Ok(()) };
    if depth >= MAX_DEPTH {
        bail!(
            "this session is {depth} levels deep already — a spawned session may create \
             sessions, but those may not create more. Ask the user to start the next \
             batch from a top-level session."
        );
    }
    Ok(())
}

async fn depth_of(item: &SessionIndexItem) -> Result<usize> {
    let mut depth = 0;
    let mut cursor = item.parent_session_id.clone();

    while let Some(id) = cursor {
        depth += 1;
        if depth >= MAX_DEPTH {
            break;
        }
        cursor = store::get_session_index_item(&id)
            .await?
            .and_then(|parent| parent.parent_session_id);
    }

    Ok(depth)
}

/// The caller's alias if it gave one, else the parent's recorded model, else
/// the harness's default. A parent indexed before models were recorded reads
/// back as `Unknown`, which has no CLI alias — so that falls through to the
/// default rather than failing a create for a field the user never chose.
///
/// Inheritance is filtered by harness, not just by "is this a model we know":
/// a Codex session spawned from a Claude one would otherwise inherit `opus`,
/// which Codex cannot run at all, and the create would fail at the spawn for a
/// choice nobody made.
///
/// Codex answers both halves itself, since its list is the machine's: an alias
/// it reports resolves even where this build's table has never heard of it, and
/// the default is the list's first row rather than a model named here that the
/// *installed* Codex may not have.
async fn resolve_model(
    requested: Option<&str>,
    parent: Option<&SessionIndexItem>,
    harness: Harness,
) -> Result<ModelId> {
    if let Some(alias) = requested {
        let found = match harness {
            Harness::Codex => crate::harness::codex::models::id_for_arg(alias).await,
            _ => id_for_arg(alias, harness),
        };

        return found.with_context(|| {
            let known: Vec<_> = models_for(harness).into_iter().map(|m| m.arg).collect();
            format!("unknown model {alias:?} — try {}", known.join(", "))
        });
    }

    if let Some(inherited) = parent
        .map(|p| p.model.clone())
        .filter(|id| runs_on(id, harness) && (harness != Harness::Vibe || parent.is_some_and(|p| p.harness == harness)))
    {
        return Ok(inherited);
    }

    Ok(match harness {
        Harness::Codex => crate::harness::codex::models::default_model().await,
        // `None` is pi's answer and means "pass no `--model`": pi is
        // multi-provider, so any constant named here might not exist on the
        // machine, and its own settings already say which model the reader
        // wants. The unset sentinel is what carries that through the index.
        _ => default_model_for(harness).unwrap_or_default(),
    })
}

/// The caller's level if it gave one, else the parent's, else `None` — which
/// `send_msg` resolves to the model's own default through
/// [`models::resolve_effort`], the same call that drops an effort a model has
/// no levels for.
///
/// Inheritance is filtered by harness for [`resolve_model`]'s reason, one step
/// further on: the two ladders share their names but not their scale. Codex
/// reasons at every level and starts at Medium, where Claude's models start at
/// High — so a Claude parent's `high` carried onto Codex sets a level nobody
/// picked, and does it silently, since Codex accepts the flag.
fn resolve_effort(
    requested: Option<&str>,
    parent: Option<&SessionIndexItem>,
    harness: Harness,
) -> Result<Option<Effort>> {
    if let Some(alias) = requested {
        return Ok(Some(Effort::from_arg(alias).with_context(|| {
            format!("unknown effort {alias:?} — try low, medium, high, xhigh, max or ultra")
        })?));
    }

    Ok(parent
        .filter(|p| p.harness == harness)
        .and_then(|p| p.effort))
}

/// The new session's fast mode: the flag if given, else the parent's, else off.
///
/// Inherited **within one harness only**, the boundary `model` and `effort`
/// already stop at. Their reason is that the two ladders share every name while
/// meaning different things; this one's is plainer — a `true` carried from a
/// Claude parent onto a Codex child turns on a paid tier on another vendor's
/// account, which is more than "run this one like me" can be read to ask for.
fn resolve_fast(
    requested: Option<bool>,
    parent: Option<&SessionIndexItem>,
    harness: Harness,
) -> bool {
    requested.unwrap_or_else(|| parent.is_some_and(|p| p.harness == harness && p.fast))
}

/// Sends a prompt into a session that already exists.
///
/// The target's *own* recorded model, effort and permission mode are passed
/// back in, which is what makes a relayed message inert: `send_msg` compares
/// them against what the child is running, finds no change, and so neither
/// switches the model nor respawns for a new effort. A message must not
/// reconfigure the session it arrives at.
///
/// Deliberately unrestricted to the parent/child pair. A child reporting a
/// review summary upward and a parent handing a child extra context are the
/// same operation, and naming the relationship would only add a rule to get
/// wrong — the id is the address.
/// `carried` is the sender a forwarding Mac looked up, which this index cannot.
async fn send_message(
    send: SendMessage,
    carried: Option<MessageSender>,
    receipt: Option<&carbon_proto::OperationReceipt>,
    app: &Sink,
    ceiling: Option<&Ceiling>,
) -> Result<Response> {
    if send.prompt.trim().is_empty() {
        bail!("a message needs some text");
    }

    let Some(target) = store::get_session_index_item(&send.session_id).await? else {
        if inbox::target_deleted(&send.session_id).await? {
            bail!(inbox::RECIPIENT_DELETED);
        }
        bail!("no session {}", send.session_id);
    };

    if target.session_id == send.from_session_id.clone().unwrap_or_default() {
        bail!("a session cannot send a message to itself");
    }
    check_target(ceiling, &target).await?;

    let from = match carried {
        Some(from) => Some(from),
        None => sender(&send).await,
    };
    let prompt = attribute(&send.prompt, from.as_ref());
    let sent = deliver_message(&send, &target, prompt, from, receipt, app).await;
    if let Some(accepted) = sent.as_ref().ok().and_then(accepted_operation) {
        mirror_on_board(&send, &target.session_id, accepted);
    }
    sent
}

/// The delivery half of [`send_message`], once the target and sender are known.
async fn deliver_message(
    send: &SendMessage,
    target: &store::SessionIndexItem,
    prompt: String,
    from: Option<MessageSender>,
    receipt: Option<&carbon_proto::OperationReceipt>,
    app: &Sink,
) -> Result<Response> {
    if let Some(options) = &send.task {
        if !send.durable { bail!("tracked sends require durable delivery"); }
        let parent = send.from_session_id.as_deref().context("--task needs a calling session to receive the result")?;
        let receipt = receipt.context("tracked tasks require a request ID")?;
        let task = tasks::register(receipt, parent, options, false).await?;
        if let Err(error) = manager().accept_inbox(receipt, &prompt, from).await {
            tasks::failed(&task.operation_id, &format!("{error:#}")).await?;
            return Err(error);
        }
        return Ok(Response::Task { task });
    }
    if send.durable {
        let receipt = receipt.context("durable messages require a request ID")?;
        return Ok(Response::Delivery { delivery: manager().accept_inbox(receipt, &prompt, from).await? });
    }

    let manager = manager();
    let outcome = manager
        .send_msg(
            &target.session_id,
            &prompt,
            None,
            &[],
            &[],
            // None named: a relayed message carries whatever it tags in its own
            // text, and must not re-aim the session it arrives at.
            &[],
            target.harness,
            target.model.clone(),
            target.effort,
            target.permission_mode,
            // The target's own, like everything beside it: a relayed message
            // must not move the session it arrives at onto another tier.
            target.fast,
            &target.cwd,
            None,
            crate::session::Checkout::Current,
            false,
            None,
            false,
            None,
            from,
            None,
            None,
            app,
        )
        .await.map_err(|error| error.context(receipts::SubmissionStarted))?;

    Ok(Response::Sent {
        queued: outcome.queued.is_some(),
    })
}

/// The identity of a send the recipient's inbox took, which is the only kind
/// Board may show: a refused, failed or plain in-memory send mirrors nothing.
/// A retried send answers the same identity, so its copy posts once.
fn accepted_operation(response: &Response) -> Option<String> {
    use carbon_proto::{DeliveryState as S, TaskState};
    match response {
        Response::Delivery { delivery } if matches!(delivery.state, S::Accepted | S::Submitting | S::Submitted) => {
            Some(delivery.message_id.clone())
        }
        Response::Task { task } if !matches!(task.state, TaskState::Failed | TaskState::Canceled) => Some(task.operation_id.clone()),
        _ => None,
    }
}

/// A handoff between two Atoms also goes up on Carbon Board, in the recipient's
/// channel, as the sender. Best effort and off the send's path: the message
/// itself always travels through Carbon.
fn mirror_on_board(send: &SendMessage, to: &str, id: String) {
    let Some(from) = send.from_session_id.clone() else { return };
    let (to, text) = (to.to_owned(), send.prompt.clone());
    tokio::spawn(async move {
        if let Err(e) = crate::atoms::board::mirror_handoff(&from, &to, &text, &id).await {
            eprintln!("[board mirror] {e:#}");
        }
    });
}

/// The prompt as the receiving *agent* will read it, with its sender named.
///
/// This and [`user_message.from`](crate::events::MessageSender) carry the same
/// fact to two different readers, and both are needed because neither can do
/// the other's job.
///
/// The agent has no channel but this text. Verified against the CLI: every
/// control-request subtype carries a setting (`set_model`,
/// `set_permission_mode`, `interrupt`, `stop_task`, `initialize`) and none
/// carries metadata, unknown fields are dropped in silence rather than
/// refused, and `--append-system-prompt` is fixed at spawn. Codex is no
/// different — `codex exec` takes a prompt and nothing beside it. So a prefix
/// is not one option among several here; it is the only one.
///
/// The transcript, meanwhile, has the field and so never parses this line back
/// out. A title holding a bracket, a reworded prefix, or a harness whose prompt
/// is shaped differently would break a regex *silently* and leave a relayed
/// message looking like the user's own. A field is either there or it isn't.
///
/// Both built from one [`MessageSender`], so the two cannot name different
/// sessions. The id rides along because it is the address: the agent answers
/// with `carbon send <id>` rather than paying a `carbon ls` to work out who asked.
///
/// A sender on another machine is named with it. `carbon session send <id>`
/// finds that machine where this one holds a token for it.
fn attribute(prompt: &str, from: Option<&MessageSender>) -> String {
    match from {
        Some(MessageSender {
            session_id,
            title,
            machine: None,
        }) => {
            format!("[message from the Carbon session \"{title}\" ({session_id})]\n\n{prompt}")
        }
        Some(MessageSender {
            session_id,
            title,
            machine: Some(machine),
        }) => {
            format!("[message from the Carbon session \"{title}\" ({session_id}) on {machine}]\n\n{prompt}")
        }
        None => prompt.to_string(),
    }
}

/// Who this message is from, as data the transcript can draw.
///
/// `None` for a call from the user's own terminal — there is no session behind
/// it — and for one whose sender has since been deleted. One lookup answers for
/// both readers, so neither the prefix nor the card claims a session the index
/// can no longer name.
async fn sender(send: &SendMessage) -> Option<MessageSender> {
    let from = send.from_session_id.as_deref()?;

    store::get_session_index_item(from)
        .await
        .ok()
        .flatten()
        .map(|item| MessageSender {
            session_id: item.session_id,
            title: item.title,
            machine: None,
        })
}

/// The caller's pick, else the parent's, else Claude Code.
fn resolve_harness(requested: Option<&str>, parent: Option<&SessionIndexItem>) -> Result<Harness> {
    let Some(requested) = requested else {
        return Ok(parent.map(|p| p.harness).unwrap_or(Harness::ClaudeCode));
    };

    // Named outright, so it has to resolve to something this build offers. The
    // tolerant `Deserialize` is for values read *off the index*, and reusing it
    // here would let `--harness` invent one.
    Harness::from_wire_name(requested).with_context(|| {
        // Named from the table rather than listed here, or the sentence goes
        // on offering two of three — which is exactly how `pi` came to be
        // refused by an app that could already run it.
        let known: Vec<_> = Harness::ALL.into_iter().map(Harness::wire_name).collect();
        format!("unknown harness {requested:?} — try {}", known.join(", "))
    })
}

fn resolve_project(create: &CreateSession, parent: Option<&SessionIndexItem>) -> Result<String> {
    project_from(create.project_path.as_deref(), parent).context(
        "no project to create the session in — pass --project, or run this from inside a repo",
    )
}

/// The caller's own answer wins, then the parent's. Canonicalized because
/// `projects.rs` canonicalizes at attach time: `/x/proj` and `/x/proj/` would
/// otherwise become two projects and split the sidebar's grouping.
fn project_from(requested: Option<&str>, parent: Option<&SessionIndexItem>) -> Option<String> {
    let raw = requested.or_else(|| parent.map(|p| p.project_path.as_str()))?;

    Some(
        std::fs::canonicalize(raw)
            .map(|p| crate::paths::plain_path(&p.to_string_lossy()))
            .unwrap_or_else(|_| raw.to_string()),
    )
}

/// The calling session, or `None` for a call from a terminal. An id that names
/// nothing is an error, since every caller then nests or scopes by it.
/// The calling session and how many creates deep it sits: read from this
/// index, or carried by the Mac that forwarded the call, whose index holds it.
// ponytail: a child made on another machine walks only edges this index holds,
// so its own children see depth 1 there; carry depth on the row if that matters.
async fn calling(
    id: Option<&str>,
    caller: Option<&Caller>,
) -> Result<Option<(SessionIndexItem, usize)>> {
    if let Some(caller) = caller {
        return Ok(Some((caller.session.clone(), caller.depth)));
    }
    let Some(parent) = parent_of(id).await? else {
        return Ok(None);
    };
    let depth = depth_of(&parent).await?;
    Ok(Some((parent, depth)))
}

async fn parent_of(id: Option<&str>) -> Result<Option<SessionIndexItem>> {
    match id {
        Some(id) => Ok(Some(
            store::get_session_index_item(id)
                .await?
                .with_context(|| format!("no session {id}"))?,
        )),
        None => Ok(None),
    }
}

fn summarize_draft(draft: StoredDraft) -> DraftSummary {
    DraftSummary {
        id: draft.id,
        prompt: draft.prompt,
        project_path: draft.project_path,
        harness: draft.harness.wire_name(),
        model: draft.model.as_str().to_string(),
        effort: draft.effort.map(|e| e.as_arg().to_string()),
        use_worktree: draft.use_worktree,
        created: draft.created,
    }
}

fn summarize(item: SessionIndexItem) -> SessionSummary {
    SessionSummary {
        session_id: item.session_id,
        title: item.title,
        cwd: item.cwd,
        project_path: item.project_path,
        branch: item.branch,
        worktree_name: item.worktree_name,
        // Through serde rather than a match, so a status added to the enum
        // cannot leave this arm reporting the wrong one.
        status: serde_json::to_value(item.status)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "idle".into()),
        modified: item.modified,
        parent_session_id: item.parent_session_id,
        hidden: item.hidden,
        machine: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Effort;

    /// Board shows a handoff only once the recipient's inbox took it, under the identity a retry repeats.
    #[test]
    fn a_handoff_is_mirrored_only_once_accepted() {
        use carbon_proto::{DeliveryState, DeliverySummary};
        let delivery = |state| Response::Delivery {
            delivery: DeliverySummary {
                message_id: "m1".into(),
                request_id: "r1".into(),
                session_id: "s-b".into(),
                from_session_id: Some("s-a".into()),
                state,
                accepted_at: "now".into(),
                detail: None,
            },
        };
        assert_eq!(accepted_operation(&delivery(DeliveryState::Accepted)).as_deref(), Some("m1"));
        assert_eq!(accepted_operation(&delivery(DeliveryState::Submitted)).as_deref(), Some("m1"));
        // A retry answers the same delivery, so it mirrors under the same key and Board keeps one copy.
        assert_eq!(accepted_operation(&delivery(DeliveryState::Accepted)), accepted_operation(&delivery(DeliveryState::Submitted)));
        for refused in [DeliveryState::Failed, DeliveryState::Canceled, DeliveryState::Uncertain] {
            assert_eq!(accepted_operation(&delivery(refused)), None, "{refused:?}");
        }
        let task = |state: &str| -> Response {
            serde_json::from_value(serde_json::json!({ "status": "task", "task": {
                "taskId": "t1", "operationId": "op1", "parentSessionId": "s-a", "childSessionId": "s-b",
                "parentTaskId": null, "awaitedTaskIds": [], "state": state, "result": null, "questions": [],
                "completionDelivery": null, "deliveryError": null, "completionAcknowledged": false,
            }}))
            .unwrap()
        };
        assert_eq!(accepted_operation(&task("queued")).as_deref(), Some("op1"));
        assert_eq!(accepted_operation(&task("failed")), None);
        // A plain send never entered the durable inbox and has nothing to key a copy on.
        assert_eq!(accepted_operation(&Response::Sent { queued: false }), None);
    }

    #[test]
    fn automation_stances_are_the_ones_the_editor_draws() {
        assert_eq!(stance("Bypass").unwrap(), ApprovalPolicy::BypassPermissions);
        assert_eq!(stance("bypassPermissions").unwrap(), ApprovalPolicy::BypassPermissions);
        assert_eq!(stance("ask-every-time").unwrap(), ApprovalPolicy::Manual);
        assert_eq!(stance("plan").unwrap(), ApprovalPolicy::Plan);
        assert!(stance("dontAsk").is_err());
        assert!(stance("yolo").is_err());
    }

    fn item(id: &str, parent: Option<&str>) -> SessionIndexItem {
        SessionIndexItem::new(
            id,
            Harness::ClaudeCode,
            "/p",
            "/p",
            None,
            None,
            "hi",
            ModelId::new("opus"),
            Some(Effort::High),
            ApprovalPolicy::Auto,
            false,
            parent,
        )
    }

    #[test]
    fn a_named_mode_may_narrow_the_ceiling_and_never_widen_it() {
        use ApprovalPolicy::*;
        let mut parent = item("p", None);
        parent.permission_mode = Auto;
        let parent = Some(&parent);
        let claude = Harness::ClaudeCode;
        assert_eq!(resolve_mode(Some("plan"), parent, Some(Auto), claude).unwrap(), Plan);
        assert_eq!(resolve_mode(Some("auto"), parent, Some(Auto), claude).unwrap(), Auto);
        let refused = resolve_mode(Some("bypassPermissions"), parent, Some(Auto), claude).unwrap_err();
        assert!(format!("{refused:#}").contains("broader than auto"), "{refused:#}");
        assert!(resolve_mode(Some("auto"), parent, Some(Plan), claude).is_err());
        assert!(resolve_mode(Some("dontAsk"), parent, Some(Manual), claude).is_err());
        // A terminal names whatever it likes.
        assert_eq!(resolve_mode(Some("bypass"), None, None, claude).unwrap(), BypassPermissions);
        assert!(resolve_mode(Some("acceptEdits"), None, None, claude).is_err());
    }

    #[test]
    fn a_named_mode_the_harness_would_run_as_another_is_refused() {
        let refused = resolve_mode(Some("plan"), None, None, Harness::Fx).unwrap_err();
        assert!(format!("{refused:#}").contains("it would run as manual"), "{refused:#}");
        assert!(resolve_mode(Some("dontAsk"), None, None, Harness::Grok).is_err());
        assert_eq!(resolve_mode(Some("plan"), None, None, Harness::Codex).unwrap(), ApprovalPolicy::Plan);
    }

    #[test]
    fn an_inherited_mode_steps_down_and_a_terminal_keeps_the_default() {
        use ApprovalPolicy::*;
        let mut parent = item("p", None);
        parent.permission_mode = DontAsk;
        // Grok runs dontAsk as yolo, so the child takes the broadest mode below it.
        assert_eq!(resolve_mode(None, Some(&parent), None, Harness::Grok).unwrap(), Manual);
        // pi gates nothing but plan, so an auto parent's pi child plans.
        parent.permission_mode = Auto;
        assert_eq!(resolve_mode(None, Some(&parent), None, Harness::Pi).unwrap(), Plan);
        // fx has no plan; its floor asks a person before every action.
        parent.permission_mode = Plan;
        assert_eq!(resolve_mode(None, Some(&parent), None, Harness::Fx).unwrap(), Manual);
        // The ceiling narrows an inherited mode too: a claimed parent freer than the caller.
        parent.permission_mode = BypassPermissions;
        assert_eq!(resolve_mode(None, Some(&parent), Some(Manual), Harness::ClaudeCode).unwrap(), Manual);
        assert_eq!(resolve_mode(None, None, Some(Plan), Harness::ClaudeCode).unwrap(), Plan);
        assert_eq!(resolve_mode(None, None, None, Harness::Pi).unwrap(), ApprovalPolicy::default());
    }

    #[test]
    fn modes_rank_by_what_runs_with_nobody_to_approve_it() {
        use ApprovalPolicy::*;
        let ranked: Vec<_> = ApprovalPolicy::ALL.into_iter().map(ApprovalPolicy::rank).collect();
        assert_eq!(ranked, [0, 1, 2, 3, 4]);
        assert_eq!(ApprovalPolicy::ALL, [Plan, Manual, DontAsk, Auto, BypassPermissions]);
        assert_eq!(Auto.narrowest(Plan), Plan);
        assert_eq!(Plan.narrowest(BypassPermissions), Plan);
    }

    /// No harness's step-down may land above the mode it started from, save
    /// the manual floor under plan.
    #[test]
    fn no_harness_steps_a_mode_up() {
        for harness in Harness::ALL {
            let controls = harness.controls();
            for mode in ApprovalPolicy::ALL {
                let Some(stepped) = controls.step_down(mode) else { continue };
                assert_eq!(controls.effective(stepped), stepped, "{harness:?} {mode:?}");
                let floor = mode == ApprovalPolicy::Plan && stepped == ApprovalPolicy::Manual;
                assert!(stepped.rank() <= mode.rank() || floor, "{harness:?} widens {mode:?} to {stepped:?}");
            }
        }
    }

    /// The two harnesses' ladders share their names and not their scale —
    /// Codex starts at Medium where Claude's models start at High — so a
    /// parent's level must not cross onto a child on the other harness. It
    /// falls through to `None`, which resolves to that model's own default.
    #[test]
    fn an_effort_does_not_cross_harnesses() {
        let parent = item("a", None);

        assert_eq!(
            resolve_effort(None, Some(&parent), Harness::ClaudeCode).unwrap(),
            Some(Effort::High)
        );
        assert_eq!(
            resolve_effort(None, Some(&parent), Harness::Codex).unwrap(),
            None
        );
        // A level the caller named stands whatever the parent ran.
        assert_eq!(
            resolve_effort(Some("max"), Some(&parent), Harness::Codex).unwrap(),
            Some(Effort::Max)
        );
    }

    /// Same boundary the effort above stops at, for a nearer reason: a `true`
    /// carried onto a child on another harness turns on a paid tier on a
    /// different vendor's account. And the bare flag means "yes", never "no" —
    /// `--fast` absent has to inherit, or a session spawned by one already
    /// running fast would quietly drop to ordinary speed.
    #[test]
    fn fast_mode_inherits_within_one_harness_and_no_further() {
        let mut parent = item("a", None);
        parent.fast = true;

        assert!(resolve_fast(None, Some(&parent), Harness::ClaudeCode));
        assert!(!resolve_fast(None, Some(&parent), Harness::Codex));
        // Named outright, it stands whatever the parent ran — both ways.
        assert!(resolve_fast(Some(true), Some(&parent), Harness::Codex));
        assert!(!resolve_fast(
            Some(false),
            Some(&parent),
            Harness::ClaudeCode
        ));
        // No parent at all is the ordinary terminal call: off.
        assert!(!resolve_fast(None, None, Harness::ClaudeCode));
    }

    #[test]
    fn summary_spells_status_the_way_the_index_does() {
        let summary = summarize(item("a", None));
        assert_eq!(summary.status, "idle");
        assert_eq!(summary.session_id, "a");
    }

    #[test]
    fn the_callers_project_beats_the_parents() {
        let parent = item("a", None);
        // Neither path exists, so canonicalize falls through and the raw value
        // stands — which is the behaviour that matters here.
        assert_eq!(
            project_from(Some("/other"), Some(&parent)).as_deref(),
            Some("/other")
        );
        assert_eq!(project_from(None, Some(&parent)).as_deref(), Some("/p"));
        assert_eq!(project_from(None, None), None);
    }

    /// The prefix is the receiving agent's only signal, so its two facts are
    /// pinned: the title it reads, and the id it can answer to.
    #[test]
    fn a_relayed_prompt_names_its_sender_and_the_id_to_reply_to() {
        let from = MessageSender {
            session_id: "abc-123".into(),
            title: "Fix the login redirect".into(),
            machine: None,
        };
        let prompt = attribute("review is done", Some(&from));

        assert!(prompt.starts_with(
            "[message from the Carbon session \"Fix the login redirect\" (abc-123)]\n\n"
        ));
        assert!(prompt.ends_with("review is done"));
    }

    /// A sender on another machine is named with it, so the agent knows where
    /// its answer goes.
    #[test]
    fn a_sender_on_another_machine_is_named() {
        let from = MessageSender {
            session_id: "abc-123".into(),
            title: "Fan out".into(),
            machine: Some("Yogesh's Mac".into()),
        };
        assert_eq!(
            attribute("go", Some(&from)),
            "[message from the Carbon session \"Fan out\" (abc-123) on Yogesh's Mac]\n\ngo"
        );
    }

    /// A prompt from the user's own terminal has no sender, and must reach the
    /// agent exactly as it was typed.
    #[test]
    fn an_unattributed_prompt_is_left_alone() {
        assert_eq!(attribute("just do it", None), "just do it");
    }

    /// Naming the wrong half is worse than naming neither: the reader runs a
    /// command that cannot fix what they have.
    #[test]
    fn the_mismatch_names_whichever_side_is_behind() {
        assert!(mismatch(PROTOCOL_VERSION - 1).contains("carbon update"));
        assert!(mismatch(PROTOCOL_VERSION + 1).contains("update the Carbon app"));
        assert!(!mismatch(PROTOCOL_VERSION + 1).contains("carbon update"));
    }

    /// CLI 0.9.0 stamps v6 on everything a stable 0.26.0 app can run, and
    /// cli-v0.8.0 stamps v6 on everything — both have to be answered here, or
    /// one release of either half breaks the other.
    #[test]
    fn a_line_in_the_spoken_range_is_answered_and_one_outside_is_refused() {
        let line = |v: u32| format!(r#"{{"v":{v},"cmd":"create_session","prompt":"hi"}}"#);

        assert_eq!(refusal(&line(OLDEST_SPOKEN)), None);
        assert_eq!(refusal(&line(PROTOCOL_VERSION)), None);
        assert!(refusal(&line(OLDEST_SPOKEN - 1))
            .unwrap()
            .contains("carbon update"));
        assert!(refusal(&line(PROTOCOL_VERSION + 1))
            .unwrap()
            .contains("update the Carbon app"));
    }

    /// Every harness the app can run is reachable by name from the CLI.
    ///
    /// This was a hand-written match of two arms, so `--harness pi` was
    /// refused by an app that could already spawn one — and the refusal named
    /// the two it did know, which read as pi not being a harness at all rather
    /// than as this function being behind.
    #[test]
    fn every_harness_can_be_asked_for_by_name() {
        for harness in Harness::ALL {
            let name = harness.wire_name();
            assert_eq!(
                resolve_harness(Some(&name), None).unwrap(),
                harness,
                "{name} is not reachable from the CLI"
            );
        }
    }

    /// And an unknown one is refused with every name it could have taken.
    #[test]
    fn an_unknown_harness_is_refused_by_naming_the_real_ones() {
        let err = resolve_harness(Some("nope"), None).unwrap_err().to_string();

        for harness in Harness::ALL {
            assert!(err.contains(&harness.wire_name()), "{err} omits a harness");
        }
    }
}
