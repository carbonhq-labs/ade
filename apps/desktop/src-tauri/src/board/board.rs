//! Carbon Board, kept by the Carbon server itself: the store and its HTTP API,
//! and on top of them the listener that follows each Board-triggered
//! automation's channel, the worker that claims tasks, and the settler that
//! answers on the board once a run ends. Always on, offline, and running while
//! the app is closed. See docs/board.md.
#[path = "access.rs"]
pub(crate) mod access;
#[path = "archive.rs"]
pub(crate) mod archive;
#[path = "backend.rs"]
pub(crate) mod backend;
#[path = "blocks.rs"]
pub(crate) mod blocks;
#[path = "engine.rs"]
pub(crate) mod engine;
#[path = "http.rs"]
pub(crate) mod http;
#[path = "profile.rs"]
pub(crate) mod profile;
#[cfg(windows)]
#[path = "pdf_windows.rs"]
mod pdf_windows;
#[path = "order.rs"]
mod order;
#[path = "refs.rs"]
pub(crate) mod refs;
#[path = "trigger.rs"]
pub(crate) mod trigger;
#[path = "ui.rs"]
pub(crate) mod ui;
#[path = "writes.rs"]
mod writes;

use crate::{automations, sink::Sink, store, Fail};
use anyhow::{anyhow, bail, Context, Result};
use backend::{Board, Filters, Native, Outcome};
use engine::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, OnceLock},
    time::Duration,
};
use tokio::{sync::Notify, task::JoinHandle};
use trigger::{Mode, Trigger};

pub const CHANGED: &str = "board_changed";

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    /// Channels others can read that the user let Carbon post in anyway.
    #[serde(default)]
    allowed: Vec<String>,
}

struct Service {
    home: PathBuf,
    saved: tokio::sync::Mutex<Saved>,
    sink: Sink,
    engine: Arc<Engine>,
    board: Arc<Native>,
}
static SERVICE: OnceLock<Service> = OnceLock::new();
static START_ERROR: OnceLock<String> = OnceLock::new();

pub(super) fn start_error() -> Option<&'static str> {
    START_ERROR.get().map(String::as_str)
}
static RECONCILE: LazyLock<Notify> = LazyLock::new(Notify::new);
static SETTLE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// What runs on the board's behalf.
#[derive(Default)]
struct Runtime {
    /// Per automation: the key it was started for, and its task.
    tasks: HashMap<String, (String, JoinHandle<()>)>,
    /// Lease renewals, by session.
    renewals: HashMap<String, JoinHandle<()>>,
    /// The listener's word per automation, for the page.
    live: HashMap<String, Value>,
}
static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(Mutex::default);

fn runtime() -> std::sync::MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(|e| e.into_inner())
}

fn service() -> Result<&'static Service> {
    SERVICE.get().context("Carbon Board could not start. Check the Carbon server log.")
}

/// The board this server keeps, for the HTTP API.
pub(crate) fn engine() -> Option<Arc<Engine>> {
    SERVICE.get().map(|s| s.engine.clone())
}

/// Refreshes views when the scheduler saves a run already linked to a post.
pub(crate) fn run_changed(channel: &str) {
    if let Some(service) = SERVICE.get() {
        service.engine.changed([channel.to_owned()]);
    }
}

/// The board as Carbon's own features use it: automations now, Atoms next.
pub(crate) fn board() -> Result<Arc<Native>> {
    Ok(service()?.board.clone())
}

fn path(home: &Path) -> PathBuf {
    home.join("board.json")
}

impl Service {
    async fn save(&self, edit: impl FnOnce(&mut Saved)) -> Result<()> {
        let mut saved = self.saved.lock().await;
        let mut next = saved.clone();
        edit(&mut next);
        store::write_private_atomic(&path(&self.home), &serde_json::to_vec_pretty(&next)?)?;
        *saved = next;
        Ok(())
    }
}

/// Opens the board under `<home>/board` and starts the supervisor, the settler
/// and the lease sweeper. Runs after automations, whose runs and cursors it reads.
pub(crate) async fn start(home: &Path, sink: Sink) -> Result<()> {
    let opened = async {
        let saved: Saved = store::read_json(&path(home)).await?;
        let engine = Engine::open(&home.join("board"), access::Principal::owner())?;
        Ok::<_, anyhow::Error>((saved, engine))
    }.await;
    let (saved, engine) = opened.map_err(|error| {
        let _ = START_ERROR.set("Carbon Board could not start. Check the Carbon server log.".into());
        error
    })?;
    let engine = Arc::new(engine);
    let _ = engine.sink.set(sink.clone());
    let board = Arc::new(Native::new(engine.clone()));
    SERVICE
        .set(Service { home: home.to_owned(), saved: tokio::sync::Mutex::new(saved), sink, engine: engine.clone(), board })
        .map_err(|_| anyhow!("Board already started"))?;
    tokio::spawn(async move {
        loop {
            engine.sweep();
            for path in archive::sweep(&engine).await {
                archive::forget(&path).await;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    tokio::spawn(async {
        loop {
            supervise().await;
            tokio::select! {
                _ = RECONCILE.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            }
        }
    });
    tokio::spawn(async {
        loop {
            settle_all().await;
            tokio::select! {
                _ = SETTLE.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            }
        }
    });
    Ok(())
}

/// Asks the supervisor to match what runs to the automations.
pub(crate) fn reconcile() {
    RECONCILE.notify_one();
}

/// Asks the settler to answer on the board for runs that just ended.
pub(crate) fn settle_soon() {
    SETTLE.notify_one();
}

/// The listener's state for one automation, for the Automations page.
pub(crate) fn live(id: &str) -> Value {
    runtime().live.get(id).cloned().unwrap_or_else(|| json!({ "state": "starting" }))
}

fn set_live(id: &str, state: &str, detail: Option<String>) {
    runtime().live.insert(id.to_owned(), json!({ "state": state, "detail": detail }));
}

async fn supervise() {
    let Ok(board) = board() else { return };
    let subs = automations::subscriptions().await;
    let mut rt = runtime();
    let wanted: HashMap<String, String> = subs.iter().map(|s| (s.id.clone(), serde_json::to_string(&s.trigger).unwrap_or_default())).collect();
    rt.tasks.retain(|id, (key, handle)| {
        let keep = wanted.get(id) == Some(key) && !handle.is_finished();
        if !keep {
            handle.abort();
        }
        keep
    });
    rt.live.retain(|id, _| wanted.contains_key(id));
    for sub in subs {
        if rt.tasks.contains_key(&sub.id) {
            continue;
        }
        let key = wanted[&sub.id].clone();
        let id = sub.id.clone();
        let handle = match sub.trigger.mode {
            Mode::Events => tokio::spawn(listen(sub.id.clone(), sub.trigger, board.clone())),
            Mode::Worker => tokio::spawn(work(sub.id.clone(), sub.trigger, board.clone())),
        };
        rt.tasks.insert(id, (key, handle));
    }
}

/// Where a reader finds a message again: Carbon Board has no page of its own,
/// so the run records the channel and thread a client reads.
fn link(message: &backend::Message) -> String {
    format!("{} #{}", message.channel, message.root())
}

fn filters(trigger: &Trigger) -> Filters {
    Filters {
        labels: trigger.label_pairs(),
        mention: trigger.mention.as_ref().map(|m| if m.eq_ignore_ascii_case("me") { "me".into() } else { m.clone() }),
    }
}

async fn backoff(id: &str, attempt: &mut u32, error: &anyhow::Error) {
    set_live(id, "error", Some(format!("{error:#}")));
    let wait = 2u64.saturating_pow((*attempt).min(5)).min(60);
    *attempt += 1;
    tokio::time::sleep(Duration::from_secs(wait)).await;
}

/// Follows one automation's channel from its saved cursor, for as long as it is wanted.
async fn listen(id: String, trigger: Trigger, board: Arc<Native>) {
    let mut attempt = 0;
    loop {
        if let Err(error) = follow(board.as_ref(), &id, &trigger).await {
            backoff(&id, &mut attempt, &error).await;
        }
    }
}

/// One follow, until the stream ends. A new trigger starts at the board's head.
async fn follow(board: &dyn Board, id: &str, trigger: &Trigger) -> Result<()> {
    let saved = automations::subscriptions().await.into_iter().find(|s| s.id == id).and_then(|s| s.cursor);
    let cursor = match saved {
        Some(cursor) => cursor,
        None => {
            let head = board.head().await?;
            automations::advance(id, &head).await?;
            head
        }
    };
    let mut follow = board.follow(&trigger.channel, &filters(trigger), &cursor).await?;
    set_live(id, "following", None);
    let me = board.principal();
    while let Some(event) = follow.events.recv().await {
        let event = event?;
        let link = event.message.as_ref().map(link).unwrap_or_default();
        automations::deliver(id, &event, &me, &link).await?;
    }
    bail!("The board stopped sending events.")
}

/// Claims ready tasks one at a time while the automation is free.
async fn work(id: String, trigger: Trigger, board: Arc<Native>) {
    let mut attempt = 0;
    loop {
        if automations::is_busy(&id).await {
            set_live(&id, "working", None);
            tokio::time::sleep(Duration::from_secs(3)).await;
            continue;
        }
        set_live(&id, "waiting", None);
        let result: Result<()> = async {
            let Some(claimed) = board.claim_ready(&trigger.channel, &trigger.label_pairs(), Duration::from_secs(backend::LEASE_SECS)).await? else {
                return Ok(());
            };
            let task_id = claimed.task.id.clone();
            match automations::start_task(&id, &claimed, &link(&claimed.task)).await {
                Ok(Some(session)) => {
                    let renewal = tokio::spawn(renew(board.clone(), task_id, claimed.lease, session.clone()));
                    runtime().renewals.insert(session, renewal);
                    Ok(())
                }
                Ok(None) => board.release(&task_id, &claimed.lease).await,
                Err(error) => {
                    let _ = board.release(&task_id, &claimed.lease).await;
                    Err(error)
                }
            }
        }
        .await;
        match result {
            Ok(()) => attempt = 0,
            Err(error) => backoff(&id, &mut attempt, &error).await,
        }
    }
}

/// Keeps a run's own claim while the run goes on, renewing at a third of the lease.
/// A claim the board ended stops the run: a run with no claim is working on what is
/// now someone else's task. The loss is recorded first, so settlement posts nothing.
async fn renew(board: Arc<Native>, task: String, lease: backend::Lease, session: String) {
    let every = Duration::from_secs(backend::LEASE_SECS / 3);
    if heartbeat(board.as_ref(), &task, &lease, every, || automations::running(&session)).await {
        eprintln!("[board renew] task {task}: the claim ended, stopping the run");
        if let Err(error) = automations::lose_lease(&session).await {
            eprintln!("[board renew] task {task}: {error:#}");
        }
        if let Ok(service) = service() {
            if let Err(error) = crate::session::manager().interrupt(&session, &service.sink).await {
                eprintln!("[board renew] stopping {session}: {error:#}");
            }
        }
    }
    runtime().renewals.remove(&session);
}

/// Renews `lease` every `every` while `running` says the run goes on. Answers true
/// once the board refuses it for good, the claim being over; a write the board
/// could not make is tried again at the next beat.
async fn heartbeat<F, Fut>(board: &dyn Board, task: &str, lease: &backend::Lease, every: Duration, running: F) -> bool
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    loop {
        tokio::time::sleep(every).await;
        if !running().await {
            return false;
        }
        match board.renew(task, lease).await {
            Ok(()) => {}
            Err(error) if final_refusal(&error) => return true,
            Err(error) => eprintln!("[board renew] task {task}: {error:#}"),
        }
    }
}

/// A refusal that settles the matter. `unavailable` is Board failing to write its
/// log, which a later pass tries again.
fn final_refusal(error: &anyhow::Error) -> bool {
    backend::reason(error).is_some_and(|r| r != "unavailable")
}

/// The reason a stopped run's hold carries. It names the run, which is how a later
/// pass tells that hold from anyone else's.
fn hold_reason(run_id: &str) -> String {
    format!("Stopped in Carbon (run {run_id}). Retry it from the automation to run it again.")
}

/// Whether `task` is still held by the hold `run_id` put on it, as Board says now.
async fn held_by(board: &dyn Board, task: &str, run_id: &str) -> Result<bool> {
    let thread = match board.thread(task).await {
        Ok(thread) => thread,
        Err(error) if final_refusal(&error) => return Ok(false),
        Err(error) => return Err(error),
    };
    let t = thread.message.task.unwrap_or_default();
    Ok(t["state"] == "blocked" && t["blocked"]["reason"].as_str() == Some(hold_reason(run_id).as_str()))
}

/// What settling a claimed task did on Board.
#[derive(Debug, Default)]
struct Published {
    reply_id: Option<String>,
    held: bool,
    notes: Vec<String>,
}

/// Answers for a worker run under its own claim: `reply` and `outcome` land together or
/// not at all, so a run whose claim ended posts nothing. A hold already written by this
/// run before a crash counts as held. Fails only on a write Board could not make, which
/// the next pass retries under the same reply key.
async fn publish(board: &dyn Board, task: &str, lease: &backend::Lease, run_id: &str, reply: Option<&str>, outcome: Outcome<'_>) -> Result<Published> {
    let key = format!("carbon-run-{run_id}");
    let mut out = Published::default();
    let mut reply = reply;
    let answer = loop {
        match board.settle(task, lease, &key, reply, outcome).await {
            Err(e) if reply.is_some() && final_refusal(&e) && backend::reason(&e) != Some("claim_lost") => {
                out.notes.push(format!("Reply refused: {e}"));
                reply = None;
            }
            answer => break answer,
        }
    };
    match answer {
        Ok(message) => {
            if let Some(message) = message {
                out.notes.push(format!("Replied in the thread (#{}).", message.id));
                out.reply_id = Some(message.id);
            }
            out.held = matches!(outcome, Outcome::Hold(_));
            out.notes.push(match outcome {
                Outcome::Complete(_) => format!("Completed task #{task}."),
                Outcome::Release => format!("Released task #{task}."),
                Outcome::Hold(_) => format!("Stopped: task #{task} is held until you retry it."),
            });
        }
        Err(e) if backend::reason(&e) == Some("claim_lost") => {
            out.held = matches!(outcome, Outcome::Hold(_)) && held_by(board, task, run_id).await?;
            out.notes.push(if out.held {
                format!("Stopped: task #{task} is held until you retry it.")
            } else {
                format!("The claim on task #{task} ended before the run did, so Carbon posted nothing and left the task as it is.")
            });
        }
        Err(e) if final_refusal(&e) => out.notes.push(format!("Task #{task}: {e}")),
        Err(e) => return Err(e),
    }
    Ok(out)
}

/// Lifts the hold `run_id` put on `task`, and no other, answering what became of it.
/// Fails, and leaves the run's Retry in place, while Board cannot write.
async fn lift_hold(board: &dyn Board, task: &str, run_id: &str) -> Result<&'static str> {
    match board.lift_hold(task, &hold_reason(run_id)).await {
        Ok(true) => Ok("Retried."),
        Ok(false) => Ok("The hold was already lifted on Board."),
        Err(error) if final_refusal(&error) => Ok("The hold was already lifted on Board."),
        Err(error) => Err(error),
    }
}

/// Whether Carbon may post in `channel`: only the owner reads it, as its grants
/// say now rather than when Carbon made it, or the user let Carbon post there
/// after being told who does.
pub(crate) async fn may_post(board: &dyn Board, channel: &str) -> Result<bool> {
    if service()?.saved.lock().await.allowed.iter().any(|c| c == channel) {
        return Ok(true);
    }
    Ok(board.readers(channel).await?.is_empty())
}

async fn settle_all() {
    for run in automations::unsettled().await {
        if let Err(error) = settle(&run).await {
            eprintln!("[board settle] run {}: {error:#}", run.run_id);
        }
    }
    // A hold lifted on Board, or by a Retry whose own record never landed, frees its run.
    let Ok(board) = board() else { return };
    for (run_id, task) in automations::held_runs().await {
        match held_by(board.as_ref(), &task, &run_id).await {
            Ok(false) => {
                if let Err(error) = automations::unheld(&run_id, "The hold was lifted on Board.").await {
                    eprintln!("[board settle] run {run_id}: {error:#}");
                }
            }
            Ok(true) => {}
            Err(error) => eprintln!("[board settle] run {run_id}: {error:#}"),
        }
    }
}

/// Answers on the board for one finished run, with that run's own claim: completes
/// its task on success, holds it when someone stopped the run, and releases it on any
/// other failure. Replies in its thread where the automation asks. A run whose claim
/// the board ended posts nothing. Refusals are recorded and the run settled; a write
/// Board could not make is retried on the next pass.
async fn settle(run: &automations::Unsettled) -> Result<()> {
    let board = board()?;
    let b = &run.board;
    let rest_at = match &run.session_id {
        Some(id) => format!("Carbon session “{}” ({id})", run.title),
        None => "Carbon".into(),
    };
    let result = match (&run.session_id, run.succeeded) {
        (Some(session), true) => automations::result_text(session).await.unwrap_or_else(|| "Done.".into()),
        _ => format!("The run did not finish: {}", run.detail.as_deref().unwrap_or("it failed")),
    };
    let allowed = may_post(board.as_ref(), &b.channel).await?;
    let wants_reply = run.trigger.as_ref().is_some_and(|t| t.reply) && (run.succeeded || run.detail.is_some());
    let mut notes = Vec::new();
    if wants_reply && !allowed && !run.lease_lost {
        notes.push(format!("Did not reply: others can read {}. Allow posting there in the automation.", b.channel));
    }
    let reply = (wants_reply && allowed).then(|| trigger::reply_text(&result, &rest_at));
    let (mut reply_id, mut held) = (None, false);

    match (b.task, &b.lease) {
        (_, _) if run.lease_lost => notes.push(format!(
            "The board ended the claim on task #{} while the run went on, so Carbon stopped the run and posted nothing.",
            b.message_id
        )),
        // A worker publishes only under its claim, so a run that kept none posts nothing.
        (true, None) => notes.push(format!("Carbon kept no claim on task #{}, so it posted nothing and left the task for its lease to run out.", b.message_id)),
        (true, Some(lease)) => {
            let note;
            let outcome = if run.succeeded {
                note = if allowed {
                    trigger::fit(&result, trigger::TASK_NOTE_LIMIT, if reply.is_some() { "the reply in this thread" } else { &rest_at })
                } else {
                    "Completed in Carbon. The result stays there: others can read this channel.".into()
                };
                Outcome::Complete(&note)
            } else if run.stopped {
                note = hold_reason(&run.run_id);
                Outcome::Hold(&note)
            } else {
                Outcome::Release
            };
            let done = publish(board.as_ref(), &b.message_id, lease, &run.run_id, reply.as_deref(), outcome).await?;
            (reply_id, held) = (done.reply_id, done.held);
            notes.extend(done.notes);
        }
        (false, _) => {
            if let Some(text) = &reply {
                let key = format!("carbon-run-{}", run.run_id);
                match board.reply(&b.message_id, text, &key).await {
                    Ok(message) => {
                        notes.push(format!("Replied in the thread (#{}).", message.id));
                        reply_id = Some(message.id);
                    }
                    Err(e) if final_refusal(&e) => notes.push(format!("Reply refused: {e}")),
                    Err(e) => return Err(e),
                }
            }
        }
    }
    automations::settled(&run.run_id, reply_id, (!notes.is_empty()).then(|| notes.join(" ")), held).await
}

/// Gives back the task a stopped run held, so the worker can claim it again. The
/// run keeps its Retry until Board shows that run's hold gone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_retry_task(id: String) -> Result<(), Fail> {
    if engine::index_of(&id).is_some() {
        let engine = &service()?.engine;
        let caller = engine::Caller::new(engine.owner.clone(), None);
        engine.by_owner(&caller, &id, "unblock", &Value::Null).map_err(anyhow::Error::from)?;
        SETTLE.notify_one();
        return Ok(());
    }
    let run_id = id;
    let task = automations::held_task(&run_id).await?;
    let note = lift_hold(board()?.as_ref(), &task, &run_id).await?;
    automations::unheld(&run_id, note).await?;
    SETTLE.notify_one();
    Ok(())
}

/// Readies a trigger's channel before an automation is saved. A new channel is
/// the owner's alone, closed to every grant on its parents. One that turned out
/// shared is still listened to: posting there is decided by [`may_post`].
pub(crate) async fn prepare(trigger: &Trigger) -> Result<()> {
    let trigger = trigger.clone().normalized()?;
    let board = board()?;
    if !board.channel_exists(&trigger.channel).await? {
        if let Err(e) = board.create_private_channel(&trigger.channel).await {
            if backend::reason(&e) != Some("channel_not_private") {
                return Err(e);
            }
        }
    }
    Ok(())
}

/// The address a client on this Mac reaches the board at.
fn local_url(home: &Path) -> Option<String> {
    let port = std::fs::read_to_string(home.join(crate::serve::PORT_FILE)).ok()?;
    Some(format!("http://127.0.0.1:{}{}", port.lines().next()?.trim(), http::MOUNT))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    on: bool,
    url: Option<String>,
    channels: usize,
    following: usize,
    working: usize,
    tokens: Vec<Value>,
}

/// What Settings → Integrations draws.
pub(crate) async fn status() -> Result<Status, Fail> {
    let service = service()?;
    let channels = service.engine.lock().channels.len();
    let tokens = service
        .engine
        .tokens()
        .into_iter()
        .map(|t| json!({ "id": t.id, "name": t.label, "guest": !t.principal.owner, "handle": t.principal.handle, "created": t.created }))
        .collect();
    let rt = runtime();
    let count = |state: &str| rt.live.values().filter(|v| v["state"] == state).count();
    Ok(Status {
        on: true,
        url: local_url(&service.home),
        channels,
        following: count("following"),
        working: count("working") + count("waiting"),
        tokens,
    })
}

/// A token for a client, shown once. The owner's acts as them, for `vb` or the
/// SDK on a machine they use; a guest's reads nothing until a grant names it.
pub(crate) async fn issue_token(name: String, guest: Option<bool>) -> Result<Value, Fail> {
    let service = service()?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(anyhow!("Name the token, in 64 characters or fewer.").into());
    }
    let principal = if guest.unwrap_or(false) { access::Principal::guest(name).map_err(|e| anyhow!(e))? } else { service.engine.owner.clone() };
    let (token, secret) = service.engine.issue(principal, name).map_err(|e| anyhow!(e))?;
    Ok(json!({ "id": token.id, "token": secret, "url": local_url(&service.home) }))
}

pub(crate) async fn revoke_token(id: String) -> Result<(), Fail> {
    let service = service()?;
    service.engine.revoke_token(&id).map_err(|e| anyhow!(e))?;
    Ok(())
}

/// Who reads a channel, and whether Carbon may post there, for the editor's warning.
pub(crate) async fn channel(channel: String) -> Result<Value, Fail> {
    let channel = Trigger { channel, ..Trigger::default() }.normalized()?.channel;
    let board = board()?;
    let exists = board.channel_exists(&channel).await?;
    let others = board.readers(&channel).await?;
    let allowed = service()?.saved.lock().await.allowed.contains(&channel);
    Ok(json!({ "channel": channel, "exists": exists, "private": others.is_empty(), "others": others, "allowed": allowed }))
}

/// The per-channel opt-in to post where others read, or taking it back.
pub(crate) async fn allow(channel: String, allowed: bool) -> Result<(), Fail> {
    let channel = Trigger { channel, ..Trigger::default() }.normalized()?.channel;
    let service = service()?;
    service
        .save(|s| {
            s.allowed.retain(|c| c != &channel);
            if allowed {
                s.allowed.push(channel.clone());
            }
        })
        .await?;
    service.engine.changed([channel]);
    Ok(())
}

/// A board in a temp dir, for tests: its engine, Carbon's backend on it, and the owner writing as themselves.
#[cfg(test)]
pub(crate) mod scratch {
    use super::{access::Principal, backend::Native, engine::{Caller, Engine}};
    use serde_json::{json, Value};
    use std::{path::PathBuf, sync::Arc};

    pub(crate) struct Scratch {
        pub engine: Arc<Engine>,
        pub board: Native,
        pub dir: PathBuf,
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    pub(crate) fn owner() -> Principal {
        Principal { id: "local:user:ada".into(), handle: "ada".into(), name: "Ada".into(), owner: true }
    }

    pub(crate) fn open() -> Scratch {
        let dir = std::env::temp_dir().join(format!("carbon-board-{}", uuid::Uuid::now_v7()));
        let engine = Arc::new(Engine::open(&dir, owner()).unwrap());
        Scratch { board: Native::new(engine.clone()), engine, dir }
    }

    impl Scratch {
        pub fn user(&self) -> Caller {
            Caller::new(owner(), None)
        }

        /// Posts as the owner and answers the message's ID.
        pub fn post(&self, body: Value) -> String {
            self.engine.post(&self.user(), &body).unwrap()["message"]["id"].as_str().unwrap().to_owned()
        }

        pub fn say(&self, channel: &str, text: &str) -> String {
            self.post(json!({ "channel": channel, "text": text }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::backend::{reason, Board, Event, Filters, Follow, Message};
    use super::engine::{BoardError, Caller};
    use super::scratch;
    use super::trigger::{fit, reply_text, Kinds, Trigger, TASK_NOTE_LIMIT};
    use serde_json::json;
    use std::time::Duration;

    async fn next(follow: &mut Follow) -> Event {
        tokio::time::timeout(Duration::from_secs(5), follow.events.recv())
            .await
            .expect("an event in time")
            .expect("the follow still open")
            .expect("an event Carbon reads")
    }

    #[tokio::test]
    async fn an_atom_writes_and_works_tasks_as_its_own_profile() {
        let b = scratch::open();
        let atom = b.board.as_profile("buildie");
        assert_eq!((atom.principal(), atom.handle()), ("local:user:ada".to_owned(), "ada".to_owned()));
        let root = atom.post("atoms/buildie", "Ask @ada/buildie", &Default::default(), "k1").await.unwrap();
        assert_eq!(root.by.profile.as_deref(), Some("buildie"));
        assert_eq!(root.text, "Ask @[local:user:ada+buildie]");
        let reply = b.board.reply(&root.id, "noted", "k2").await.unwrap();
        assert_eq!(reply.by.profile.as_deref(), Some("carbon"));
        assert_eq!(atom.thread(&reply.id).await.unwrap().replies.len(), 1);
        assert_eq!(atom.threads("atoms/buildie", 10).await.unwrap()["threads"].as_array().unwrap().len(), 1);

        let task = atom.create_task("atoms/buildie", "Fix @ada/buildie", &Default::default(), "t1").await.unwrap();
        assert_eq!(task.text, "Fix @[local:user:ada+buildie]");
        assert_eq!(atom.create_task("atoms/buildie", "Fix it", &Default::default(), "t1").await.unwrap().id, task.id);
        let claimed = atom.claim(&task.id).await.unwrap();
        assert_eq!(claimed.lease.actor, "local:user:ada+buildie");
        // Another Atom, or Carbon's own profile, holding this claim's proof still can't write with it.
        let other = b.board.as_profile("triage");
        for refused in [
            other.renew(&task.id, &claimed.lease).await,
            other.complete(&task.id, &claimed.lease, "not mine").await,
            other.release(&task.id, &claimed.lease).await,
            b.board.hold(&task.id, &claimed.lease, "not mine").await,
        ] {
            assert_eq!(reason(&refused.unwrap_err()), Some("claim_not_yours"));
        }
        atom.renew(&task.id, &claimed.lease).await.unwrap();
        atom.complete(&task.id, &claimed.lease, "done").await.unwrap();
        let task = b.board.thread(&task.id).await.unwrap().message;
        assert_eq!(task.task.unwrap()["state"], "completed");
    }

    #[tokio::test]
    async fn a_private_channel_inherits_no_reader_and_adopts_only_what_is_the_owners_alone() {
        let b = scratch::open();
        let grace = super::access::Principal::guest("Grace").unwrap();
        b.engine.issue(grace.clone(), "Grace").unwrap();
        let as_grace = Caller::new(grace.clone(), None);
        let grant = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "atoms/": ["read", "post"] } });
        b.engine.create_grants(&b.user(), &[grant]).unwrap();
        assert_eq!(b.board.readers("atoms/buildie").await.unwrap(), vec!["Grace"]);

        // A grant on the parent opens nothing made private under it, now or after.
        b.board.create_private_channel("atoms/buildie").await.unwrap();
        assert!(b.board.readers("atoms/buildie").await.unwrap().is_empty());
        let root = b.say("atoms/buildie", "only for the owner");
        assert!(b.engine.thread(&as_grace, &root, None, None).is_err());
        assert!(b.engine.post(&as_grace, &json!({ "channel": "atoms/buildie", "text": "let me in" })).is_err());

        // A channel someone else made, or wrote in, is never adopted.
        b.engine.post(&as_grace, &json!({ "channel": "atoms/grace", "text": "mine" })).unwrap();
        let made_by_grace = b.board.create_private_channel("atoms/grace").await.unwrap_err();
        assert_eq!(reason(&made_by_grace), Some("channel_not_private"));
        b.say("atoms/shared", "owner first");
        b.engine.post(&as_grace, &json!({ "channel": "atoms/shared", "text": "me too" })).unwrap();
        let written_in = b.board.create_private_channel("atoms/shared").await.unwrap_err();
        assert_eq!(reason(&written_in), Some("channel_not_private"));
        assert!(b.engine.create_private_channel(&as_grace, "atoms/new").is_err());

        // One the owner made and alone wrote in is adopted, and closed for good.
        b.say("carbon/notes", "owner only");
        b.board.create_private_channel("carbon/notes").await.unwrap();
        let later = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "carbon/": ["read"] } });
        b.engine.create_grants(&b.user(), &[later]).unwrap();
        assert!(b.board.readers("carbon/notes").await.unwrap().is_empty());
        // Read by someone already, it is refused rather than closed under them.
        b.say("atoms/open", "owner only");
        assert_eq!(reason(&b.board.create_private_channel("atoms/open").await.unwrap_err()), Some("channel_not_private"));

        // Not even everyone's grant on `*` opens them, and taking one again changes nothing.
        let everyone = json!({ "principals": [{ "kind": "everyone" }], "can": { "*": ["read"] } });
        b.engine.create_grants(&b.user(), &[everyone]).unwrap();
        assert!(b.board.readers("atoms/buildie").await.unwrap().is_empty());
        assert!(b.board.readers("carbon/notes").await.unwrap().is_empty());
        b.board.create_private_channel("atoms/buildie").await.unwrap();
    }

    #[tokio::test]
    async fn a_channel_is_the_owners_alone_until_a_grant_opens_it() {
        let b = scratch::open();
        assert!(!b.board.channel_exists("carbon/mine").await.unwrap());
        b.board.create_private_channel("carbon/mine").await.unwrap();
        assert!(b.board.channel_exists("carbon/mine").await.unwrap());
        assert!(b.board.readers("carbon/mine").await.unwrap().is_empty());

        let (_, _) = b.engine.issue(super::access::Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let grant = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "carbon/mine": ["read"] } });
        b.engine.create_grants(&b.user(), &[grant]).unwrap();
        assert_eq!(b.board.readers("carbon/mine").await.unwrap(), vec!["Grace"]);
        let everyone = json!({ "principals": [{ "kind": "everyone" }], "can": { "*": ["read"] } });
        b.engine.create_grants(&b.user(), &[everyone]).unwrap();
        assert_eq!(b.board.readers("team").await.unwrap(), vec!["anyone with a Carbon Board token"]);
    }

    #[tokio::test]
    async fn a_mention_of_the_user_matches_their_handle_and_me_before_they_have_posted() {
        use super::engine::Filters as Read;
        let b = scratch::open();
        let atom = Caller::new(scratch::owner(), Some("buildie".into()));
        let posted = b.engine.post(&atom, &json!({ "channel": "t/m", "text": "ready for review @ada" })).unwrap();
        assert!(posted["message"]["text"].as_str().unwrap().contains("@[local:user:ada]"), "{posted}");
        b.engine.post(&atom, &json!({ "channel": "t/m", "text": "nobody in particular" })).unwrap();
        let found = |caller: &Caller, who: &str| {
            let read = Read { channel: Some("t/m".into()), mentions: Some(who.into()), ..Default::default() };
            b.engine.threads(caller, &read, None, None, 50).unwrap()["threads"].as_array().unwrap().len()
        };
        // Atoms subscribe by the user's handle; the user's own tail asks for `me`.
        assert_eq!(found(&atom, "ada"), 1);
        assert_eq!(found(&atom, "@ada"), 1);
        assert_eq!(found(&b.user(), "me"), 1);
        assert_eq!(found(&atom, "bob"), 0);
    }

    #[tokio::test]
    async fn a_follow_filters_labels_by_thread_and_mentions_and_the_trigger_adds_kind_and_schema() {
        let b = scratch::open();
        let me = b.board.principal();
        let head = b.board.head().await.unwrap();
        let bugs = Filters { labels: vec![("kind".into(), "bug".into())], mention: None };
        let mut follow = b.board.follow("t/f", &bugs, &head).await.unwrap();
        let bug = b.post(json!({ "channel": "t/f", "text": "checkout fails", "labels": { "kind": "bug" } }));
        b.post(json!({ "channel": "t/f", "text": "dark mode", "labels": { "kind": "feature" } }));
        let reply = b.post(json!({ "re": bug, "text": "still failing" }));
        let root = next(&mut follow).await.message.unwrap();
        let answer = next(&mut follow).await.message.unwrap();
        assert_eq!((root.id.as_str(), answer.id.as_str()), (bug.as_str(), reply.as_str()));
        assert_eq!(answer.root(), bug);

        let mut trigger = Trigger { channel: "t/f".into(), labels: vec!["kind=bug".into()], ..Trigger::default() };
        assert!(trigger.matches(&root, &me) && trigger.matches(&answer, &me));
        trigger.messages = Kinds::Threads;
        assert!(trigger.matches(&root, &me) && !trigger.matches(&answer, &me));
        trigger.messages = Kinds::Replies;
        assert!(!trigger.matches(&root, &me) && trigger.matches(&answer, &me));
        drop(follow);

        let head = b.board.head().await.unwrap();
        let mine = Filters { labels: vec![], mention: Some("me".into()) };
        let mut follow = b.board.follow("t/f", &mine, &head).await.unwrap();
        b.say("t/f", "nobody in particular");
        let mentioned = b.say("t/f", "look at this @ada");
        assert_eq!(next(&mut follow).await.message.unwrap().id, mentioned);

        let text = "shipped\n```json#git-commit@1\n{\"sha\":\"0123456789abcdef0123456789abcdef01234567\",\"title\":\"fix\"}\n```";
        let posted = b.engine.post(&b.user(), &json!({ "channel": "t/f", "text": text })).unwrap();
        let data: Message = serde_json::from_value(posted["message"].clone()).unwrap();
        let commits = |schema: &str| Trigger { channel: "t/f".into(), schema: Some(schema.into()), ..Trigger::default() };
        assert!(commits("git-commit").matches(&data, &me));
        assert!(commits("git-commit@1").matches(&data, &me));
        assert!(!commits("git-commit@2").matches(&data, &me));
        assert!(!commits("git-commit").matches(&root, &me));
        let bad = b.engine.post(&b.user(), &json!({ "channel": "t/f", "text": "```json#git-commit@1\n{\"sha\":\"nope\"}\n```" })).unwrap_err();
        assert_eq!(bad.code, "invalid_block");
    }

    async fn task(b: &scratch::Scratch, text: &str, label: &str) -> String {
        let (k, v) = label.split_once('=').unwrap();
        b.engine.create_task(&b.user(), &json!({ "channel": "t/w", "text": text, "labels": { k: v } })).unwrap()["task"]["id"].as_str().unwrap().to_owned()
    }

    fn state(b: &scratch::Scratch, id: &str) -> String {
        b.engine.thread(&b.user(), id, None, None).unwrap()["message"]["labels"]["board.task"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn a_run_that_lost_its_claim_cannot_touch_the_claim_that_replaced_it() {
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let id = task(&b, "fix the login loop", "step=fix").await;
        let stale = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        // The first run's claim ends, as an expired lease or a release does, and a second run takes the task.
        b.board.release(&id, &stale).await.unwrap();
        let fresh = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        assert_ne!(stale, fresh);

        for refused in [
            b.board.renew(&id, &stale).await,
            b.board.complete(&id, &stale, "finished by the old run").await,
            b.board.release(&id, &stale).await,
            b.board.hold(&id, &stale, "stopped by the old run").await,
        ] {
            assert_eq!(reason(&refused.unwrap_err()), Some("claim_lost"));
        }
        assert_eq!(state(&b, &id), "claimed", "the second run still holds it");
        b.board.renew(&id, &fresh).await.unwrap();
        b.board.complete(&id, &fresh, "done").await.unwrap();
        assert_eq!(state(&b, &id), "completed");
    }

    #[tokio::test]
    async fn a_stopped_task_is_held_through_a_restart_until_retried_and_a_failure_is_not() {
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let stopped = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        b.board.hold(&stopped, &lease, "Stopped in Carbon.").await.unwrap();
        assert_eq!(state(&b, &stopped), "blocked");
        assert!(b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().is_none(), "a held task is not claimed again");

        // The hold is in the log, so a reopened board keeps it. Only the reopened one is used after.
        let engine = std::sync::Arc::new(super::engine::Engine::open(&b.dir, scratch::owner()).unwrap());
        let reopened = super::backend::Native::new(engine.clone());
        assert!(reopened.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().is_none());

        assert!(reopened.lift_hold(&stopped, "Stopped in Carbon.").await.unwrap());
        let again = reopened.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap();
        assert_eq!(again.task.id, stopped);
        reopened.complete(&stopped, &again.lease, "done").await.unwrap();
        assert!(!reopened.lift_hold(&stopped, "Stopped in Carbon.").await.unwrap());
        assert_eq!(reopened.thread(&stopped).await.unwrap().message.task.unwrap()["state"], "completed", "a retry moves nothing but a held task");

        // A failure gives the task back, and the next claim takes it on its own.
        let failed = engine.create_task(&b.user(), &json!({ "channel": "t/w", "text": "fix the flaky test", "labels": { "step": "fix" } })).unwrap()["task"]["id"].as_str().unwrap().to_owned();
        let lease = reopened.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        reopened.release(&failed, &lease).await.unwrap();
        assert_eq!(reopened.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().task.id, failed);
    }

    /// Settles a stopped run's task as `run`, with a reply, the way settlement does.
    async fn hold_as(board: &dyn Board, id: &str, lease: &super::backend::Lease, run: &str) -> anyhow::Result<bool> {
        let reason = super::hold_reason(run);
        Ok(super::publish(board, id, lease, run, Some("Stopped."), super::Outcome::Hold(&reason)).await?.held)
    }

    /// The replies in `id`'s thread.
    async fn replies(board: &dyn Board, id: &str) -> usize {
        board.thread(id).await.unwrap().replies.len()
    }

    #[tokio::test]
    async fn a_hold_survives_a_failed_write_and_a_restart_between_writes_and_keeps_retry_until_lifted() {
        use super::{held_by, lift_hold};
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;

        // Board cannot write: settlement fails, to be tried again, and the claim stands.
        b.engine.fail_writes(true);
        let failed = hold_as(&b.board, &id, &lease, "run-1").await.unwrap_err();
        assert_eq!(reason(&failed), Some("unavailable"));
        assert_eq!(state(&b, &id), "claimed");
        assert_eq!(replies(&b.board, &id).await, 0);
        b.engine.fail_writes(false);
        assert!(hold_as(&b.board, &id, &lease, "run-1").await.unwrap());
        assert_eq!(replies(&b.board, &id).await, 1);

        // The hold landed but the run never recorded it. The next pass writes with a spent
        // claim and the same reply key: it answers what landed, after a reopen too, and posts
        // nothing more.
        let engine = std::sync::Arc::new(super::engine::Engine::open(&b.dir, scratch::owner()).unwrap());
        let reopened = super::backend::Native::new(engine.clone());
        assert!(hold_as(&reopened, &id, &lease, "run-1").await.unwrap(), "the restarted run still holds it");
        assert_eq!(replies(&reopened, &id).await, 1);
        assert!(!held_by(&reopened, &id, "run-2").await.unwrap(), "another run's settlement does not");

        // Retry while Board cannot write keeps the hold, so the run keeps its Retry.
        engine.fail_writes(true);
        assert_eq!(reason(&lift_hold(&reopened, &id, "run-1").await.unwrap_err()), Some("unavailable"));
        assert!(held_by(&reopened, &id, "run-1").await.unwrap());
        engine.fail_writes(false);
        assert_eq!(lift_hold(&reopened, &id, "run-1").await.unwrap(), "Retried.");
        assert_eq!(reopened.thread(&id).await.unwrap().message.task.unwrap()["state"], "ready");
        // The Retry's own record failed to save: a second one finds the hold gone and says so.
        assert_eq!(lift_hold(&reopened, &id, "run-1").await.unwrap(), "The hold was already lifted on Board.");

        // A task that moved on before the stopped run could hold it is left as it is.
        let fresh = reopened.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        reopened.complete(&id, &fresh, "done").await.unwrap();
        assert!(!hold_as(&reopened, &id, &lease, "run-3").await.unwrap());
        assert_eq!(reopened.thread(&id).await.unwrap().message.task.unwrap()["state"], "completed");
        assert_eq!(replies(&reopened, &id).await, 1, "a run with no claim posts nothing");
    }

    #[tokio::test]
    async fn a_finished_run_whose_claim_ended_before_the_next_renewal_publishes_nothing() {
        use super::{publish, Outcome};
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        // The owner cancels it, and the agent's turn ends before any heartbeat sees that.
        b.engine.by_owner(&b.user(), &id, "cancel", &json!({ "reason": "fixed upstream" })).unwrap();
        let done = publish(&b.board, &id, &lease, "run-1", Some("All fixed."), Outcome::Complete("All fixed.")).await.unwrap();
        assert_eq!((done.reply_id, done.held), (None, false));
        assert!(done.notes[0].contains("posted nothing"), "{:?}", done.notes);
        assert_eq!(replies(&b.board, &id).await, 0);
        assert_eq!(state(&b, &id), "canceled");

        // The same when the claim lapsed and someone else claimed the task since.
        let id = task(&b, "fix the flaky test", "step=fix").await;
        let stale = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        b.board.release(&id, &stale).await.unwrap();
        let fresh = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        publish(&b.board, &id, &stale, "run-2", Some("All fixed."), Outcome::Complete("All fixed.")).await.unwrap();
        assert_eq!(replies(&b.board, &id).await, 0);
        assert_eq!(state(&b, &id), "claimed", "the new claim is untouched");

        // The live claim publishes once, however often settlement is retried.
        let done = publish(&b.board, &id, &fresh, "run-3", Some("All fixed."), Outcome::Complete("All fixed.")).await.unwrap();
        let again = publish(&b.board, &id, &fresh, "run-3", Some("All fixed."), Outcome::Complete("All fixed.")).await.unwrap();
        assert!(done.reply_id.is_some() && done.reply_id == again.reply_id);
        assert_eq!(replies(&b.board, &id).await, 1);
        assert_eq!(state(&b, &id), "completed");

        // A reply on an ordinary message, with no claim behind it, still posts.
        let note = b.say("t/w", "what broke the build?");
        b.board.reply(&note, "The lockfile.", "carbon-run-run-4").await.unwrap();
        assert_eq!(replies(&b.board, &note).await, 1);
    }

    /// Rewrites the log as a crash would leave it: everything before the record of type
    /// `kind`, and `keep` bytes of that one. `old` also strips what later logs added.
    fn crash_log(b: &scratch::Scratch, kind: &str, keep: usize, old: bool) {
        let path = b.dir.join("log.jsonl");
        let text = std::fs::read_to_string(&path).unwrap();
        let mut out = String::new();
        for line in text.lines() {
            let mut record: serde_json::Value = serde_json::from_str(line).unwrap();
            if old {
                record.as_object_mut().unwrap().remove("last");
            }
            let line = record.to_string();
            if record["type"] == kind {
                out.push_str(&line[..keep]);
                break;
            }
            out.push_str(&line);
            out.push('\n');
        }
        std::fs::write(&path, out).unwrap();
    }

    #[tokio::test]
    async fn a_settlement_torn_between_its_reply_and_its_outcome_lands_whole_on_retry() {
        for (kind, outcome, end) in [
            ("task.completed", super::Outcome::Complete("All fixed."), "completed"),
            ("task.blocked", super::Outcome::Hold("Stopped in Carbon (run run-1)."), "blocked"),
        ] {
            let b = scratch::open();
            let id = task(&b, "fix the login loop", "step=fix").await;
            let lease = b.board.claim(&id).await.unwrap().lease;
            let (key, reply) = ("carbon-run-run-1", Some("All fixed."));
            b.board.settle(&id, &lease, key, reply, outcome).await.unwrap();
            crash_log(&b, kind, 10, false);

            // The reopened board drops the whole write, so the claim still stands.
            let engine = std::sync::Arc::new(super::engine::Engine::open(&b.dir, scratch::owner()).unwrap());
            let reopened = super::backend::Native::new(engine);
            assert_eq!(replies(&reopened, &id).await, 0, "{kind}: the reply went with its outcome");
            assert_eq!(reopened.thread(&id).await.unwrap().message.task.unwrap()["state"], "claimed");
            reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
            reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
            let thread = reopened.thread(&id).await.unwrap();
            assert_eq!(thread.replies.len(), 1, "{kind}");
            assert_eq!(thread.message.task.unwrap()["state"], end);
        }
    }

    #[tokio::test]
    async fn an_old_log_loads_and_a_reply_it_kept_without_its_outcome_gets_the_outcome() {
        let b = scratch::open();
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim(&id).await.unwrap().lease;
        let (key, reply) = ("carbon-run-run-1", Some("Stopped."));
        let outcome = super::Outcome::Hold("Stopped in Carbon (run run-1).");
        b.board.settle(&id, &lease, key, reply, outcome).await.unwrap();
        // Written before writes carried their last index, then cut after the reply.
        crash_log(&b, "task.blocked", 0, true);
        assert!(!std::fs::read_to_string(b.dir.join("log.jsonl")).unwrap().contains("\"last\""));

        let engine = std::sync::Arc::new(super::engine::Engine::open(&b.dir, scratch::owner()).unwrap());
        let reopened = super::backend::Native::new(engine);
        assert_eq!(replies(&reopened, &id).await, 1, "an old log keeps every whole record");
        assert_eq!(reopened.thread(&id).await.unwrap().message.task.unwrap()["state"], "claimed");
        reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
        let thread = reopened.thread(&id).await.unwrap();
        assert_eq!(thread.replies.len(), 1, "the reply is not posted twice");
        assert_eq!(thread.message.task.unwrap()["state"], "blocked", "the owed outcome lands");
    }

    #[tokio::test]
    async fn a_renewal_after_a_lone_reply_is_not_taken_for_its_settlement() {
        let b = scratch::open();
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim(&id).await.unwrap().lease;
        let (key, reply) = ("carbon-run-run-1", Some("All fixed."));
        // An older settlement posted the reply on its own, then the claim renewed.
        b.board.reply(&id, reply.unwrap(), key).await.unwrap();
        b.board.renew(&id, &lease).await.unwrap();

        let engine = std::sync::Arc::new(super::engine::Engine::open(&b.dir, scratch::owner()).unwrap());
        let reopened = super::backend::Native::new(engine);
        let outcome = super::Outcome::Complete("All fixed.");
        reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
        reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
        let thread = reopened.thread(&id).await.unwrap();
        assert_eq!(thread.replies.len(), 1);
        assert_eq!(thread.message.task.unwrap()["state"], "completed");
    }

    #[tokio::test]
    async fn a_settlement_cut_at_any_byte_reopens_without_it_and_lands_whole_on_retry() {
        let b = scratch::open();
        let id = task(&b, "fix the résumé page", "step=fix").await;
        let lease = b.board.claim(&id).await.unwrap().lease;
        let log = b.dir.join("log.jsonl");
        let before = std::fs::read(&log).unwrap();
        let (key, reply) = ("carbon-run-run-1", Some("Résumé fixé ✓"));
        let outcome = super::Outcome::Complete("Résumé fixé ✓");
        b.board.settle(&id, &lease, key, reply, outcome).await.unwrap();
        let after = std::fs::read(&log).unwrap();
        assert!(String::from_utf8_lossy(&after[before.len()..]).contains("Résumé"));

        for cut in before.len()..after.len() {
            let dir = std::env::temp_dir().join(format!("carbon-board-cut-{}", uuid::Uuid::now_v7()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("log.jsonl"), &after[..cut]).unwrap();
            let engine = std::sync::Arc::new(super::engine::Engine::open(&dir, scratch::owner()).unwrap_or_else(|e| panic!("cut at {cut}: {e}")));
            assert_eq!(std::fs::read(dir.join("log.jsonl")).unwrap(), before, "cut at {cut}: the whole write is rolled back");
            let reopened = super::backend::Native::new(engine);
            assert_eq!(replies(&reopened, &id).await, 0, "cut at {cut}");
            reopened.settle(&id, &lease, key, reply, outcome).await.unwrap();
            let thread = reopened.thread(&id).await.unwrap();
            assert_eq!((thread.replies.len(), thread.message.task.unwrap()["state"].as_str().unwrap().to_owned()), (1, "completed".into()), "cut at {cut}");
            drop(reopened);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[tokio::test]
    async fn a_stale_retry_leaves_a_newer_hold_in_place() {
        use super::lift_hold;
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        assert!(hold_as(&b.board, &id, &lease, "run-1").await.unwrap());
        // The hold is lifted on Board, the task claimed and stopped again by a second run.
        b.engine.by_owner(&b.user(), &id, "unblock", &json!({})).unwrap();
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;
        assert!(hold_as(&b.board, &id, &lease, "run-2").await.unwrap());

        // The first run's Retry, pressed late, lifts nothing.
        assert_eq!(lift_hold(&b.board, &id, "run-1").await.unwrap(), "The hold was already lifted on Board.");
        assert!(super::held_by(&b.board, &id, "run-2").await.unwrap(), "the newer hold stands");
        // An owner's own unblock still lifts whatever hold is there.
        b.engine.by_owner(&b.user(), &id, "unblock", &json!({})).unwrap();
        assert_eq!(state(&b, &id), "ready");
    }

    #[tokio::test]
    async fn the_heartbeat_ends_a_run_whose_claim_was_canceled_and_rides_out_a_failed_write() {
        use super::heartbeat;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let beat = Duration::from_millis(20);
        let id = task(&b, "fix the login loop", "step=fix").await;
        let lease = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap().lease;

        // A write Board could not make is no loss: the run goes on until it ends by itself.
        b.engine.fail_writes(true);
        let beats = AtomicUsize::new(0);
        let lost = heartbeat(&b.board, &id, &lease, beat, || async { beats.fetch_add(1, Ordering::SeqCst) < 3 }).await;
        assert!(!lost);
        b.engine.fail_writes(false);
        assert_eq!(state(&b, &id), "claimed");

        // The owner cancels the task mid-run: the next beat finds the claim over.
        let running = tokio::spawn({
            let engine = b.engine.clone();
            let (id, lease) = (id.clone(), lease.clone());
            async move {
                let board = super::backend::Native::new(engine);
                heartbeat(&board, &id, &lease, beat, || async { true }).await
            }
        });
        tokio::time::sleep(beat * 3).await;
        assert!(!running.is_finished(), "a live claim keeps beating");
        b.engine.by_owner(&b.user(), &id, "cancel", &json!({ "reason": "no longer needed" })).unwrap();
        let lost = tokio::time::timeout(Duration::from_secs(5), running).await.expect("the heartbeat noticed").unwrap();
        assert!(lost);
    }

    #[tokio::test]
    async fn a_worker_claims_renews_completes_releases_and_loses_an_expired_lease() {
        let b = scratch::open();
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let first = task(&b, "fix the login loop", "step=fix").await;
        task(&b, "write the docs", "step=docs").await;

        let claimed = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().expect("a ready task");
        assert_eq!(claimed.task.id, first);
        assert!(b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().is_none(), "only one carries the label");
        b.board.renew(&first, &claimed.lease).await.unwrap();
        let long = "The fix moves the redirect check before the session read. ".repeat(60);
        assert!(b.board.complete(&first, &claimed.lease, &long).await.is_err(), "the board refuses a result past its limit");
        b.board.complete(&first, &claimed.lease, &fit(&long, TASK_NOTE_LIMIT, "Carbon")).await.unwrap();
        assert_eq!(state(&b, &first), "completed");

        let second = task(&b, "fix the flaky test", "step=fix").await;
        let claimed = b.board.claim_ready("t/w", &fixes, Duration::ZERO).await.unwrap().unwrap();
        assert_eq!(claimed.task.id, second);
        b.board.release(&second, &claimed.lease).await.unwrap();
        assert_eq!(state(&b, &second), "ready");

        // A claim waiting for a task gets the one posted while it waits.
        let waiting = tokio::spawn({
            let engine = b.engine.clone();
            async move {
                let caller = Caller::new(scratch::owner(), Some("carbon".into()));
                engine.claim_ready(&caller, &json!({ "channel": "t/w", "label": { "step": "late" }, "wait": 5 })).await.unwrap()
            }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let late = task(&b, "fix the typo", "step=late").await;
        let answer = waiting.await.unwrap();
        assert_eq!(answer["task"]["id"], late.as_str());
        let proof = json!({ "epoch": answer["claim"]["epoch"], "token": answer["claim"]["token"] });
        let carbon = Caller::new(scratch::owner(), Some("carbon".into()));
        b.engine.by_claim(&carbon, &late, "renew", &json!({ "epoch": proof["epoch"], "token": proof["token"], "lease": 30 })).unwrap();
        let wrong = b.engine.by_claim(&carbon, &late, "complete", &json!({ "epoch": proof["epoch"], "token": "x".repeat(43) })).unwrap_err();
        assert_eq!(wrong.code, "claim_lost", "a claim proves itself with its token");

        // A lease that ran out: the sweeper expires it and the claim is lost.
        b.engine.lock().messages.get_mut(&late.parse().unwrap()).unwrap().task.as_mut().unwrap().claim.as_mut().unwrap().until = "2000-01-01T00:00:00.000Z".into();
        b.engine.sweep();
        assert_eq!(state(&b, &late), "ready");
        let lost: BoardError = b.engine.by_claim(&carbon, &late, "complete", &proof).unwrap_err();
        assert_eq!(lost.code, "claim_lost");
    }

    #[tokio::test]
    async fn a_reply_past_the_limit_is_cut_to_fit_and_posts_once() {
        let b = scratch::open();
        let root = b.say("t/r", "summarise the incident");
        let long = "The incident began when the cache filled. ".repeat(500);
        let raw = b.board.reply(&root, &long, "carbon-run-raw").await.unwrap_err();
        assert_eq!(reason(&raw), Some("text_too_long"));

        let text = reply_text(&long, "Carbon session “Triage”");
        let posted = b.board.reply(&root, &text, "carbon-run-1").await.unwrap();
        assert!(posted.text.encode_utf16().count() <= 10_000);
        assert!(posted.text.contains("Cut to fit Board's 10,000-character limit"), "{}", &posted.text[posted.text.len() - 200..]);
        assert_eq!(posted.root(), root);
        assert_eq!(posted.by.profile.as_deref(), Some("carbon"));
        let again = b.board.reply(&root, &text, "carbon-run-1").await.unwrap();
        assert_eq!(again.id, posted.id, "a retried reply posts once");

        let labels = [("atom".to_owned(), "triage".to_owned())].into();
        let note = b.board.post("t/r", "a new thread from Carbon", &labels, "carbon-post-1").await.unwrap();
        assert_eq!(b.board.post("t/r", "a new thread from Carbon", &labels, "carbon-post-1").await.unwrap().id, note.id);
        let thread = b.board.thread(&posted.id).await.unwrap();
        assert_eq!((thread.message.id.as_str(), thread.replies.len()), (root.as_str(), 1));
    }

    #[tokio::test]
    async fn the_log_survives_a_restart_and_a_torn_last_line() {
        let b = scratch::open();
        let root = b.say("t/l", "before the restart");
        let reply = b.post(json!({ "re": root, "text": "a reply", "labels": { "kind": "note" } }));
        let head = b.engine.head();
        let log = b.dir.join("log.jsonl");
        use std::io::Write;
        std::fs::OpenOptions::new().append(true).open(&log).unwrap().write_all(b"{\"index\":99,\"type\":\"message.pos").unwrap();
        let reopened = super::engine::Engine::open(&b.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.head(), head);
        let thread = reopened.thread(&b.user(), &root, None, None).unwrap();
        assert_eq!(thread["replies"][0]["id"], reply.as_str());
        assert_eq!(thread["replies"][0]["labels"]["kind"], "note");
        reopened.post(&b.user(), &json!({ "channel": "t/l", "text": "after" })).unwrap();
        let lines = std::fs::read_to_string(&log).unwrap();
        assert!(lines.lines().all(|l| serde_json::from_str::<serde_json::Value>(l).is_ok()), "the torn line is gone");
    }

    #[test]
    fn attachments_keep_boards_limits_and_never_leave_a_private_channel() {
        use super::access::Principal;
        let b = scratch::open();
        let owner = b.user();
        let files = b.dir.join("files");
        std::fs::create_dir_all(&files).unwrap();
        let small = files.join("shot.png");
        std::fs::write(&small, b"png").unwrap();
        // Sparse, so the test writes nothing: the size alone is refused, before any copy.
        let huge = files.join("huge.mov");
        std::fs::File::create(&huge).unwrap().set_len(super::engine::ATTACHMENT_MAX + 1).unwrap();
        let exact = files.join("exact.mov");
        std::fs::File::create(&exact).unwrap().set_len(super::engine::ATTACHMENT_MAX).unwrap();

        let refused = b.engine.upload_file(&owner, &huge, Some("huge.mov"), Some("video/quicktime")).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (413, "too_large"));
        assert!(std::fs::read_dir(b.dir.join("attachments")).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".partial")));
        let at_limit = b.engine.upload_file(&owner, &exact, Some("exact.mov"), Some("video/quicktime")).unwrap();
        assert_eq!(at_limit["attachment"]["size"], super::engine::ATTACHMENT_MAX);

        let ids: Vec<String> = (0..11)
            .map(|_| b.engine.upload_file(&owner, &small, Some("shot.png"), Some("image/png")).unwrap()["attachment"]["id"].as_str().unwrap().to_owned())
            .collect();
        let eleven = b.engine.post(&owner, &json!({ "channel": "atoms/ada", "text": "", "attachments": ids })).unwrap_err();
        assert_eq!(eleven.code, "invalid_request", "{eleven:?}");
        let posted = b.engine.post(&owner, &json!({ "channel": "atoms/ada", "text": "", "attachments": ids[..10] })).unwrap();
        let carried = posted["message"]["attachments"].as_array().unwrap();
        assert_eq!(carried.len(), 10);
        assert_eq!(carried[0]["name"], "shot.png");
        assert!(carried[0].get("by").is_none(), "who uploaded it stays the board's");
        assert_eq!(std::fs::read(b.engine.attachment_path(ids[0].as_str()).unwrap()).unwrap(), b"png");

        // Grace posts in `open`, but never reads `atoms/ada`: she cannot read the file there,
        // nor carry its id into a channel she reads.
        let grace = super::engine::Caller::new(Principal::guest("Grace").unwrap(), None);
        b.engine.issue(grace.principal.clone(), "Grace").unwrap();
        let spec = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "open": ["read", "post"] } });
        b.engine.create_grants(&owner, &[spec]).unwrap();
        assert_eq!(b.engine.attachment(&grace, &ids[0]).unwrap_err().code, "attachment_not_found");
        let leaked = b.engine.post(&grace, &json!({ "channel": "open", "text": "mine now", "attachments": [ids[0]] })).unwrap_err();
        assert_eq!(leaked.code, "attachment_not_found");
        // An unposted upload is the owner's alone too.
        assert_eq!(b.engine.attachment(&grace, &ids[10]).unwrap_err().code, "attachment_not_found");
        // Her own upload she can post.
        let hers = b.engine.upload(&grace, b"hi", Some("note.txt"), Some("text/plain")).unwrap();
        b.engine.post(&grace, &json!({ "channel": "open", "text": "", "attachments": [hers["attachment"]["id"]] })).unwrap();
    }
}
