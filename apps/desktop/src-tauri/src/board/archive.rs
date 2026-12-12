//! Deleting a channel. A channel is archived first: read-only and out of every
//! list for 30 days, then removed for good with its threads, tasks and files.
//! The log is append-only and a message's ID is its event's index, so removal
//! rewrites each of the channel's records as a `record.removed` stub at the same
//! index rather than dropping it. Every later ID and cursor still means what it did.
use super::engine::{Answer, BoardError, Caller, Engine, Record, State, REMOVED};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};
use std::io::Write;

/// How long a channel sits in Archived before it is removed for good.
pub const ARCHIVE_DAYS: i64 = 30;

/// The time archives expire by. A debug build reads `CARBON_BOARD_DAYS_AHEAD` so the
/// 30-day expiry can be shown without waiting for it; a release always reads the clock.
pub fn clock() -> DateTime<Utc> {
    #[cfg(debug_assertions)]
    if let Some(days) = std::env::var("CARBON_BOARD_DAYS_AHEAD").ok().and_then(|d| d.parse::<i64>().ok()) {
        return Utc::now() + chrono::Duration::days(days);
    }
    Utc::now()
}

/// What a channel holds, for the confirm and the event that archives or removes it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Contents {
    pub threads: usize,
    pub open_tasks: usize,
    pub files: usize,
}

impl Contents {
    pub fn view(&self) -> Value {
        json!({ "threads": self.threads, "openTasks": self.open_tasks, "files": self.files })
    }
}

fn contents(state: &State, path: &str) -> Contents {
    let live = || state.messages.values().filter(move |m| m.channel == path && !m.deleted);
    Contents {
        threads: live().filter(|m| m.re.is_none()).count(),
        open_tasks: live().filter(|m| m.task.as_ref().is_some_and(|t| !t.finished())).count(),
        files: live().map(|m| m.attachments.len()).sum(),
    }
}

/// Archive, restore and delete take the owner acting directly: not a guest, and not
/// an Atom or any other profile writing for the owner.
pub(super) fn owner_only(caller: &Caller, verb: &str) -> Answer<()> {
    if caller.principal.owner && caller.profile.is_none() {
        Ok(())
    } else {
        Err(BoardError::forbidden(format!("only the board's owner can {verb} a channel; an Atom can't")))
    }
}

/// The direct owner, and holding `permission` on `path` under any `x-board-can` narrowing:
/// a scoped token is the owner only within what its proxy lets through.
fn authorize(state: &State, caller: &Caller, verb: &str, permission: &str, path: &str) -> Answer<()> {
    owner_only(caller, verb)?;
    if state.caller_access(caller).can(permission, path) {
        Ok(())
    } else {
        Err(BoardError::forbidden(format!("this token can't {permission} {path}, so it can't {verb} it")))
    }
}

fn missing(path: &str) -> BoardError {
    BoardError::not_found("channel_not_found", format!("no channel {path}"))
}

impl Engine {
    /// [`authorize`] under its own lock, for a step that must refuse before any lookup.
    pub fn authorize_lifecycle(&self, caller: &Caller, verb: &str, permission: &str, path: &str) -> Answer<()> {
        authorize(&self.lock(), caller, verb, permission, path)
    }

    /// What `path` holds now and its archive state, read under one lock, or `None` when
    /// there is no such channel: an expiry or Delete now can take it at any moment.
    pub fn channel_snapshot(&self, path: &str) -> Option<(Contents, Value)> {
        let state = self.lock();
        let channel = state.channels.get(path)?;
        Some((contents(&state, path), super::engine::channel_view(channel)["archived"].clone()))
    }

    /// Moves `path` into Archived, releasing every open claim in it in the same write:
    /// a worker can't finish what it can no longer write.
    pub fn archive_channel(&self, caller: &Caller, path: &str) -> Answer<Value> {
        let mut state = self.lock();
        authorize(&state, caller, "archive", "manage", path)?;
        let channel = state.channels.get(path).ok_or_else(|| missing(path))?;
        if channel.archived.is_some() {
            return Err(BoardError::conflict("channel_archived", format!("{path} is archived already")));
        }
        let held = contents(&state, path);
        let purge_at = (clock() + chrono::Duration::days(ARCHIVE_DAYS)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let mut events: Vec<_> = self.seen(&state, caller).into_iter().collect();
        let mut released: Vec<_> = state
            .messages
            .values()
            .filter(|m| m.channel == path && !m.deleted)
            .filter_map(|m| m.task.as_ref().filter(|t| t.state == "claimed").map(|t| (m.id, m.thread.clone(), t.epoch)))
            .collect();
        released.sort();
        for (id, thread, epoch) in &released {
            events.push(("task.released".into(), json!({ "id": id, "thread": thread, "epoch": epoch, "by": caller.author(), "reason": "channel archived" }), None));
        }
        let mut payload = json!({ "channel": path, "by": caller.author(), "purgeAt": purge_at });
        payload.as_object_mut().unwrap().extend(held.view().as_object().unwrap().clone());
        events.push(("channel.archived".into(), payload, None));
        self.append(&mut state, events)?;
        Ok(json!({
            "channel": super::engine::channel_view(&state.channels[path]),
            "contents": held.view(),
            "released": released.iter().map(|(id, ..)| id.to_string()).collect::<Vec<_>>(),
        }))
    }

    /// Brings `path` back from Archived with everything it held. Released claims stay released.
    pub fn restore_channel(&self, caller: &Caller, path: &str) -> Answer<Value> {
        let mut state = self.lock();
        authorize(&state, caller, "restore", "manage", path)?;
        let channel = state.channels.get(path).ok_or_else(|| missing(path))?;
        if channel.archived.is_none() {
            return Err(BoardError::conflict("channel_not_archived", format!("{path} isn't archived")));
        }
        let mut events: Vec<_> = self.seen(&state, caller).into_iter().collect();
        events.push(("channel.restored".into(), json!({ "channel": path, "by": caller.author() }), None));
        // Its tasks were frozen: one whose needs all completed meanwhile is ready now.
        let completed = |n: &u64| state.messages.get(n).and_then(|m| m.task.as_ref()).is_some_and(|t| t.state == "completed");
        let mut due: Vec<_> = state
            .messages
            .values()
            .filter(|m| m.channel == path && !m.deleted)
            .filter(|m| m.task.as_ref().is_some_and(|t| t.state == "waiting" && t.needs.iter().all(completed)))
            .map(|m| (m.id, m.thread.clone()))
            .collect();
        due.sort();
        events.extend(due.into_iter().map(|(id, thread)| ("task.ready".into(), json!({ "id": id, "thread": thread }), None)));
        self.append(&mut state, events)?;
        Ok(json!({ "channel": super::engine::channel_view(&state.channels[path]), "contents": contents(&state, path).view() }))
    }

    /// Removes an archived channel for good. One still in use is archived first, so
    /// nothing goes without the 30 days to change one's mind but an explicit Delete now.
    pub fn delete_channel(&self, caller: &Caller, path: &str) -> Answer<Value> {
        let mut state = self.lock();
        authorize(&state, caller, "delete", "manage", path)?;
        let channel = state.channels.get(path).ok_or_else(|| missing(path))?;
        if channel.archived.is_none() {
            return Err(BoardError::conflict("channel_not_archived", format!("{path} isn't archived. Archive it first; it is removed for good after {ARCHIVE_DAYS} days, or at once with delete.")));
        }
        let by = caller.author();
        self.remove(&mut state, path, by, "deleted")
    }

    /// Finishes every removal an earlier failure left pending. Answers the paths now
    /// gone for good.
    pub fn finish_pending_deletions(&self) -> Vec<String> {
        let mut state = self.lock();
        let pending = pending(&state);
        if pending.is_empty() {
            return pending;
        }
        match self.finish_deletions(&mut state) {
            Ok(()) => pending,
            Err(e) => {
                eprintln!("[board] finishing a channel deletion: {}", e.message);
                vec![]
            }
        }
    }

    /// The archived channels whose 30 days have run out at `now`.
    pub fn due_archives(&self, now: DateTime<Utc>) -> Vec<String> {
        let at = now.to_rfc3339_opts(SecondsFormat::Millis, true);
        self.lock()
            .channels
            .values()
            .filter(|c| c.archived.as_ref().is_some_and(|a| a.purge_at.as_str() <= at.as_str()))
            .map(|c| c.path.clone())
            .collect()
    }

    /// Removes `path` for good if it is still archived and due at `now`.
    fn expire(&self, path: &str, now: DateTime<Utc>) -> Answer<bool> {
        let mut state = self.lock();
        let at = now.to_rfc3339_opts(SecondsFormat::Millis, true);
        let due = state.channels.get(path).and_then(|c| c.archived.as_ref()).is_some_and(|a| a.purge_at.as_str() <= at.as_str());
        if !due {
            return Ok(false);
        }
        let by = json!({ "actor": null, "principal": null, "profile": null });
        self.remove(&mut state, path, by, "expired").map(|_| true)
    }

    /// Records the deletion, then makes it so: the files go, then the records. A crash
    /// between them is finished on the next open, since `channel.deleted` landed first.
    fn remove(&self, state: &mut State, path: &str, by: Value, reason: &str) -> Answer<Value> {
        let held = contents(state, path);
        let mut payload = json!({ "channel": path, "by": by.clone(), "reason": reason });
        payload.as_object_mut().unwrap().extend(held.view().as_object().unwrap().clone());
        let mut events = vec![("channel.deleted".into(), payload, None)];
        events.extend(unhook_needs(state, path, &by));
        self.append(state, events)?;
        self.finish_deletions(state)?;
        Ok(json!({ "channel": path, "removed": held.view() }))
    }

    /// Rewrites the records of every deleted channel still on disk as stubs, and deletes
    /// their files. Does nothing when no deletion is pending.
    pub(super) fn finish_deletions(&self, state: &mut State) -> Answer<()> {
        let doomed = doomed(state);
        if doomed.is_empty() {
            return Ok(());
        }
        // A file another surviving post carries stays.
        let mut files: BTreeSet<String> = BTreeSet::new();
        let mut kept: HashSet<String> = HashSet::new();
        for r in &state.records {
            if r.kind != "message.posted" {
                continue;
            }
            let ids = r.payload["attachments"].as_array().into_iter().flatten().filter_map(|a| a["id"].as_str().map(str::to_owned));
            if doomed.contains(&r.index) {
                files.extend(ids);
            } else {
                kept.extend(ids);
            }
        }
        // Files go before the records, and an error stops short of the rewrite, so the
        // records still name what is left and the next try finds it. The metadata goes
        // last, since it is how a file is known to be Carbon Board's.
        let dir = self.dir.join("attachments");
        for id in files.iter().filter(|id| !kept.contains(*id) && plain_name(id)) {
            for p in [dir.join(id), super::ui::preview_path(&dir.join(id)), dir.join(format!("{id}.json"))] {
                match self.fault("unlink").and_then(|()| std::fs::remove_file(&p)) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        return Err(BoardError::new(503, "unavailable", format!("Carbon Board could not remove a deleted channel's file, and will retry: {e}")));
                    }
                    _ => {}
                }
            }
        }
        let records: Vec<Record> = state
            .records
            .iter()
            .map(|r| match doomed.contains(&r.index) {
                true => Record { index: r.index, kind: REMOVED.into(), created_at: r.created_at.clone(), payload: json!({}), key: None, last: r.last },
                false => r.clone(),
            })
            .collect();
        self.replace_log(state, records)?;
        self.changed([]);
        Ok(())
    }

    /// Replaces the log whole by temp file and rename, and moves `state` onto it. The
    /// append handle is opened on the replacement before the rename, and `state` takes
    /// it the moment the rename lands, so no write ever goes to the displaced log.
    fn replace_log(&self, state: &mut State, records: Vec<Record>) -> Answer<()> {
        let unavailable = |e: std::io::Error| BoardError::new(503, "unavailable", format!("Carbon Board could not rewrite its log: {e}"));
        let path = self.dir.join("log.jsonl");
        let tmp = self.dir.join(format!("log.jsonl.rewrite-{}", uuid::Uuid::new_v4()));
        let written = (|| {
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut out = std::io::BufWriter::new(super::engine::open_file(&tmp, &mut options)?);
            for r in &records {
                serde_json::to_writer(&mut out, r)?;
                out.write_all(b"\n")?;
            }
            self.fault("write")?;
            out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
            self.fault("reopen")?;
            super::engine::open_file(&tmp, std::fs::OpenOptions::new().append(true))
        })();
        let replacement = match written.and_then(|file| self.fault("rename").and_then(|()| super::engine::replace_file(&tmp, &path)).map(|()| file)) {
            Ok(file) => file,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(unavailable(e));
            }
        };
        let config = state.config.clone();
        *state = Engine::refold(records, config, Some(replacement));
        if let Err(e) = self.sync_dir() {
            // The next append syncs it before it writes, so nothing is acknowledged on
            // a log a crash could still take back.
            state.unsynced_rename = true;
            eprintln!("[board] syncing the rewritten log's directory: {e}");
        }
        Ok(())
    }
}

/// The indexes of records a pending deletion still has to remove: each deleted
/// channel's messages from before its deletion, every event on them, and the
/// channel's `channel.created`. Its archive, restore and deletion records stay,
/// as the log's account of what happened.
fn doomed(state: &State) -> HashSet<u64> {
    let mut out = HashSet::new();
    for (path, at) in &state.deletions {
        for m in state.messages.values().filter(|m| m.channel == *path && m.id < *at) {
            out.extend(state.history.get(&m.id).into_iter().flatten().copied());
        }
        out.extend(state.records.iter().filter(|r| r.index < *at && r.kind == "channel.created" && r.payload["channel"] == json!(path)).map(|r| r.index));
    }
    out
}

/// What deleting `path` changes in tasks elsewhere: a task that needs one of its tasks
/// drops that need, since it can never complete, and is ready if the rest have.
fn unhook_needs(state: &State, path: &str, by: &Value) -> Vec<(String, Value, Option<String>)> {
    let gone: HashSet<u64> = state.messages.values().filter(|m| m.channel == path).map(|m| m.id).collect();
    let completed = |n: &u64| state.messages.get(n).and_then(|m| m.task.as_ref()).is_some_and(|t| t.state == "completed");
    let mut hooked: Vec<_> = state
        .messages
        .values()
        .filter(|m| m.channel != path && !m.deleted)
        .filter_map(|m| m.task.as_ref().map(|t| (m, t)))
        .filter(|(_, t)| matches!(t.state.as_str(), "waiting" | "ready" | "blocked") && t.needs.iter().any(|n| gone.contains(n)))
        .collect();
    hooked.sort_by_key(|(m, _)| m.id);
    let mut events = vec![];
    for (m, t) in hooked {
        let needs: Vec<u64> = t.needs.iter().copied().filter(|n| !gone.contains(n)).collect();
        let ready = t.state != "blocked" && !needs.is_empty() && needs.iter().all(completed) && !state.archived(&m.channel);
        events.push(("task.needs_changed".into(), json!({ "id": m.id, "thread": m.thread, "by": by, "needs": needs, "reason": "needed task deleted" }), None));
        if ready {
            events.push(("task.ready".into(), json!({ "id": m.id, "thread": m.thread }), None));
        }
    }
    events
}

/// The deleted channels whose messages or files are still on disk.
fn pending(state: &State) -> Vec<String> {
    let mut out: Vec<String> = state
        .deletions
        .iter()
        .filter(|(path, at)| state.messages.values().any(|m| m.channel == *path && m.id < *at))
        .map(|(path, _)| path.clone())
        .collect();
    out.dedup();
    out
}

/// An attachment id names a file in the attachments folder and nothing outside it.
fn plain_name(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\'])
}

/// Refuses to follow or resume anything on a channel that sits in Archived.
pub(crate) fn refuse_archived(channel: &str) -> anyhow::Result<()> {
    refuse_archived_in(super::engine().as_deref(), channel)
}

/// [`refuse_archived`] against a given board, so a test can hand it a scratch one.
pub(crate) fn refuse_archived_in(engine: Option<&Engine>, channel: &str) -> anyhow::Result<()> {
    if engine.is_some_and(|engine| engine.lock().archived(channel)) {
        anyhow::bail!("{channel} is archived on Board. Restore it first.");
    }
    Ok(())
}

/// The Atom whose own channel `path` is, for the confirm alone, which hides Delete for
/// one. Everything that acts goes through [`refuse_atom_channel`], which never reads an
/// unloaded roster as empty.
async fn atom_owning(path: &str) -> Option<crate::atoms::board::Named> {
    crate::atoms::board::owner_of(path).await.ok().flatten()
}

/// Automations triggered by `path`: the enabled ones, and the ones its archiving paused.
async fn automations_on(path: &str) -> (Vec<crate::automations::ChannelUser>, Vec<crate::automations::ChannelUser>) {
    let all: Vec<_> = crate::automations::board_triggered().await.into_iter().filter(|a| a.channel == path).collect();
    let paused = all.iter().filter(|a| !a.enabled && a.paused_for.as_ref().is_some_and(|p| p.channel == path)).cloned().collect();
    (all.into_iter().filter(|a| a.enabled).collect(), paused)
}

/// What deleting `path` would take with it, for the confirm: its contents, the Atoms
/// following it and the automations and routines it triggers. Archived, it also names
/// those archiving stopped, which Restore offers back.
pub(crate) async fn impact(engine: &Engine, caller: &Caller, path: &str) -> Answer<Value> {
    engine.authorize_lifecycle(caller, "inspect", "read", path)?;
    let (held, archived) = engine.channel_snapshot(path).ok_or_else(|| missing(path))?;
    let users = crate::atoms::channel_users(path).await;
    let (automations, paused) = automations_on(path).await;
    Ok(json!({
        "channel": path,
        "archived": archived,
        "atom": atom_owning(path).await,
        "contents": held.view(),
        "followers": users.followers,
        "automations": automations,
        "routines": users.routines,
        "unfollowed": users.unfollowed,
        "pausedAutomations": paused,
        "pausedRoutines": users.paused_routines,
        "reconcile": reconcile_view(engine, &Stores, path).await,
    }))
}

/// Archive, restore, delete and every reconcile pass run one at a time, so a Restore
/// can never land between a pass's check and the follows and pauses it writes.
static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn failures(engine: &Engine) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<String, (u64, String)>> {
    engine.reconcile_failures.lock().unwrap_or_else(|e| e.into_inner())
}

/// What depends on a channel outside Board: Atoms' follows and routines, and
/// automations. A seam so the ordering against Restore can be tested.
#[async_trait::async_trait]
pub(crate) trait Dependents: Send + Sync {
    /// Whether anything still follows or runs on `path`, or why that can't be known yet:
    /// a store not loaded is never an empty one.
    async fn in_use(&self, path: &str) -> Result<bool, String>;
    /// Stops what uses `path`, asking `still` under each store's lock right before it
    /// changes anything. Answers what it stopped and what failed.
    async fn stop(&self, path: &str, still: &(dyn Fn() -> bool + Send + Sync)) -> (Value, Vec<String>);
    /// The live Atom whose own channel `path` is, or why that can't be known yet.
    async fn owner(&self, path: &str) -> Result<Option<crate::atoms::board::Named>, String>;
    /// Every live Atom's own channel, or why that can't be known yet.
    async fn atom_channels(&self) -> Result<Vec<String>, String>;
    /// Deleted Atoms' own channels still waiting to be archived.
    async fn retiring(&self) -> Result<Vec<String>, String>;
    /// Drops `path` from those once it is archived or gone.
    async fn retired(&self, path: &str) -> Result<(), String>;
}

/// The real stores.
struct Stores;

#[async_trait::async_trait]
impl Dependents for Stores {
    async fn in_use(&self, path: &str) -> Result<bool, String> {
        let atoms = crate::atoms::uses_channel(path).await.map_err(|e| format!("{e:#}"))?;
        Ok(atoms || crate::automations::uses_channel(path).await.map_err(|e| format!("{e:#}"))?)
    }

    async fn stop(&self, path: &str, still: &(dyn Fn() -> bool + Send + Sync)) -> (Value, Vec<String>) {
        let mut out = json!({});
        let mut problems = vec![];
        match crate::atoms::release_channel(path, still).await {
            Ok(users) => {
                out["unfollowed"] = json!(users.unfollowed);
                out["pausedRoutines"] = json!(users.paused_routines);
            }
            Err(e) => problems.push(format!("{e:#}")),
        }
        match crate::automations::pause_for_channel(path, still).await {
            Ok(paused) => out["pausedAutomations"] = json!(paused),
            Err(e) => problems.push(format!("{e:#}")),
        }
        (out, problems)
    }

    async fn owner(&self, path: &str) -> Result<Option<crate::atoms::board::Named>, String> {
        crate::atoms::board::owner_of(path).await.map_err(|e| format!("{e:#}"))
    }

    async fn atom_channels(&self) -> Result<Vec<String>, String> {
        crate::atoms::board::atom_channels().await.map_err(|e| format!("{e:#}"))
    }

    async fn retiring(&self) -> Result<Vec<String>, String> {
        crate::atoms::retiring_channels().await.map_err(|e| format!("{e:#}"))
    }

    async fn retired(&self, path: &str) -> Result<(), String> {
        crate::atoms::retired(path).await.map_err(|e| format!("{e:#}"))
    }
}

/// An Atom's own channel goes only with its Atom, so the public archive, Delete now and
/// expiry each refuse one, and refuse while the roster that would say can't be read.
/// The Atom's own removal archives it through [`archive_with`], after the Atom is gone.
async fn refuse_atom_channel(deps: &dyn Dependents, path: &str, archived: bool) -> Answer<()> {
    match deps.owner(path).await {
        Ok(None) => Ok(()),
        Ok(Some(atom)) if archived => Err(BoardError::conflict(
            "atom_channel",
            format!("{path} is {}'s own channel, and goes only when the Atom is deleted. Restore it to use it again.", atom.name),
        )),
        Ok(Some(atom)) => Err(BoardError::conflict("atom_channel", format!("{path} is {}'s own channel. It goes when the Atom is deleted.", atom.name))),
        Err(why) => Err(BoardError::new(
            503,
            "owner_unknown",
            format!("Carbon can't tell yet whether {path} is an Atom's own channel: {why}. Try again once Atoms have loaded."),
        )),
    }
}

/// Stops what still depends on `path` while it sits in archiving `generation`. Every
/// change is checked against that archiving under its store's lock, so a pass a Restore
/// overtook changes nothing. Answers what it stopped.
async fn reconcile(engine: &Engine, deps: &dyn Dependents, path: &str, generation: u64) -> Value {
    let still = || engine.lock().archive_generation(path) == Some(generation);
    let (out, problems) = deps.stop(path, &still).await;
    if problems.is_empty() {
        failures(engine).remove(path);
    } else {
        let detail = problems.join("; ");
        eprintln!("[board] stopping what uses archived {path}: {detail}");
        failures(engine).insert(path.to_owned(), (generation, detail));
    }
    out
}

/// The sweep's archive beat, and so also the first thing after a restart: finishes
/// removals left pending, redoes what an archiving has yet to stop (a pass that failed,
/// or never ran because the server went down after the archive landed), then expires
/// what is due once nothing uses it. Answers the channels now gone for good.
pub(crate) async fn sweep(engine: &Engine) -> Vec<String> {
    sweep_with(engine, &Stores, clock()).await
}

async fn sweep_with(engine: &Engine, deps: &dyn Dependents, now: DateTime<Utc>) -> Vec<String> {
    let _turn = LIFECYCLE.lock().await;
    let mut gone = engine.finish_pending_deletions();
    // A deleted Atom's channel whose archive a stop, a Board not yet running or a failed
    // write cut short. Unreadable until the Atoms store loads, so retried until it does.
    if let Ok(pending) = deps.retiring().await {
        for path in pending {
            retire_in_turn(engine, deps, &path).await;
        }
    }
    let archived = engine.lock().archived_channels();
    failures(engine).retain(|path, (generation, _)| archived.iter().any(|(p, g)| p == path && g == generation));
    for (path, generation) in archived {
        if deps.in_use(&path).await != Ok(false) {
            reconcile(engine, deps, &path, generation).await;
        }
    }
    for path in engine.due_archives(now) {
        let ready = match settle(engine, deps, &path).await {
            Ok(()) => refuse_atom_channel(deps, &path, true).await,
            Err(e) => Err(e),
        };
        if let Err(e) = ready {
            eprintln!("[board] keeping archived {path} past its 30 days: {}", e.message);
            continue;
        }
        match engine.expire(&path, now) {
            Ok(true) => gone.push(path),
            Ok(false) => {}
            Err(e) => eprintln!("[board] removing archived {path}: {}", e.message),
        }
    }
    gone
}

/// Finishes stopping what uses archived `path` before a step that ends its archiving:
/// Restore, Delete now and expiry. Each drops the archiving the sweep's retries are
/// keyed on, so cleanup still owed would never be redone, and a restored channel would
/// come back with follows and triggers its archiving had promised to stop.
async fn settle(engine: &Engine, deps: &dyn Dependents, path: &str) -> Answer<()> {
    let Some(generation) = engine.lock().archive_generation(path) else { return Ok(()) };
    finish_retirement(deps, path).await?;
    if deps.in_use(path).await == Ok(false) {
        failures(engine).remove(path);
        return Ok(());
    }
    reconcile(engine, deps, path, generation).await;
    let detail = match deps.in_use(path).await {
        Ok(false) => return Ok(()),
        Err(why) => why,
        Ok(true) => failures(engine)
            .get(path)
            .filter(|(g, _)| *g == generation)
            .map(|(_, detail)| detail.clone())
            .unwrap_or_else(|| "something started using it again".into()),
    };
    Err(BoardError::conflict(
        "cleanup_pending",
        format!("Carbon couldn't stop everything that uses {path} yet: {detail}. It keeps trying; try again once it has."),
    ))
}

/// Clears a deleted Atom's pending retirement of archived `path` while that archive still
/// stands. Left for after a Restore, the sweep would archive the live channel again;
/// after Delete now or expiry, it would archive whatever later takes the path.
async fn finish_retirement(deps: &dyn Dependents, path: &str) -> Answer<()> {
    let refused = |why: String| BoardError::conflict("cleanup_pending", format!("Carbon couldn't record that {path} is archived for its deleted Atom: {why}. It keeps trying; try again once it has."));
    if deps.retiring().await.map_err(refused)?.iter().any(|c| c == path) {
        deps.retired(path).await.map_err(refused)?;
    }
    Ok(())
}

/// Where stopping what uses an archived `path` stands, for the page: `pending` while
/// something still uses it, `failed` with the reason once a pass has failed, else null.
async fn reconcile_view(engine: &Engine, deps: &dyn Dependents, path: &str) -> Value {
    let Some(generation) = engine.lock().archive_generation(path) else { return Value::Null };
    let failed = failures(engine).get(path).filter(|(g, _)| *g == generation).map(|(_, detail)| detail.clone());
    if let Some(detail) = failed {
        return json!({ "state": "failed", "detail": detail });
    }
    if deps.in_use(path).await != Ok(false) {
        return json!({ "state": "pending" });
    }
    Value::Null
}

/// Archives `path` and stops what depends on it: Atoms stop following it and its
/// automations and routines pause, each keeping a note that says why. A step that
/// fails is retried on the sweep, and the answer's `reconcile` says so.
pub(crate) async fn archive(engine: &Engine, caller: &Caller, path: &str) -> Answer<Value> {
    archive_public_with(engine, &Stores, caller, path).await
}

async fn archive_public_with(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str) -> Answer<Value> {
    engine.authorize_lifecycle(caller, "archive", "manage", path)?;
    // The owner check and the archive share one turn with `assign_channel`, so an Atom
    // can't take the channel between them.
    let _turn = LIFECYCLE.lock().await;
    refuse_atom_channel(deps, path, false).await?;
    archive_in_turn(engine, deps, caller, path).await
}

/// Moves `path` in the sidebar order. Which channels are Atoms' own is read in a
/// lifecycle turn shared with [`assign_channel`], so an Atom can't take one between that
/// read and the write, and a roster that can't be read refuses the move.
pub(crate) async fn move_channel(engine: &Engine, caller: &Caller, path: &str, before: Option<&str>) -> Answer<()> {
    move_with(engine, &Stores, caller, path, before).await
}

async fn move_with(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str, before: Option<&str>) -> Answer<()> {
    owner_only(caller, "reorder")?;
    let _turn = LIFECYCLE.lock().await;
    let atoms = deps.atom_channels().await.map_err(|why| {
        BoardError::new(503, "owner_unknown", format!("Carbon can't tell yet which channels are Atoms' own: {why}. Try again once Atoms have loaded."))
    })?;
    let atoms: HashSet<&str> = atoms.iter().map(String::as_str).collect();
    engine.move_channel(caller, path, before, &atoms)
}

/// Publishes an Atom's ownership of `path` through `record`, in a lifecycle turn that
/// first checks the channel is still there and not archived. Provisioning makes the
/// channel and records it in two steps, and an archive landing between them would
/// otherwise leave a live Atom on its own archived channel.
pub(crate) async fn assign_channel<T>(path: &str, record: impl std::future::Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    match super::engine() {
        Some(engine) => assign_with(&engine, &Stores, path, record).await,
        None => record.await,
    }
}

async fn assign_with<T>(engine: &Engine, deps: &dyn Dependents, path: &str, record: impl std::future::Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    let _turn = LIFECYCLE.lock().await;
    match engine.lock().channels.get(path) {
        None => anyhow::bail!("{path} is gone from Board"),
        Some(channel) if channel.archived.is_some() => anyhow::bail!("{path} is archived on Board"),
        Some(_) => {}
    }
    if deps.retiring().await.map_err(anyhow::Error::msg)?.iter().any(|c| c == path) {
        anyhow::bail!("{path} belonged to a deleted Atom and is being archived");
    }
    record.await
}

/// Runs an Atom's removal from the roster and archives the channel its removed row held,
/// as the owner, in one lifecycle turn shared with [`assign_channel`]. A failed archive
/// is logged: the Atom is gone by then, and its channel stays for the owner to archive.
pub(crate) async fn retire_atom_channel(engine: Option<&Engine>, remove: impl std::future::Future<Output = anyhow::Result<Option<String>>>) -> anyhow::Result<()> {
    retire_with(engine, &Stores, remove).await
}

async fn retire_with(engine: Option<&Engine>, deps: &dyn Dependents, remove: impl std::future::Future<Output = anyhow::Result<Option<String>>>) -> anyhow::Result<()> {
    let _turn = LIFECYCLE.lock().await;
    let Some(channel) = remove.await? else { return Ok(()) };
    if let Some(engine) = engine {
        retire_in_turn(engine, deps, &channel).await;
    }
    Ok(())
}

/// Archives a deleted Atom's own `path` and drops it from the pending retirements once
/// it is archived or gone. A failure leaves it pending, for the sweep to retry.
async fn retire_in_turn(engine: &Engine, deps: &dyn Dependents, path: &str) {
    let live = engine.lock().channels.get(path).map(|c| c.archived.is_none());
    if live == Some(true) {
        let owner = Caller::new(engine.owner.clone(), None);
        if let Err(e) = archive_in_turn(engine, deps, &owner, path).await {
            eprintln!("[board] archiving {path} for a deleted Atom: {}; retrying on the sweep", e.message);
            return;
        }
    }
    if let Err(e) = deps.retired(path).await {
        eprintln!("[board] clearing the retirement of {path}: {e}; retrying on the sweep");
    }
}

/// An archive with no owner check: what an archiving that skipped it would leave, for tests.
#[cfg(test)]
async fn archive_with(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str) -> Answer<Value> {
    let _turn = LIFECYCLE.lock().await;
    archive_in_turn(engine, deps, caller, path).await
}

/// The archive and its first pass, for a caller already holding [`LIFECYCLE`].
async fn archive_in_turn(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str) -> Answer<Value> {
    let mut out = engine.archive_channel(caller, path)?;
    let generation = engine.lock().archive_generation(path).ok_or_else(|| missing(path))?;
    let stopped = reconcile(engine, deps, path, generation).await;
    for (key, value) in stopped.as_object().into_iter().flatten() {
        out[key] = value.clone();
    }
    out["reconcile"] = reconcile_view(engine, deps, path).await;
    Ok(out)
}

/// Restores `path` whole. What archiving stopped stays stopped; the answer names it
/// so the caller can offer Follow again and Resume.
pub(crate) async fn restore(engine: &Engine, caller: &Caller, path: &str) -> Answer<Value> {
    restore_with(engine, &Stores, caller, path).await
}

async fn restore_with(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str) -> Answer<Value> {
    engine.authorize_lifecycle(caller, "restore", "manage", path)?;
    let _turn = LIFECYCLE.lock().await;
    settle(engine, deps, path).await?;
    let mut out = engine.restore_channel(caller, path)?;
    failures(engine).remove(path);
    let users = crate::atoms::channel_users(path).await;
    out["unfollowed"] = json!(users.unfollowed);
    out["pausedRoutines"] = json!(users.paused_routines);
    out["pausedAutomations"] = json!(automations_on(path).await.1);
    Ok(out)
}

/// Removes an archived channel for good.
pub(crate) async fn delete(engine: &Engine, caller: &Caller, path: &str) -> Answer<Value> {
    delete_with(engine, &Stores, caller, path).await
}

async fn delete_with(engine: &Engine, deps: &dyn Dependents, caller: &Caller, path: &str) -> Answer<Value> {
    engine.authorize_lifecycle(caller, "delete", "manage", path)?;
    let _turn = LIFECYCLE.lock().await;
    settle(engine, deps, path).await?;
    refuse_atom_channel(deps, path, true).await?;
    let out = engine.delete_channel(caller, path)?;
    failures(engine).remove(path);
    forget(path).await;
    Ok(out)
}

/// Drops the Follow again notes of a channel that is gone. Paused automations and
/// routines keep theirs, since they still say why each stopped.
pub(crate) async fn forget(path: &str) {
    if let Err(e) = crate::atoms::forget_channel(path).await {
        eprintln!("[board] forgetting follows of {path}: {e:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::super::engine::{Caller, Engine, Filters, REMOVED};
    use super::super::scratch::{self, owner};
    use super::*;
    use crate::board::access::Principal;

    fn guest() -> Caller {
        Caller::new(Principal { id: "local:user:guest-bo".into(), handle: "guest-bo".into(), name: "Bo".into(), owner: false }, None)
    }

    #[test]
    fn an_archived_channel_reads_only_and_leaves_every_list() {
        let b = scratch::open();
        let me = b.user();
        let root = b.say("old", "Release notes");
        b.say("live", "Still here");
        let archived = b.engine.archive_channel(&me, "old").unwrap();
        assert_eq!(archived["contents"], json!({ "threads": 1, "openTasks": 0, "files": 0 }));
        assert!(archived["channel"]["archived"]["purgeAt"].as_str().is_some());

        let listed = b.engine.channels(&me, None, None, 100, false);
        assert_eq!(listed["channels"].as_array().unwrap().iter().map(|c| c["path"].as_str().unwrap()).collect::<Vec<_>>(), ["live"]);
        let archive = b.engine.channels(&me, None, None, 100, true);
        assert_eq!(archive["channels"][0]["path"], "old");
        let found = b.engine.threads(&me, &Filters { text: Some("release".into()), ..Default::default() }, None, None, 50).unwrap();
        assert!(found["threads"].as_array().unwrap().is_empty(), "search leaves it out");
        let named = b.engine.threads(&me, &Filters { channel: Some("old".into()), ..Default::default() }, None, None, 50).unwrap();
        assert_eq!(named["threads"].as_array().unwrap().len(), 1, "a read naming it still finds it");
        let searched = b.engine.threads(&me, &Filters { channel: Some("old".into()), text: Some("release".into()), ..Default::default() }, None, None, 50).unwrap();
        assert!(searched["threads"].as_array().unwrap().is_empty(), "a search inside it finds nothing");
        let tree = b.engine.threads(&me, &Filters { channel: Some("old/".into()), ..Default::default() }, None, None, 50).unwrap();
        assert!(tree["threads"].as_array().unwrap().is_empty(), "a subtree read is a listing, not its history");
        let followed = block_on(b.engine.events(&me, &Filters { channel: Some("old".into()), ..Default::default() }, Some("0"), std::time::Duration::ZERO, false, None)).unwrap();
        assert!(followed["events"].as_array().unwrap().is_empty(), "a follow naming it gets nothing");
        assert!(b.engine.thread(&me, &root, None, None).is_ok());

        for refused in [
            b.engine.post(&me, &json!({ "channel": "old", "text": "more" })),
            b.engine.post(&me, &json!({ "re": root, "text": "reply" })),
            b.engine.react(&me, &root, &json!({ "emoji": "+1" })),
            b.engine.create_task(&me, &json!({ "channel": "old", "text": "task" })),
        ] {
            assert_eq!(refused.unwrap_err().code, "channel_archived");
        }
        assert_eq!(b.engine.create_channel(&me, "old").unwrap_err().code, "channel_archived");
        assert_eq!(b.engine.create_private_channel(&me, "old").unwrap_err().code, "channel_archived");
    }

    #[test]
    fn archiving_releases_claims_and_restore_brings_everything_back() {
        let b = scratch::open();
        let me = b.user();
        let task = b.engine.create_task(&me, &json!({ "channel": "work", "text": "Ship it" })).unwrap()["task"]["id"].as_str().unwrap().to_owned();
        b.engine.claim(&me, &task, &json!({})).unwrap();
        let archived = b.engine.archive_channel(&me, "work").unwrap();
        assert_eq!(archived["released"], json!([task]));
        assert_eq!(archived["contents"]["openTasks"], 1);
        let state = b.engine.lock();
        let t = state.messages[&task.parse::<u64>().unwrap()].task.clone().unwrap();
        assert_eq!((t.state.as_str(), t.claim.is_none()), ("ready", true));
        drop(state);
        assert_eq!(b.engine.claim(&me, &task, &json!({})).unwrap_err().code, "channel_archived");
        let claimed = block_on(b.engine.claim_ready(&me, &json!({ "channel": "work" }))).unwrap();
        assert!(claimed["task"].is_null(), "no worker claims in Archived");

        assert_eq!(b.engine.restore_channel(&me, "work").unwrap()["channel"]["archived"], Value::Null);
        assert!(b.engine.claim(&me, &task, &json!({})).is_ok(), "restored whole, task included");
        assert_eq!(b.engine.restore_channel(&me, "work").unwrap_err().code, "channel_not_archived");
    }

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    #[test]
    fn only_the_owner_archives_restores_or_deletes() {
        let b = scratch::open();
        b.say("old", "hi");
        assert_eq!(b.engine.archive_channel(&guest(), "old").unwrap_err().status, 403);
        for profile in ["buildie", "carbon"] {
            let agent = Caller::new(owner(), Some(profile.into()));
            assert_eq!(b.engine.archive_channel(&agent, "old").unwrap_err().status, 403, "{profile} writes for the owner, it isn't the owner");
            assert_eq!(block_on(archive(&b.engine, &agent, "old")).unwrap_err().status, 403);
            assert_eq!(block_on(impact(&b.engine, &agent, "old")).unwrap_err().status, 403);
        }
        b.engine.archive_channel(&b.user(), "old").unwrap();
        let agent = Caller::new(owner(), Some("buildie".into()));
        assert_eq!(b.engine.restore_channel(&agent, "old").unwrap_err().status, 403);
        assert_eq!(b.engine.delete_channel(&agent, "old").unwrap_err().status, 403);
        assert_eq!(b.engine.restore_channel(&guest(), "old").unwrap_err().status, 403);
        assert_eq!(b.engine.delete_channel(&guest(), "old").unwrap_err().status, 403);
        assert_eq!(b.engine.archive_channel(&b.user(), "nope").unwrap_err().code, "channel_not_found");
    }

    /// The owner's token behind a proxy that narrowed it with `x-board-can`.
    fn scoped(can: Value) -> Caller {
        Caller { can: Some(crate::board::access::parse_can(&can).unwrap()), ..Caller::new(owner(), None) }
    }

    #[test]
    fn a_scoped_owner_needs_manage_on_the_channel_and_read_to_inspect_it() {
        let b = scratch::open();
        b.say("old", "hi");
        let elsewhere = scoped(json!({ "dev/": "all" }));
        let reads_only = scoped(json!({ "old": ["read", "post", "react", "label", "sync"] }));
        for caller in [&elsewhere, &reads_only] {
            assert_eq!(b.engine.archive_channel(caller, "old").unwrap_err().status, 403);
            assert_eq!(block_on(archive(&b.engine, caller, "old")).unwrap_err().status, 403);
        }
        assert_eq!(block_on(impact(&b.engine, &elsewhere, "old")).unwrap_err().status, 403);
        assert_eq!(block_on(impact(&b.engine, &elsewhere, "nope")).unwrap_err().status, 403, "refused before it looks the channel up");
        assert_eq!(block_on(archive(&b.engine, &elsewhere, "nope")).unwrap_err().status, 403);
        assert!(block_on(impact(&b.engine, &reads_only, "old")).is_ok(), "read is enough to see what a delete would take");

        b.engine.archive_channel(&b.user(), "old").unwrap();
        for caller in [&elsewhere, &reads_only] {
            assert_eq!(b.engine.restore_channel(caller, "old").unwrap_err().status, 403);
            assert_eq!(b.engine.delete_channel(caller, "old").unwrap_err().status, 403);
            assert_eq!(block_on(restore(&b.engine, caller, "old")).unwrap_err().status, 403);
            assert_eq!(block_on(delete(&b.engine, caller, "old")).unwrap_err().status, 403);
        }
        assert!(b.engine.lock().archived("old"), "nothing they asked for happened");

        let manages = scoped(json!({ "old": ["manage"] }));
        b.engine.restore_channel(&manages, "old").unwrap();
        b.engine.archive_channel(&manages, "old").unwrap();
        b.engine.delete_channel(&manages, "old").unwrap();
    }

    #[test]
    fn delete_needs_an_archived_channel_and_removes_it_for_good() {
        let b = scratch::open();
        let me = b.user();
        let file = b.engine.upload(&me, b"diagram", Some("d.png"), Some("image/png")).unwrap()["attachment"]["id"].as_str().unwrap().to_owned();
        let root = b.post(json!({ "channel": "old", "text": "Plan with secrets", "attachments": [file] }));
        b.post(json!({ "re": root, "text": "A reply" }));
        b.engine.create_task(&me, &json!({ "channel": "old", "text": "Open task" })).unwrap();
        let kept = b.say("live", "Stays");
        assert_eq!(b.engine.delete_channel(&me, "old").unwrap_err().code, "channel_not_archived");
        b.engine.archive_channel(&me, "old").unwrap();
        let head = b.engine.head();
        let removed = b.engine.delete_channel(&me, "old").unwrap();
        assert_eq!(removed["removed"], json!({ "threads": 2, "openTasks": 1, "files": 1 }));

        let state = b.engine.lock();
        assert!(!state.channels.contains_key("old"));
        assert!(state.messages.values().all(|m| m.channel != "old"));
        assert_eq!(state.head(), head + 1, "indexes stay where they were");
        assert_eq!(state.messages[&kept.parse::<u64>().unwrap()].text, "Stays");
        let kinds: Vec<&str> = state.records.iter().map(|r| r.kind.as_str()).collect();
        assert!(kinds.contains(&"channel.archived") && kinds.contains(&"channel.deleted"), "the log records it");
        drop(state);
        assert!(b.engine.attachment_path(&file).is_none(), "its files go too");
        let log = std::fs::read_to_string(b.dir.join("log.jsonl")).unwrap();
        assert!(!log.contains("secrets") && !log.contains("A reply"), "nothing it said stays on disk");
        assert!(log.contains(REMOVED));

        let reopened = Engine::open(&b.dir, owner()).unwrap();
        let state = reopened.lock();
        assert!(!state.channels.contains_key("old"));
        assert_eq!(state.head(), head + 1);
        drop(state);
        // The path is free again, and a new channel there starts empty.
        let again = reopened.post(&me, &json!({ "channel": "old", "text": "fresh" })).unwrap();
        assert_eq!(reopened.lock().messages.values().filter(|m| m.channel == "old").count(), 1, "{again}");
    }

    #[test]
    fn a_file_another_channel_carries_survives_the_delete() {
        let b = scratch::open();
        let me = b.user();
        let file = b.engine.upload(&me, b"shared", Some("s.txt"), None).unwrap()["attachment"]["id"].as_str().unwrap().to_owned();
        b.post(json!({ "channel": "old", "text": "a", "attachments": [file] }));
        b.post(json!({ "channel": "live", "text": "b", "attachments": [file] }));
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.delete_channel(&me, "old").unwrap();
        assert!(b.engine.attachment_path(&file).is_some());
    }

    #[test]
    fn archives_expire_after_thirty_days() {
        let b = scratch::open();
        let me = b.user();
        b.say("old", "bye");
        b.say("newer", "later");
        b.engine.archive_channel(&me, "old").unwrap();
        assert!(block_on(sweep_with(&b.engine, &Fake::default(), Utc::now() + chrono::Duration::days(ARCHIVE_DAYS - 1))).is_empty());
        let purge_at = b.engine.lock().channels["old"].archived.clone().unwrap().purge_at;
        let due: DateTime<Utc> = purge_at.parse::<DateTime<Utc>>().unwrap() + chrono::Duration::seconds(1);
        assert_eq!(block_on(sweep_with(&b.engine, &Fake::default(), due)), ["old"]);
        assert_eq!(b.engine.lock().records.last().unwrap().payload["reason"], "expired");
        b.engine.archive_channel(&me, "newer").unwrap();
        assert!(block_on(sweep_with(&b.engine, &Fake::default(), Utc::now() + chrono::Duration::days(ARCHIVE_DAYS - 1))).is_empty());
        let state = b.engine.lock();
        assert!(!state.channels.contains_key("old") && state.archived("newer"));
    }

    #[test]
    fn a_delete_cut_short_is_finished_on_the_next_open() {
        let b = scratch::open();
        let me = b.user();
        b.say("old", "gone soon");
        b.engine.archive_channel(&me, "old").unwrap();
        // The deletion's record landed and the server went down before the rewrite.
        {
            let mut state = b.engine.lock();
            b.engine.append(&mut state, vec![("channel.deleted".into(), json!({ "channel": "old", "by": me.author(), "reason": "deleted" }), None)]).unwrap();
        }
        assert!(std::fs::read_to_string(b.dir.join("log.jsonl")).unwrap().contains("gone soon"));
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        assert!(reopened.lock().messages.values().all(|m| m.channel != "old"));
        assert!(!std::fs::read_to_string(b.dir.join("log.jsonl")).unwrap().contains("gone soon"));
    }

    fn log(b: &scratch::Scratch) -> String {
        std::fs::read_to_string(b.dir.join("log.jsonl")).unwrap()
    }

    /// The rewrite fails at `step`: the deletion stays pending, writes keep landing on
    /// the log that is still in place, and a retry finishes the job.
    fn rewrite_fails_then_recovers(step: &'static str) {
        let b = scratch::open();
        let me = b.user();
        b.say("old", "secret plans");
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.faults.lock().unwrap().insert(step);
        assert_eq!(b.engine.delete_channel(&me, "old").unwrap_err().status, 503, "{step}");
        assert!(log(&b).contains("secret plans"), "{step}: the old log stays whole");
        let after = b.say("live", "written while it was pending");
        assert!(log(&b).contains("written while it was pending"), "{step}");
        b.engine.faults.lock().unwrap().clear();
        b.engine.finish_deletions(&mut b.engine.lock()).unwrap();
        assert!(!log(&b).contains("secret plans") && log(&b).contains("written while it was pending"), "{step}");
        assert!(std::fs::read_dir(&b.dir).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with("log.jsonl.rewrite")), "{step}");
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        assert_eq!(reopened.lock().messages[&after.parse::<u64>().unwrap()].text, "written while it was pending");
    }

    #[test]
    fn a_rewrite_failing_before_the_rename_keeps_the_old_log_live() {
        for step in ["write", "reopen", "rename"] {
            rewrite_fails_then_recovers(step);
        }
    }

    #[test]
    fn after_the_rename_every_write_goes_to_the_replacement() {
        let b = scratch::open();
        let me = b.user();
        b.say("old", "secret plans");
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.faults.lock().unwrap().insert("dir_sync");
        b.engine.delete_channel(&me, "old").unwrap();
        assert!(!log(&b).contains("secret plans"), "renamed into place");
        // The rename may not be durable yet, so nothing is acknowledged until it is.
        assert_eq!(b.engine.post(&me, &json!({ "channel": "live", "text": "too soon" })).unwrap_err().status, 503);
        b.engine.faults.lock().unwrap().clear();
        let id = b.say("live", "lands on the new log");
        assert!(log(&b).contains("lands on the new log"));
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        let state = reopened.lock();
        assert_eq!(state.messages[&id.parse::<u64>().unwrap()].text, "lands on the new log");
        assert!(state.messages.values().all(|m| m.text != "too soon" && m.channel != "old"));
    }

    #[test]
    fn a_file_that_will_not_go_keeps_the_removal_pending_until_it_does() {
        let b = scratch::open();
        let me = b.user();
        let file = b.engine.upload(&me, b"diagram", Some("d.png"), Some("image/png")).unwrap()["attachment"]["id"].as_str().unwrap().to_owned();
        let root = b.post(json!({ "channel": "old", "text": "secret plans", "attachments": [file] }));
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.faults.lock().unwrap().insert("unlink");
        assert_eq!(b.engine.delete_channel(&me, "old").unwrap_err().status, 503, "never reported done with bytes left behind");
        assert!(b.engine.attachment_path(&file).is_some() && log(&b).contains("secret plans"));
        assert!(b.engine.thread(&me, &root, None, None).is_err(), "nothing it held reads back meanwhile");
        assert!(b.engine.finish_pending_deletions().is_empty(), "still failing");

        // A restart retries too, and a failure there leaves the board open.
        b.engine.faults.lock().unwrap().clear();
        std::fs::remove_file(b.dir.join("attachments").join(format!("{file}.json"))).unwrap();
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        assert!(!b.dir.join("attachments").join(&file).exists(), "a part already gone counts as gone");
        assert!(!log(&b).contains("secret plans"));
        assert!(reopened.finish_pending_deletions().is_empty(), "nothing left to do");
    }

    #[test]
    fn the_sweep_finishes_a_removal_that_failed_while_running() {
        let b = scratch::open();
        let me = b.user();
        b.say("old", "secret plans");
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.faults.lock().unwrap().insert("rename");
        assert!(b.engine.delete_channel(&me, "old").is_err());
        b.engine.faults.lock().unwrap().clear();
        assert_eq!(b.engine.finish_pending_deletions(), ["old"]);
        assert!(!log(&b).contains("secret plans"));
        assert!(b.engine.finish_pending_deletions().is_empty());
    }

    #[test]
    fn impact_answers_not_found_for_a_channel_going_under_it() {
        let b = std::sync::Arc::new(scratch::open());
        let me = b.user();
        let remover = {
            let b = b.clone();
            std::thread::spawn(move || {
                let me = b.user();
                for i in 0..200 {
                    b.say("churn", &format!("round {i}"));
                    b.engine.archive_channel(&me, "churn").unwrap();
                    b.engine.delete_channel(&me, "churn").unwrap();
                }
            })
        };
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        while !remover.is_finished() {
            if let Err(e) = rt.block_on(impact(&b.engine, &me, "churn")) {
                assert_eq!(e.code, "channel_not_found");
            }
        }
        remover.join().unwrap();
        assert_eq!(rt.block_on(impact(&b.engine, &me, "churn")).unwrap_err().status, 404);
    }

    fn task(b: &scratch::Scratch, channel: &str, text: &str, needs: &[&str]) -> String {
        b.engine.create_task(&b.user(), &json!({ "channel": channel, "text": text, "needs": needs })).unwrap()["task"]["id"].as_str().unwrap().to_owned()
    }

    fn complete(b: &scratch::Scratch, id: &str) {
        let claim = b.engine.claim(&b.user(), id, &json!({})).unwrap()["claim"].clone();
        b.engine.by_claim(&b.user(), id, "complete", &json!({ "epoch": claim["epoch"], "token": claim["token"], "result": "done" })).unwrap();
    }

    fn state_of(b: &scratch::Scratch, id: &str) -> String {
        b.engine.lock().messages[&id.parse::<u64>().unwrap()].task.as_ref().unwrap().state.clone()
    }

    #[test]
    fn an_archived_task_stays_frozen_and_restore_readies_what_came_due() {
        let b = scratch::open();
        let me = b.user();
        let first = task(&b, "build", "Compile", &[]);
        let waiting = task(&b, "ship", "Release", &[&first]);
        b.engine.archive_channel(&me, "ship").unwrap();
        complete(&b, &first);
        assert_eq!(state_of(&b, &waiting), "waiting", "nothing moves in Archived");
        b.engine.restore_channel(&me, "ship").unwrap();
        assert_eq!(state_of(&b, &waiting), "ready", "restore readies it in the same write");
    }

    #[test]
    fn deleting_a_channel_unhooks_tasks_elsewhere_that_needed_its_tasks() {
        let b = scratch::open();
        let me = b.user();
        let doomed = task(&b, "old", "Old prerequisite", &[]);
        let done = task(&b, "build", "Compile", &[]);
        complete(&b, &done);
        let both = task(&b, "ship", "Release", &[&doomed, &done]);
        let only = task(&b, "ship", "Announce", &[&doomed]);
        let still = task(&b, "ship", "Follow up", &[&doomed, &task(&b, "build", "Test", &[])]);
        b.engine.archive_channel(&me, "old").unwrap();
        b.engine.delete_channel(&me, "old").unwrap();
        assert_eq!(state_of(&b, &both), "ready", "its other need completed");
        assert_eq!(state_of(&b, &only), "ready", "it needs nothing now");
        assert_eq!(state_of(&b, &still), "waiting", "it still waits on the live one");
        let needs = |id: &str| b.engine.lock().messages[&id.parse::<u64>().unwrap()].task.as_ref().unwrap().needs.clone();
        assert!(!needs(&both).contains(&doomed.parse().unwrap()) && needs(&still).len() == 1);
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        assert_eq!(reopened.lock().messages[&both.parse::<u64>().unwrap()].task.as_ref().unwrap().state, "ready", "it holds after a restart");
    }

    /// Stand-in stores: the channels something still uses, and whether a write fails.
    #[derive(Default)]
    struct Fake {
        users: std::sync::Mutex<BTreeSet<String>>,
        failing: std::sync::atomic::AtomicBool,
        /// The stores haven't loaded, or never will: nothing can be read or written.
        unloaded: std::sync::atomic::AtomicBool,
        /// Live Atoms by their own channel.
        owners: std::sync::Mutex<std::collections::BTreeMap<String, String>>,
        /// Deleted Atoms' channels waiting to be archived.
        retiring: std::sync::Mutex<BTreeSet<String>>,
        /// Clearing a retirement fails to write.
        retire_fails: std::sync::atomic::AtomicBool,
        /// Pauses the next owner check: it says when it has read, then waits to be let go.
        owner_gate: std::sync::Mutex<Option<(tokio::sync::oneshot::Sender<()>, tokio::sync::oneshot::Receiver<()>)>>,
        /// Runs after the stores are read and before the guarded write, as a Restore
        /// from elsewhere could.
        midway: std::sync::Mutex<Option<Box<dyn Fn() + Send>>>,
    }

    impl Fake {
        fn using(paths: &[&str]) -> Self {
            let fake = Fake::default();
            fake.users.lock().unwrap().extend(paths.iter().map(|p| p.to_string()));
            fake
        }
        fn uses(&self, path: &str) -> bool {
            self.users.lock().unwrap().contains(path)
        }
    }

    #[async_trait::async_trait]
    impl Dependents for Fake {
        async fn in_use(&self, path: &str) -> Result<bool, String> {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Atoms haven't loaded yet, or couldn't start".into());
            }
            Ok(self.uses(path))
        }
        async fn stop(&self, path: &str, still: &(dyn Fn() -> bool + Send + Sync)) -> (Value, Vec<String>) {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return (json!({}), vec!["Atoms haven't loaded yet, or couldn't start".into()]);
            }
            if self.failing.load(std::sync::atomic::Ordering::SeqCst) {
                return (json!({}), vec!["atoms.json: disk full".into()]);
            }
            if let Some(midway) = self.midway.lock().unwrap().take() {
                midway();
            }
            if still() && self.users.lock().unwrap().remove(path) {
                return (json!({ "unfollowed": [path] }), vec![]);
            }
            (json!({}), vec![])
        }
        async fn owner(&self, path: &str) -> Result<Option<crate::atoms::board::Named>, String> {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Atoms haven't loaded yet, or couldn't start".into());
            }
            let owner = self.owners.lock().unwrap().get(path).map(|name| crate::atoms::board::Named { id: name.to_lowercase(), name: name.clone() });
            let gate = self.owner_gate.lock().unwrap().take();
            if let Some((read, go)) = gate {
                read.send(()).unwrap();
                go.await.unwrap();
            }
            Ok(owner)
        }
        async fn atom_channels(&self) -> Result<Vec<String>, String> {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Atoms haven't loaded yet, or couldn't start".into());
            }
            Ok(self.owners.lock().unwrap().keys().cloned().collect())
        }
        async fn retiring(&self) -> Result<Vec<String>, String> {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Atoms haven't loaded yet, or couldn't start".into());
            }
            Ok(self.retiring.lock().unwrap().iter().cloned().collect())
        }
        async fn retired(&self, path: &str) -> Result<(), String> {
            if self.unloaded.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Atoms haven't loaded yet, or couldn't start".into());
            }
            if self.retire_fails.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("atoms.json: disk full".into());
            }
            self.retiring.lock().unwrap().remove(path);
            Ok(())
        }
    }

    #[test]
    fn an_archive_cut_short_before_its_dependents_is_finished_by_the_sweep() {
        let b = scratch::open();
        b.say("rec-cut", "hi");
        // The archive landed and the server went down before anything else ran.
        b.engine.archive_channel(&b.user(), "rec-cut").unwrap();
        let fake = Fake::using(&["rec-cut"]);
        assert_eq!(block_on(reconcile_view(&b.engine, &fake, "rec-cut"))["state"], "pending");
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!fake.uses("rec-cut"));
        assert_eq!(block_on(reconcile_view(&b.engine, &fake, "rec-cut")), Value::Null);
    }

    #[test]
    fn a_failed_pass_shows_on_the_channel_and_the_sweep_retries_it() {
        let b = scratch::open();
        b.say("rec-fail", "hi");
        let fake = Fake::using(&["rec-fail"]);
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        let out = block_on(archive_with(&b.engine, &fake, &b.user(), "rec-fail")).unwrap();
        assert_eq!(out["reconcile"], json!({ "state": "failed", "detail": "atoms.json: disk full" }));
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(fake.uses("rec-fail"), "still failing");
        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!fake.uses("rec-fail"));
        assert_eq!(block_on(reconcile_view(&b.engine, &fake, "rec-fail")), Value::Null);
    }

    #[test]
    fn a_restore_overtaking_a_pass_leaves_its_dependents_alone() {
        let b = scratch::open();
        b.say("rec-race", "hi");
        let fake = Fake::using(&["rec-race"]);
        let engine = b.engine.clone();
        let me = b.user();
        *fake.midway.lock().unwrap() = Some(Box::new(move || {
            engine.restore_channel(&me, "rec-race").unwrap();
        }));
        let out = block_on(archive_with(&b.engine, &fake, &b.user(), "rec-race")).unwrap();
        assert!(fake.uses("rec-race"), "the write saw the Restore and changed nothing: {out}");
        assert!(!b.engine.lock().archived("rec-race"));
        // A failure kept for that archiving says nothing about the next one.
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        block_on(archive_with(&b.engine, &fake, &b.user(), "rec-race")).unwrap();
        let first = b.engine.lock().archive_generation("rec-race").unwrap();
        b.engine.restore_channel(&b.user(), "rec-race").unwrap();
        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        b.engine.archive_channel(&b.user(), "rec-race").unwrap();
        assert_ne!(b.engine.lock().archive_generation("rec-race"), Some(first));
        assert_eq!(block_on(reconcile_view(&b.engine, &fake, "rec-race"))["state"], "pending", "not the old failure");
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!fake.uses("rec-race"));
    }

    #[test]
    fn restore_waits_for_a_failed_cleanup_and_then_brings_the_channel_back_stopped() {
        let b = scratch::open();
        b.say("rec-restore", "hi");
        let fake = Fake::using(&["rec-restore"]);
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        block_on(archive_with(&b.engine, &fake, &b.user(), "rec-restore")).unwrap();
        let refused = block_on(restore_with(&b.engine, &fake, &b.user(), "rec-restore")).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (409, "cleanup_pending"));
        assert!(refused.message.contains("atoms.json: disk full"), "{}", refused.message);
        assert!(b.engine.lock().archived("rec-restore") && fake.uses("rec-restore"), "nothing comes back with its follows still on");
        assert_eq!(block_on(reconcile_view(&b.engine, &fake, "rec-restore"))["state"], "failed", "and the sweep still owes it");

        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(restore_with(&b.engine, &fake, &b.user(), "rec-restore")).unwrap();
        assert!(!b.engine.lock().archived("rec-restore"));
        assert!(!fake.uses("rec-restore"), "restored with what archiving stopped still stopped, to offer back");
    }

    #[test]
    fn restore_after_a_restart_finishes_the_cleanup_the_archive_never_ran() {
        let b = scratch::open();
        b.say("rec-restart", "hi");
        // The archive landed and the server went down before anything else ran.
        b.engine.archive_channel(&b.user(), "rec-restart").unwrap();
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        let fake = Fake::using(&["rec-restart"]);
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(block_on(restore_with(&reopened, &fake, &b.user(), "rec-restart")).unwrap_err().code, "cleanup_pending");
        assert!(reopened.lock().archived("rec-restart"));
        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(restore_with(&reopened, &fake, &b.user(), "rec-restart")).unwrap();
        assert!(!reopened.lock().archived("rec-restart") && !fake.uses("rec-restart"));
    }

    #[test]
    fn delete_now_waits_for_pending_cleanup() {
        let b = scratch::open();
        b.say("rec-delete", "hi");
        let fake = Fake::using(&["rec-delete"]);
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        block_on(archive_with(&b.engine, &fake, &b.user(), "rec-delete")).unwrap();
        assert_eq!(block_on(delete_with(&b.engine, &fake, &b.user(), "rec-delete")).unwrap_err().code, "cleanup_pending");
        assert!(b.engine.lock().archived("rec-delete"), "the retries still have their archiving to key on");
        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(delete_with(&b.engine, &fake, &b.user(), "rec-delete")).unwrap();
        assert!(!b.engine.lock().channels.contains_key("rec-delete") && !fake.uses("rec-delete"));
    }

    #[test]
    fn after_a_restart_a_due_archive_waits_for_its_stores_to_load() {
        let b = scratch::open();
        b.say("rec-late", "hi");
        // Archived with its follows and routines still on, then the server went down.
        b.engine.archive_channel(&b.user(), "rec-late").unwrap();
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        let fake = Fake::using(&["rec-late"]);
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        for _ in 0..3 {
            assert!(block_on(sweep_with(&reopened, &fake, due)).is_empty(), "an unread store is not an empty one");
        }
        assert!(reopened.lock().archived("rec-late"));
        assert_eq!(block_on(reconcile_view(&reopened, &fake, "rec-late"))["state"], "failed");

        fake.unloaded.store(false, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(block_on(sweep_with(&reopened, &fake, due)), ["rec-late"]);
        assert!(!fake.uses("rec-late"), "stopped first, then gone");
    }

    #[test]
    fn a_store_that_never_loads_keeps_the_archive_and_refuses_restore_and_delete() {
        let b = scratch::open();
        b.say("rec-broken", "hi");
        b.engine.archive_channel(&b.user(), "rec-broken").unwrap();
        let fake = Fake::using(&["rec-broken"]);
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert!(block_on(sweep_with(&b.engine, &fake, due)).is_empty());
        let refused = block_on(restore_with(&b.engine, &fake, &b.user(), "rec-broken")).unwrap_err();
        assert_eq!(refused.code, "cleanup_pending");
        assert!(refused.message.contains("haven't loaded"), "{}", refused.message);
        assert_eq!(block_on(delete_with(&b.engine, &fake, &b.user(), "rec-broken")).unwrap_err().code, "cleanup_pending");
        assert!(b.engine.lock().archived("rec-broken") && fake.uses("rec-broken"));
    }

    #[test]
    fn the_real_stores_unloaded_never_read_as_unused() {
        // Nothing in this test process starts Atoms or automations.
        let b = scratch::open();
        b.say("rec-real", "hi");
        b.engine.archive_channel(&b.user(), "rec-real").unwrap();
        assert!(block_on(Stores.in_use("rec-real")).is_err());
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert!(block_on(sweep_with(&b.engine, &Stores, due)).is_empty());
        assert!(b.engine.lock().archived("rec-real"));
        for refused in [block_on(restore_with(&b.engine, &Stores, &b.user(), "rec-real")), block_on(delete_with(&b.engine, &Stores, &b.user(), "rec-real"))] {
            let refused = refused.unwrap_err();
            assert_eq!(refused.code, "cleanup_pending");
            assert!(refused.message.contains("haven't loaded yet, or couldn't start"), "{}", refused.message);
        }
        assert!(b.engine.lock().archived("rec-real"));
    }

    #[test]
    fn archive_is_refused_while_the_roster_cant_be_read() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = Fake::default();
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        let refused = block_on(archive_public_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (503, "owner_unknown"));
        assert!(!b.engine.lock().archived("atoms/nova"), "an unread roster is not an empty one");
        assert!(block_on(Stores.owner("atoms/nova")).is_err(), "the real roster unloaded says so too");

        fake.unloaded.store(false, std::sync::atomic::Ordering::SeqCst);
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        assert_eq!(block_on(archive_public_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap_err().code, "atom_channel");
    }

    #[test]
    fn a_live_atoms_channel_archived_while_the_roster_was_down_is_never_purged() {
        let b = scratch::open();
        b.say("atoms/vega", "hi");
        // Archived in the window before this check existed, or by any path that skipped it.
        let fake = Fake::default();
        block_on(archive_with(&b.engine, &fake, &b.user(), "atoms/vega")).unwrap();
        // The store recovers and Vega is still there.
        fake.owners.lock().unwrap().insert("atoms/vega".into(), "Vega".into());
        let refused = block_on(delete_with(&b.engine, &fake, &b.user(), "atoms/vega")).unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (409, "atom_channel"));
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert!(block_on(sweep_with(&b.engine, &fake, due)).is_empty());
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(block_on(sweep_with(&b.engine, &fake, due)).is_empty(), "nor while the roster can't say");
        assert_eq!(block_on(delete_with(&b.engine, &fake, &b.user(), "atoms/vega")).unwrap_err().code, "cleanup_pending");
        assert!(b.engine.lock().archived("atoms/vega"), "left archived for the owner to restore");
        fake.unloaded.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(restore_with(&b.engine, &fake, &b.user(), "atoms/vega")).unwrap();
        assert!(!b.engine.lock().archived("atoms/vega"));
    }

    /// Takes `name`'s row off the stand-in roster and answers the channel it held, saving
    /// it as a pending retirement in the same write, as `atoms::remove_atom` does.
    fn take_row(fake: &Fake, name: &str) -> Option<String> {
        let mut owners = fake.owners.lock().unwrap();
        let channel = owners.iter().find(|(_, n)| n.as_str() == name).map(|(c, _)| c.clone())?;
        owners.remove(&channel);
        fake.retiring.lock().unwrap().insert(channel.clone());
        Some(channel)
    }

    /// A deleted Nova's removal has landed and its channel is still live: no new Atom
    /// may take it, and the next sweep archives it and clears the retirement.
    async fn retires_on_the_sweep(engine: &Engine, fake: &Fake) {
        assert!(!engine.lock().archived("atoms/nova"));
        assert_eq!(fake.retiring.lock().unwrap().iter().collect::<Vec<_>>(), ["atoms/nova"]);
        let refused = assign_with(engine, fake, "atoms/nova", own(fake, "atoms/nova", "Nova")).await.unwrap_err();
        assert!(refused.to_string().contains("being archived"), "{refused}");
        assert!(fake.owners.lock().unwrap().is_empty());
        sweep_with(engine, fake, Utc::now()).await;
        assert!(engine.lock().archived("atoms/nova"));
        assert!(fake.retiring.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_deleted_atoms_channel_is_archived_once_board_is_up() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = Fake::default();
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        retire_with(None, &fake, async { Ok(take_row(&fake, "Nova")) }).await.unwrap();
        retires_on_the_sweep(&b.engine, &fake).await;
    }

    #[tokio::test]
    async fn a_deleted_atoms_channel_whose_archive_failed_to_write_is_archived_on_the_sweep() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = Fake::default();
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        b.engine.faults.lock().unwrap().insert("append");
        retire_with(Some(&b.engine), &fake, async { Ok(take_row(&fake, "Nova")) }).await.unwrap();
        b.engine.faults.lock().unwrap().clear();
        retires_on_the_sweep(&b.engine, &fake).await;
    }

    #[tokio::test]
    async fn a_deleted_atoms_channel_is_archived_after_a_restart_between_the_two_writes() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = Fake::default();
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        // The removal and its pending retirement landed; the server stopped before the archive.
        take_row(&fake, "Nova");
        let reopened = Engine::open(&b.dir, owner()).unwrap();
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        sweep_with(&reopened, &fake, Utc::now()).await;
        assert!(!reopened.lock().archived("atoms/nova"), "nothing to go on until Atoms load");
        assert!(assign_with(&reopened, &fake, "atoms/nova", own(&fake, "atoms/nova", "Nova")).await.is_err(), "nor any Atom given it");
        fake.unloaded.store(false, std::sync::atomic::Ordering::SeqCst);
        retires_on_the_sweep(&reopened, &fake).await;
    }

    /// Nova's channel archived for its deletion, with the retirement still pending
    /// because clearing it failed to write.
    fn archived_with_a_stale_retirement(b: &scratch::Scratch) -> Fake {
        b.say("atoms/nova", "hi");
        let fake = Fake::default();
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        fake.retire_fails.store(true, std::sync::atomic::Ordering::SeqCst);
        block_on(retire_with(Some(&b.engine), &fake, async { Ok(take_row(&fake, "Nova")) })).unwrap();
        assert!(b.engine.lock().archived("atoms/nova"));
        assert_eq!(fake.retiring.lock().unwrap().iter().collect::<Vec<_>>(), ["atoms/nova"], "the archive landed, its acknowledgement did not");
        fake
    }

    fn still_pending(refused: BoardError) {
        assert_eq!((refused.status, refused.code.as_str()), (409, "cleanup_pending"));
        assert!(refused.message.contains("disk full"), "{}", refused.message);
    }

    #[test]
    fn a_restore_clears_a_stale_retirement_and_survives_the_next_sweep() {
        let b = scratch::open();
        let fake = archived_with_a_stale_retirement(&b);
        still_pending(block_on(restore_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap_err());
        assert!(b.engine.lock().archived("atoms/nova"), "refused while the retirement can't be cleared");
        fake.retire_fails.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(restore_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap();
        assert!(fake.retiring.lock().unwrap().is_empty());
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!b.engine.lock().archived("atoms/nova"), "the sweep leaves the restored channel live");
    }

    #[test]
    fn a_path_recreated_after_delete_now_is_not_archived_for_the_old_atom() {
        let b = scratch::open();
        let fake = archived_with_a_stale_retirement(&b);
        still_pending(block_on(delete_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap_err());
        assert!(b.engine.lock().archived("atoms/nova"));
        fake.retire_fails.store(false, std::sync::atomic::Ordering::SeqCst);
        block_on(delete_with(&b.engine, &fake, &b.user(), "atoms/nova")).unwrap();
        assert!(fake.retiring.lock().unwrap().is_empty());
        b.say("atoms/nova", "a new channel");
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!b.engine.lock().archived("atoms/nova"), "the new channel is not the deleted Atom's");
    }

    #[test]
    fn a_path_recreated_after_expiry_is_not_archived_for_the_old_atom() {
        let b = scratch::open();
        let fake = archived_with_a_stale_retirement(&b);
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert!(block_on(sweep_with(&b.engine, &fake, due)).is_empty(), "kept past its 30 days while the retirement can't be cleared");
        assert!(b.engine.lock().archived("atoms/nova"));
        fake.retire_fails.store(false, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(block_on(sweep_with(&b.engine, &fake, due)), ["atoms/nova"]);
        assert!(fake.retiring.lock().unwrap().is_empty());
        b.say("atoms/nova", "a new channel");
        block_on(sweep_with(&b.engine, &fake, Utc::now()));
        assert!(!b.engine.lock().archived("atoms/nova"), "the new channel is not the deleted Atom's");
    }

    #[test]
    fn a_deleted_atoms_channel_still_archives_and_expires() {
        let b = scratch::open();
        b.say("atoms/lyra", "hi");
        let fake = Fake::default();
        fake.owners.lock().unwrap().insert("atoms/lyra".into(), "Lyra".into());
        block_on(retire_with(Some(&b.engine), &fake, async { Ok(take_row(&fake, "Lyra")) })).unwrap();
        assert!(b.engine.lock().archived("atoms/lyra"));
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert_eq!(block_on(sweep_with(&b.engine, &fake, due)), ["atoms/lyra"]);
    }

    /// Records `name` as the owner of `path` in the stand-in roster, as provisioning does.
    async fn own(fake: &Fake, path: &str, name: &str) -> anyhow::Result<()> {
        fake.owners.lock().unwrap().insert(path.into(), name.into());
        Ok(())
    }

    #[tokio::test]
    async fn an_atom_assigned_its_channel_while_an_archive_runs_finds_it_archived() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = std::sync::Arc::new(Fake::default());
        let (read_tx, read) = tokio::sync::oneshot::channel();
        let (go, go_rx) = tokio::sync::oneshot::channel();
        *fake.owner_gate.lock().unwrap() = Some((read_tx, go_rx));
        let archiving = tokio::spawn({
            let (engine, fake, me) = (b.engine.clone(), fake.clone(), b.user());
            async move { archive_public_with(&engine, fake.as_ref(), &me, "atoms/nova").await }
        });
        read.await.unwrap();
        // The archive has read the path as nobody's. Provisioning now records Nova on it.
        let assigning = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move { assign_with(&engine, fake.as_ref(), "atoms/nova", own(&fake, "atoms/nova", "Nova")).await }
        });
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(fake.owners.lock().unwrap().is_empty(), "ownership waits for the archive's turn");
        go.send(()).unwrap();
        archiving.await.unwrap().unwrap();
        let refused = assigning.await.unwrap().unwrap_err();
        assert!(refused.to_string().contains("archived on Board"), "{refused}");
        assert!(fake.owners.lock().unwrap().is_empty(), "no live Atom on an archived channel");
        assert!(assign_with(&b.engine, fake.as_ref(), "atoms/gone", own(&fake, "atoms/gone", "Gone")).await.is_err(), "nor on one that isn't there");
    }

    /// The sidebar order as saved, for the move tests.
    fn saved_order(b: &scratch::Scratch) -> Option<Value> {
        std::fs::read(b.dir.join("order.json")).ok().map(|bytes| serde_json::from_slice::<Value>(&bytes).unwrap()["channels"].clone())
    }

    #[tokio::test]
    async fn a_move_refuses_while_atoms_are_unknown_and_reads_ownership_fresh() {
        let b = scratch::open();
        for path in ["alpha", "bravo", "atoms/nova"] {
            b.say(path, "hi");
        }
        let fake = Fake::default();
        fake.unloaded.store(true, std::sync::atomic::Ordering::SeqCst);
        let refused = move_with(&b.engine, &fake, &b.user(), "atoms/nova", None).await.unwrap_err();
        assert_eq!((refused.status, refused.code.as_str()), (503, "owner_unknown"));
        assert_eq!(saved_order(&b), None, "nothing is saved on a guess");

        fake.unloaded.store(false, std::sync::atomic::Ordering::SeqCst);
        assign_with(&b.engine, &fake, "atoms/nova", own(&fake, "atoms/nova", "Nova")).await.unwrap();
        let refused = move_with(&b.engine, &fake, &b.user(), "atoms/nova", Some("alpha")).await.unwrap_err();
        assert_eq!(refused.code, "atom_channel", "assigned just before the move");
        move_with(&b.engine, &fake, &b.user(), "alpha", Some("atoms/nova")).await.unwrap();
        assert_eq!(saved_order(&b), Some(json!(["bravo", "alpha"])), "an Atom's channel is no anchor and never saved");
        let atom = Caller::new(owner(), Some("nova".into()));
        assert_eq!(move_with(&b.engine, &fake, &atom, "bravo", None).await.unwrap_err().status, 403);
    }

    #[tokio::test]
    async fn a_move_queued_behind_an_assignment_finds_the_channel_owned() {
        let b = scratch::open();
        b.say("alpha", "hi");
        b.say("atoms/vega", "hi");
        let fake = std::sync::Arc::new(Fake::default());
        let (started_tx, started) = tokio::sync::oneshot::channel::<()>();
        let (finish, finish_rx) = tokio::sync::oneshot::channel::<()>();
        let assigning = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move {
                assign_with(&engine, fake.as_ref(), "atoms/vega", async {
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    own(&fake, "atoms/vega", "Vega").await
                })
                .await
            }
        });
        started.await.unwrap();
        let moving = tokio::spawn({
            let (engine, fake, me) = (b.engine.clone(), fake.clone(), b.user());
            async move { move_with(&engine, fake.as_ref(), &me, "atoms/vega", Some("alpha")).await }
        });
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert_eq!(saved_order(&b), None, "the move waits for the assignment's turn");
        finish.send(()).unwrap();
        assigning.await.unwrap().unwrap();
        assert_eq!(moving.await.unwrap().unwrap_err().code, "atom_channel");
        assert_eq!(saved_order(&b), None);
    }

    #[tokio::test]
    async fn an_archive_queued_behind_an_assignment_finds_the_channel_owned() {
        let b = scratch::open();
        b.say("atoms/vega", "hi");
        let fake = std::sync::Arc::new(Fake::default());
        let (started_tx, started) = tokio::sync::oneshot::channel::<()>();
        let (finish, finish_rx) = tokio::sync::oneshot::channel::<()>();
        let assigning = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move {
                assign_with(&engine, fake.as_ref(), "atoms/vega", async {
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    own(&fake, "atoms/vega", "Vega").await
                })
                .await
            }
        });
        started.await.unwrap();
        // Provisioning checked the path and is saving Vega on it. The archive comes now.
        let archiving = tokio::spawn({
            let (engine, fake, me) = (b.engine.clone(), fake.clone(), b.user());
            async move { archive_public_with(&engine, fake.as_ref(), &me, "atoms/vega").await }
        });
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(!b.engine.lock().archived("atoms/vega"), "the archive waits for the assignment's turn");
        finish.send(()).unwrap();
        assigning.await.unwrap().unwrap();
        assert_eq!(archiving.await.unwrap().unwrap_err().code, "atom_channel");
        assert!(!b.engine.lock().archived("atoms/vega"));
    }

    #[tokio::test]
    async fn a_removal_queued_behind_a_channel_move_archives_the_channel_the_atom_ended_on() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        b.say("atoms/nova-2", "hi");
        let fake = std::sync::Arc::new(Fake::default());
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        let (started_tx, started) = tokio::sync::oneshot::channel::<()>();
        let (finish, finish_rx) = tokio::sync::oneshot::channel::<()>();
        // Provisioning moves Nova to a new channel, and is saving it.
        let assigning = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move {
                assign_with(&engine, fake.as_ref(), "atoms/nova-2", async {
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    fake.owners.lock().unwrap().remove("atoms/nova");
                    own(&fake, "atoms/nova-2", "Nova").await
                })
                .await
            }
        });
        started.await.unwrap();
        let removing = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move { retire_with(Some(&engine), fake.as_ref(), async { Ok(take_row(&fake, "Nova")) }).await }
        });
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(fake.owners.lock().unwrap().contains_key("atoms/nova"), "the removal waits for the move's turn");
        finish.send(()).unwrap();
        assigning.await.unwrap().unwrap();
        removing.await.unwrap().unwrap();
        assert!(fake.owners.lock().unwrap().is_empty());
        let state = b.engine.lock();
        assert!(state.archived("atoms/nova-2"), "the channel Nova ended on goes with it");
        assert!(!state.archived("atoms/nova"), "the one it had left is not Nova's to take");
    }

    #[tokio::test]
    async fn an_atom_recreated_while_its_namesake_is_removed_gets_no_archived_channel() {
        let b = scratch::open();
        b.say("atoms/nova", "hi");
        let fake = std::sync::Arc::new(Fake::default());
        fake.owners.lock().unwrap().insert("atoms/nova".into(), "Nova".into());
        let (started_tx, started) = tokio::sync::oneshot::channel::<()>();
        let (finish, finish_rx) = tokio::sync::oneshot::channel::<()>();
        // Nova's removal has taken it off the roster and not yet archived its channel.
        let removing = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move {
                retire_with(Some(&engine), fake.as_ref(), async {
                    let channel = take_row(&fake, "Nova");
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    Ok(channel)
                })
                .await
            }
        });
        started.await.unwrap();
        // A new Nova is provisioned onto the path the old one just left.
        let assigning = tokio::spawn({
            let (engine, fake) = (b.engine.clone(), fake.clone());
            async move { assign_with(&engine, fake.as_ref(), "atoms/nova", own(&fake, "atoms/nova", "Nova")).await }
        });
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(fake.owners.lock().unwrap().is_empty(), "the new Nova waits for the removal's turn");
        finish.send(()).unwrap();
        removing.await.unwrap().unwrap();
        assert!(assigning.await.unwrap().unwrap_err().to_string().contains("archived on Board"), "so it tries the next name");
        assert!(b.engine.lock().archived("atoms/nova"), "the old Nova's channel went with it");
        assert!(fake.owners.lock().unwrap().is_empty(), "and no live Atom owns it");
    }

    #[test]
    fn expiry_waits_for_pending_cleanup() {
        let b = scratch::open();
        b.say("rec-expire", "hi");
        let fake = Fake::using(&["rec-expire"]);
        fake.failing.store(true, std::sync::atomic::Ordering::SeqCst);
        block_on(archive_with(&b.engine, &fake, &b.user(), "rec-expire")).unwrap();
        let due = Utc::now() + chrono::Duration::days(ARCHIVE_DAYS + 1);
        assert!(block_on(sweep_with(&b.engine, &fake, due)).is_empty(), "kept past its 30 days while something uses it");
        assert!(b.engine.lock().archived("rec-expire") && fake.uses("rec-expire"));
        fake.failing.store(false, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(block_on(sweep_with(&b.engine, &fake, due)), ["rec-expire"]);
        assert!(!b.engine.lock().channels.contains_key("rec-expire") && !fake.uses("rec-expire"));
    }
}
