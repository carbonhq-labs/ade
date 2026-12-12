//! Pulling task completions from machines that cannot reach this server.
//!
//! A task on another machine pushes its result back through that machine's
//! own links. A sandbox reached over a tunnel often has none to here, so this
//! server, which can reach it, asks for what it owes instead. The machine
//! hands over the exact forward its push would send, and it is answered here
//! as a push would be: one receipt for `task-result-<id>` takes whichever of
//! the two lands first and replays it to the other, so a result enters the
//! parent's inbox once. The machine marks it delivered only after this server
//! says it was accepted.
//!
//! A machine reached this way holds no token for this server, so a pull must
//! not hand it more than a push would need one for. Only a result for a
//! delegation this server sent that machine is taken, into the session that
//! sent it: each is bound here before the request leaves, so a reply lost on
//! the way back still leaves the binding to collect by.

use super::{answer_forward, inbox, Forward};
use crate::{machines, sink::Sink, store};
use anyhow::{Context, Result};
use carbon_proto::{DeliverySummary, Envelope, Request, Response, TaskSummary};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, LazyLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// How often a machine holding one of this server's delegations is asked.
const POLL: Duration = Duration::from_secs(10);

/// One machine's pull, so a hung one cannot hold the others' next round.
const PULL_LIMIT: Duration = Duration::from_secs(60);

/// How long a delegation whose task id never came back is kept. Its task may
/// still be running, so this is long; past it the delegation is taken as
/// never having started there.
const UNANSWERED_FOR: Duration = Duration::from_secs(7 * 24 * 3600);

/// Delegations this server's sessions sent other machines and has not
/// collected a result for. Durable, so a restart still asks.
#[derive(Default, Serialize, Deserialize)]
struct Watch {
    version: u32,
    // A version 1 file's `tasks` named no delegation, so it is dropped unread.
    #[serde(default)]
    bindings: Vec<Binding>,
}

/// One delegation: the request that started it, which machine it went to and
/// which session here it reports to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    machine: String,
    parent: String,
    /// Absent only for a task adopted from a machine whose record keeps none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
    /// Filled in once the machine answers, or a pull first claims it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    task_id: Option<String>,
    /// Unix seconds.
    bound_at: u64,
}

/// What [`bind`] recorded, for [`note`] to match the machine's answer to.
pub(super) struct Bound {
    machine: String,
    request_id: String,
}

/// One writer per home, so a process lock is enough.
static WATCH: LazyLock<Arc<tokio::sync::Mutex<()>>> = LazyLock::new(Default::default);

async fn watch_path() -> Result<std::path::PathBuf> {
    let dir = store::get_home_app_dir().await?.join("delegated-tasks");
    tokio::fs::create_dir_all(&dir).await?;
    Ok(dir.join("remote.json"))
}

async fn read_watch() -> Result<Watch> {
    let watch: Watch = store::read_json(&watch_path().await?).await?;
    Ok(watch)
}

async fn edit_watch<T>(change: impl FnOnce(&mut Watch) -> (bool, T)) -> Result<T> {
    edit_at(watch_path().await?, change, || {}).await
}

/// One read-change-write of the watch at `path`, `before_write` running just
/// ahead of the write so a test can hold it there.
async fn edit_at<T>(
    path: std::path::PathBuf,
    change: impl FnOnce(&mut Watch) -> (bool, T),
    before_write: impl FnOnce() + Send + 'static,
) -> Result<T> {
    // Owned and moved into the write: a caller dropped mid-write, as a pull
    // timing out is, must not free the lock before its rename lands, or the
    // next writer's newer file is replaced by this older one.
    let guard = WATCH.clone().lock_owned().await;
    let mut watch: Watch = store::read_json(&path).await?;
    let (changed, answer) = change(&mut watch);
    if changed {
        watch.version = 2;
        let bytes = serde_json::to_vec(&watch)?;
        tokio::task::spawn_blocking(move || {
            let _guard = guard;
            before_write();
            store::write_private_atomic(&path, &bytes)
        })
        .await??;
    }
    Ok(answer)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Records a task delegation to `machine` before it is sent, when the session
/// it reports to is here. Fails rather than sending one it could not record,
/// since its result could then never be pulled.
pub(super) async fn bind(machine: &str, request: &Request) -> Result<Option<Bound>> {
    let (parent, request_id) = match request {
        Request::CreateSession(create) if create.task.is_some() => {
            (create.parent_session_id.as_deref(), create.request_id.as_deref())
        }
        Request::SendMessage(send) if send.task.is_some() => {
            (send.from_session_id.as_deref(), send.request_id.as_deref())
        }
        _ => return Ok(None),
    };
    let (Some(parent), Some(request_id)) = (parent, request_id) else {
        return Ok(None);
    };
    if store::get_session_index_item(parent).await?.is_none() {
        return Ok(None);
    }
    let saved = machines::on(machine).await.map_err(anyhow::Error::msg)?;
    let binding = Binding {
        machine: saved.id.clone(),
        parent: parent.to_owned(),
        request_id: Some(request_id.to_owned()),
        task_id: None,
        bound_at: now(),
    };
    edit_watch(|watch| {
        let known = watch.bindings.iter().any(|b| {
            b.machine == binding.machine && b.request_id == binding.request_id && b.parent == binding.parent
        });
        if !known {
            watch.bindings.push(binding);
        }
        (!known, ())
    })
    .await
    .context("could not record the delegation, so it was not sent")?;
    Ok(Some(Bound { machine: saved.id, request_id: request_id.to_owned() }))
}

/// Reads a machine's answer about a task: the task id joins the delegation
/// that started it, and a delivered task's delegation is done.
pub(super) async fn note(machine: &str, bound: Option<&Bound>, response: &Response) {
    let (response, recorded) = match response {
        Response::Recorded { response, .. } => (response.as_ref(), true),
        other => (other, false),
    };
    let result = match (response, bound) {
        (Response::Task { task }, _) => match machines::on(machine).await {
            Ok(saved) => edit_watch(|watch| (learn(watch, &saved.id, bound, task), ())).await,
            Err(_) => Ok(()),
        },
        // A recorded refusal replays forever, so nothing was started there.
        (Response::Error { .. }, Some(bound)) if recorded => edit_watch(|watch| {
            let before = watch.bindings.len();
            watch.bindings.retain(|b| {
                !(b.machine == bound.machine
                    && b.request_id.as_deref() == Some(bound.request_id.as_str())
                    && b.task_id.is_none())
            });
            (watch.bindings.len() != before, ())
        })
        .await,
        _ => Ok(()),
    };
    if let Err(error) = result {
        eprintln!("[task pull watch err] {error:#}");
    }
}

/// Fills in the task id on the delegation it answers, and drops the
/// delegation once its result was delivered.
fn learn(watch: &mut Watch, machine: &str, bound: Option<&Bound>, task: &TaskSummary) -> bool {
    let id = &task.task_id;
    let mut changed = false;
    for binding in watch.bindings.iter_mut().filter(|b| b.machine == machine && b.parent == task.parent_session_id) {
        let named = bound.is_some_and(|bound| binding.request_id.as_deref() == Some(bound.request_id.as_str()));
        if binding.task_id.is_none() && named {
            binding.task_id = Some(id.clone());
            changed = true;
        }
    }
    if task.completion_delivery.is_some() {
        let before = watch.bindings.len();
        watch.bindings.retain(|b| !(b.machine == machine && b.task_id.as_ref() == Some(id)));
        changed |= watch.bindings.len() != before;
    }
    changed
}

/// The `task adopt` request: binds a task `machine` runs to `session` here,
/// for a delegation sent before this server bound them itself. Nothing on
/// this side recorded it, so the machine's own record is checked instead: it
/// must name `session` as the parent, and the request that started it where
/// it keeps one. A session can therefore adopt only a task delegated from it,
/// and only from inside it: the kernel must show the caller running under that
/// session's agent, whatever `CARBON_SESSION_ID` it claims.
pub(super) async fn adopt(task_id: &str, machine: &str, claimed: &str, request_id: Option<&str>) -> Result<Response> {
    let Some(session) = crate::peer::verified_session(Some(claimed)).await else {
        anyhow::bail!(
            "this caller is not verified as session {claimed}: run `carbon task adopt` from inside the session that delegated the task"
        );
    };
    let session = session.as_str();
    if store::get_session_index_item(session).await?.is_none() {
        anyhow::bail!("no session {session} on this machine: run `carbon task adopt` from the session that delegated the task");
    }
    let saved = machines::on(machine).await.map_err(anyhow::Error::msg)?;
    let status = Request::Task(carbon_proto::TaskRequest::Status { task_id: task_id.to_owned() });
    let task = match Box::pin(super::on_machine(&saved.id, status, None)).await? {
        Response::Task { task } => task,
        Response::Error { message } => anyhow::bail!("{}: {message}", saved.name),
        _ => anyhow::bail!("{} did not answer with the task", saved.name),
    };
    adoptable(&task, task_id, session, request_id).map_err(|why| anyhow::anyhow!("{} refused the adoption: {why}", saved.name))?;
    if task.completion_delivery.is_some() {
        // Already delivered: nothing is left to collect.
        return Ok(Response::Task { task });
    }
    let binding = Binding {
        machine: saved.id.clone(),
        parent: session.to_owned(),
        request_id: task.request_id.clone(),
        task_id: Some(task_id.to_owned()),
        bound_at: now(),
    };
    edit_watch(|watch| {
        let known = watch.bindings.iter().any(|b| b.machine == binding.machine && b.task_id == binding.task_id);
        if !known {
            watch.bindings.push(binding);
        }
        (!known, ())
    })
    .await?;
    Ok(Response::Task { task })
}

/// Whether the machine's record of `task` lets `session` adopt it.
fn adoptable(task: &TaskSummary, task_id: &str, session: &str, request_id: Option<&str>) -> Result<(), String> {
    if task.task_id != task_id {
        return Err(format!("it answered for task {}", task.task_id));
    }
    if task.parent_session_id != session {
        return Err(format!("task {task_id} reports to another session; only the session that delegated it can adopt it"));
    }
    match (task.request_id.as_deref(), request_id) {
        (Some(kept), Some(given)) if kept == given => Ok(()),
        (Some(_), Some(_)) => Err(format!("task {task_id} was started by another request")),
        (Some(_), None) => Err(format!(
            "it keeps the request that started task {task_id}: pass that id as --request-id (the CLI printed it as `Request <id>: …` when the task was delegated)"
        )),
        (None, Some(_)) => Err(format!("it keeps no request id for task {task_id} to check against; adopt it without --request-id")),
        (None, None) => Ok(()),
    }
}

/// Runs for the life of the server, asking every machine that holds one of
/// this server's delegations each [`POLL`]. A machine down now is simply
/// asked again next round, and one still answering the last round is
/// skipped, so a slow machine never holds back the others' next round.
pub(super) fn start(app: Sink) {
    let poll = std::env::var("CARBON_TASK_PULL_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
        .map(Duration::from_millis)
        .unwrap_or(POLL);
    tokio::spawn(async move {
        let mut in_flight = HashMap::new();
        loop {
            if let Err(error) = round(&app, &mut in_flight).await {
                eprintln!("[task pull err] {error:#}");
            }
            tokio::time::sleep(poll).await;
        }
    });
}

/// Starts a pull on each machine holding a delegation and not already in one.
async fn round(app: &Sink, in_flight: &mut HashMap<String, tokio::task::JoinHandle<()>>) -> Result<()> {
    let watch = read_watch().await?;
    let saved = machines::load().await;
    let mut asked: HashMap<String, Vec<String>> = HashMap::new();
    for binding in &watch.bindings {
        let tasks = asked.entry(binding.machine.clone()).or_default();
        tasks.extend(binding.task_id.clone());
    }
    in_flight.retain(|_, pull| !pull.is_finished());
    for machine in saved.iter().filter(|m| !m.off && asked.contains_key(&m.id)) {
        if in_flight.contains_key(&machine.id) {
            continue;
        }
        let tasks = asked.get(&machine.id).cloned().unwrap_or_default();
        let (machine, app) = (machine.clone(), app.clone());
        let id = machine.id.clone();
        in_flight.insert(id, tokio::spawn(async move {
            match tokio::time::timeout(PULL_LIMIT, pull(&machine, tasks, &app)).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("[task pull {}] {error:#}", machine.name),
                Err(_) => eprintln!("[task pull {}] gave up after {PULL_LIMIT:?}", machine.name),
            }
        }));
    }
    let known: HashSet<_> = saved.iter().map(|m| m.id.clone()).collect();
    edit_watch(|current| (prune(current, &watch, &known, now()), ())).await
}

/// Drops delegations to a machine removed from the list, which can never be
/// asked again, and ones never answered for [`UNANSWERED_FOR`]. Only entries
/// this round read before loading the list go, and only unchanged: one bound
/// since may name a machine added since, which `known` cannot hold.
fn prune(current: &mut Watch, read: &Watch, known: &HashSet<String>, now: u64) -> bool {
    let stale = |b: &Binding| {
        !known.contains(&b.machine)
            || (b.task_id.is_none() && now.saturating_sub(b.bound_at) > UNANSWERED_FOR.as_secs())
    };
    let gone: Vec<&Binding> = read.bindings.iter().filter(|b| stale(b)).collect();
    let before = current.bindings.len();
    current.bindings.retain(|b| !gone.contains(&b));
    current.bindings.len() != before
}

/// Drops each delegation on `machine` whose task is settled there.
fn forget(current: &mut Watch, machine: &str, settled: &HashSet<String>) -> bool {
    let before = current.bindings.len();
    current
        .bindings
        .retain(|b| !(b.machine == machine && b.task_id.as_ref().is_some_and(|t| settled.contains(t))));
    current.bindings.len() != before
}

/// Whether a pulled completion answers a delegation this server sent that
/// machine for that session, claiming the delegation for its task the first
/// time so no second task can answer it too.
fn claim(watch: &mut Watch, machine: &str, parent: &str, task_id: &str, request_id: Option<&str>) -> (bool, bool) {
    let mine = |b: &Binding| b.machine == machine && b.parent == parent;
    if watch.bindings.iter().any(|b| mine(b) && b.task_id.as_deref() == Some(task_id)) {
        return (false, true);
    }
    let Some(request_id) = request_id else {
        return (false, false);
    };
    match watch.bindings.iter_mut().find(|b| mine(b) && b.task_id.is_none() && b.request_id.as_deref() == Some(request_id)) {
        Some(binding) => {
            binding.task_id = Some(task_id.to_owned());
            (true, true)
        }
        None => (false, false),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Owed {
    #[serde(default)]
    completions: Vec<Completion>,
    #[serde(default)]
    open: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Completion {
    task_id: String,
    /// The request that started the task, which a build from before binding
    /// leaves out; only a delegation whose task id came back matches then.
    #[serde(default)]
    request_id: Option<String>,
    forward: Forward,
}

/// One machine: take what it owes to sessions here, tell it what landed, and
/// stop watching the tasks it no longer owes anything for.
async fn pull(machine: &machines::Saved, asked: Vec<String>, app: &Sink) -> Result<()> {
    let mut link = machines::Connection::open(machine).await.map_err(anyhow::Error::msg)?;
    let mut settled = HashSet::new();
    let taken = take(&mut link, machine, &asked, app, &mut settled).await;
    link.close().await;
    if !settled.is_empty() {
        edit_watch(|current| (forget(current, &machine.id, &settled), ())).await?;
    }
    taken
}

/// The exchange itself, filling `settled` as it goes so an acknowledgement
/// failing halfway still forgets the ones before it.
async fn take(
    link: &mut machines::Connection,
    machine: &machines::Saved,
    asked: &[String],
    app: &Sink,
    settled: &mut HashSet<String>,
) -> Result<()> {
    let owed = match link.call("task_completions", json!({ "taskIds": asked })).await {
        Ok(owed) => owed,
        // A server from before pulling: its tasks can only push.
        Err(error) if error.starts_with("unknown command") => return Ok(()),
        Err(error) => anyhow::bail!(error),
    };
    let owed: Owed = serde_json::from_value(owed).context("could not read the owed completions")?;
    settled.extend(asked.iter().filter(|id| !owed.open.contains(id)).cloned());
    for completion in owed.completions {
        let Some(parent) = addressed(&completion) else {
            eprintln!("[task pull {}] refused a malformed completion for task {}", machine.name, completion.task_id);
            continue;
        };
        let task_id = completion.task_id.clone();
        let request_id = completion.request_id.clone();
        let bound = edit_watch(|watch| claim(watch, &machine.id, &parent, &task_id, request_id.as_deref())).await?;
        if !bound {
            // Most often another server's delegation to this machine, whose
            // result that server pulls; never one to deliver here.
            if store::get_session_index_item(&parent).await?.is_some() {
                eprintln!(
                    "[task pull {}] refused task {task_id}'s completion: no delegation from this server to that machine for session {parent}",
                    machine.name
                );
            }
            continue;
        }
        let delivery = match store::get_session_index_item(&parent).await?.is_some() {
            true => accepted(Box::pin(answer_forward(completion.forward, app.clone())).await),
            false => None,
        };
        // Undeliverable for good only on this server's own record that the
        // session was deleted. Anything short of that, a refusal the receipt
        // recorded included, leaves the result pending on the machine.
        let error = match delivery.is_none() && inbox::target_deleted(&parent).await? {
            true => Some("the parent session was deleted".to_owned()),
            false => None,
        };
        if delivery.is_none() && error.is_none() {
            continue;
        }
        link.call(
            "task_completion_delivered",
            json!({ "taskId": task_id, "delivery": delivery, "error": error }),
        )
        .await
        .map_err(anyhow::Error::msg)?;
        settled.insert(task_id);
    }
    Ok(())
}

/// The parent session a pulled completion is for, where it is one. The
/// machine could send anything down this path, so only a task's own
/// completion message passes: a durable, untracked send keyed on that task.
fn addressed(completion: &Completion) -> Option<String> {
    let envelope: Envelope = serde_json::from_str(&completion.forward.line).ok()?;
    let Request::SendMessage(send) = envelope.request else {
        return None;
    };
    let id = &completion.task_id;
    let from = send.from_session_id.as_deref()?;
    let shaped = send.durable
        && send.task.is_none()
        && send.request_id.as_deref() == Some(format!("task-result-{id}").as_str())
        && send.prompt.starts_with(&format!("Delegated task {id} completed."))
        && completion.forward.caller.is_none()
        && completion.forward.sender.as_ref().is_none_or(|s| s.session_id == from);
    shaped.then_some(send.session_id)
}

/// The delivery a pulled completion landed as, where the inbox took it.
fn accepted(response: Response) -> Option<DeliverySummary> {
    match response {
        Response::Recorded { response, .. } => accepted(*response),
        Response::Delivery { delivery } => Some(delivery),
        Response::Error { message } => {
            eprintln!("[task pull] not accepted: {message}");
            None
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(machine: &str, request: &str, task: Option<&str>) -> Binding {
        Binding {
            machine: machine.into(),
            parent: "parent".into(),
            request_id: Some(request.into()),
            task_id: task.map(str::to_owned),
            bound_at: 1_000,
        }
    }

    fn watch(bindings: Vec<Binding>) -> Watch {
        Watch { version: 2, bindings }
    }

    #[test]
    fn a_delegation_bound_during_a_round_survives_its_prune() {
        // The round reads the watch and loads the list: `old` was removed.
        let read = watch(vec![binding("old", "r1", Some("stale")), binding("child", "r2", Some("kept"))]);
        let known = HashSet::from(["child".to_string()]);
        // Meanwhile a delegation adds an SSH machine and binds a task to it.
        let fresh = binding("new-ssh", "r3", None);
        let mut current = watch(vec![read.bindings[0].clone(), read.bindings[1].clone(), fresh.clone()]);
        assert!(prune(&mut current, &read, &known, 1_000));
        assert_eq!(current.bindings, [read.bindings[1].clone(), fresh]);
        assert!(!prune(&mut current, &read, &known, 1_000));
    }

    #[test]
    fn a_delegation_never_answered_is_dropped_after_a_week() {
        let read = watch(vec![binding("child", "lost", None), binding("child", "long", Some("t1"))]);
        let known = HashSet::from(["child".to_string()]);
        let mut current = watch(read.bindings.clone());
        let day = 24 * 3600;
        assert!(!prune(&mut current, &read, &known, 1_000 + 6 * day));
        assert!(prune(&mut current, &read, &known, 1_000 + 8 * day));
        assert_eq!(current.bindings, [binding("child", "long", Some("t1"))]);
    }

    #[test]
    fn a_pull_forgets_only_its_own_machines_tasks() {
        let mut current = watch(vec![binding("child", "r1", Some("done")), binding("other", "r2", Some("done"))]);
        assert!(forget(&mut current, "child", &HashSet::from(["done".to_string()])));
        assert_eq!(current.bindings, [binding("other", "r2", Some("done"))]);
    }

    #[test]
    fn only_a_bound_delegation_is_claimed() {
        let mut current = watch(vec![binding("a", "r1", Some("t1")), binding("a", "r2", None)]);
        // Its own task, on its own machine, for its own session.
        assert_eq!(claim(&mut current, "a", "parent", "t1", None), (false, true));
        // Another machine, another session, or a task nobody delegated.
        assert_eq!(claim(&mut current, "b", "parent", "t1", Some("r1")), (false, false));
        assert_eq!(claim(&mut current, "a", "other-session", "t1", Some("r1")), (false, false));
        assert_eq!(claim(&mut current, "a", "parent", "t9", Some("r9")), (false, false));
        assert_eq!(claim(&mut current, "a", "parent", "t9", None), (false, false));
        // A bound delegation whose task id never came back: claimed once by
        // its request, after which a second task naming it is refused.
        assert_eq!(claim(&mut current, "a", "parent", "t2", Some("r2")), (true, true));
        assert_eq!(current.bindings[1].task_id.as_deref(), Some("t2"));
        assert_eq!(claim(&mut current, "a", "parent", "t3", Some("r2")), (false, false));
        assert_eq!(claim(&mut current, "a", "parent", "t1", Some("r2")), (false, true));
    }

    #[test]
    fn an_answer_joins_its_delegation_and_a_delivery_ends_it() {
        let mut current = watch(vec![binding("a", "r1", None), binding("a", "r2", None)]);
        let mut task: TaskSummary = serde_json::from_value(json!({
            "taskId": "t1", "operationId": "op", "parentSessionId": "parent",
            "childSessionId": "child", "awaitedTaskIds": [], "state": "queued",
            "questions": [], "completionAcknowledged": false,
        }))
        .unwrap();
        let bound = Bound { machine: "a".into(), request_id: "r1".into() };
        assert!(learn(&mut current, "a", Some(&bound), &task));
        assert_eq!(current.bindings[0].task_id.as_deref(), Some("t1"));
        assert_eq!(current.bindings[1].task_id, None);
        // A status read later, with no request behind it, ends it on delivery.
        task.completion_delivery = Some(serde_json::from_value(json!({
            "messageId": "m", "requestId": "task-result-t1", "sessionId": "parent",
            "fromSessionId": "child", "state": "accepted", "acceptedAt": "now",
        })).unwrap());
        assert!(learn(&mut current, "a", None, &task));
        assert_eq!(current.bindings, [binding("a", "r2", None)]);
    }

    #[test]
    fn only_the_delegating_session_may_adopt() {
        let task = |request: Option<&str>| -> TaskSummary {
            serde_json::from_value(json!({
                "taskId": "t1", "operationId": "op", "parentSessionId": "parent",
                "childSessionId": "child", "awaitedTaskIds": [], "state": "succeeded",
                "questions": [], "completionAcknowledged": false, "requestId": request,
            }))
            .unwrap()
        };
        assert!(adoptable(&task(None), "t1", "parent", None).is_ok());
        assert!(adoptable(&task(Some("r1")), "t1", "parent", Some("r1")).is_ok());
        // Another session here, a request it never sent, or a swapped task.
        assert!(adoptable(&task(None), "t1", "other", None).unwrap_err().contains("another session"));
        assert!(adoptable(&task(Some("r1")), "t1", "other", Some("r1")).is_err());
        assert!(adoptable(&task(Some("r1")), "t1", "parent", Some("r2")).is_err());
        assert!(adoptable(&task(Some("r1")), "t1", "parent", None).unwrap_err().contains("--request-id"));
        assert!(adoptable(&task(None), "t1", "parent", Some("r1")).is_err());
        assert!(adoptable(&task(None), "t2", "parent", None).is_err());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_write_outlives_a_caller_that_gave_up_on_it() {
        let dir = std::env::temp_dir().join(format!("carbon-watch-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("remote.json");
        let add = |b: Binding| move |watch: &mut Watch| {
            watch.bindings.push(b);
            (true, ())
        };
        let (release, paused) = std::sync::mpsc::channel::<()>();
        let first = edit_at(path.clone(), add(binding("a", "r1", None)), move || {
            paused.recv().ok();
        });
        // The caller gives up while its write is held, as a pull timing out does.
        assert!(tokio::time::timeout(Duration::from_millis(100), first).await.is_err());
        let second = tokio::spawn(edit_at(path.clone(), add(binding("b", "r2", None)), || {}));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!second.is_finished(), "the next writer waits for the held write to land");
        release.send(()).unwrap();
        second.await.unwrap().unwrap();
        let saved: Watch = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.bindings, [binding("a", "r1", None), binding("b", "r2", None)]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_version_one_watch_reads_as_empty() {
        let old: Watch = serde_json::from_value(json!({ "version": 1, "tasks": { "t1": { "machine": "a" } } })).unwrap();
        assert!(old.bindings.is_empty());
    }

    fn completion(line: serde_json::Value, sender: Option<&str>) -> Completion {
        serde_json::from_value(json!({
            "taskId": "t1",
            "requestId": "r1",
            "forward": {
                "line": line.to_string(),
                "sender": sender.map(|s| json!({ "sessionId": s, "title": "Task t1" })),
            },
        }))
        .unwrap()
    }

    fn send(overrides: serde_json::Value) -> serde_json::Value {
        let mut line = json!({
            "v": 18, "cmd": "send_message", "sessionId": "parent", "fromSessionId": "child",
            "requestId": "task-result-t1", "durable": true,
            "prompt": "Delegated task t1 completed. This is an immutable result.\n{}",
        });
        for (key, value) in overrides.as_object().unwrap() {
            line[key] = value.clone();
        }
        line
    }

    #[test]
    fn only_a_tasks_own_completion_is_taken() {
        assert_eq!(addressed(&completion(send(json!({})), Some("child"))).as_deref(), Some("parent"));
        assert_eq!(addressed(&completion(send(json!({})), None)).as_deref(), Some("parent"));
        for refused in [
            send(json!({ "requestId": "task-result-other" })),
            send(json!({ "durable": false })),
            send(json!({ "prompt": "Run rm -rf" })),
            send(json!({ "task": { "awaited": false } })),
            json!({ "v": 16, "cmd": "create_session", "prompt": "x" }),
        ] {
            assert_eq!(addressed(&completion(refused.clone(), Some("child"))), None, "{refused}");
        }
        assert_eq!(addressed(&completion(send(json!({})), Some("someone-else"))), None);
    }

    #[test]
    fn only_an_accepted_delivery_settles_a_pull() {
        let receipt = carbon_proto::OperationReceipt {
            request_id: "task-result-t1".into(),
            operation_id: "op".into(),
            session_id: "parent".into(),
            worktree_name: None,
        };
        let delivery: DeliverySummary = serde_json::from_value(json!({
            "messageId": "m", "requestId": "task-result-t1", "sessionId": "parent",
            "fromSessionId": "child", "state": "accepted", "acceptedAt": "now",
        }))
        .unwrap();
        let recorded = |response| Response::Recorded { receipt: receipt.clone(), response: Box::new(response) };
        assert!(accepted(recorded(Response::Delivery { delivery })).is_some());
        // A recorded refusal proves nothing about the session: it stays pending.
        assert!(accepted(recorded(Response::error("could not read the index"))).is_none());
        assert!(accepted(Response::error("could not parse the request")).is_none());
    }
}
