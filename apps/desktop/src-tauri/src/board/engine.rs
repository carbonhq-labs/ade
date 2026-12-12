//! Carbon Board's store: an append-only event log folded into channels,
//! threads, messages and tasks. The events, folds and views follow Vercel
//! Board's (Apache-2.0, see THIRD-PARTY-LICENSES.md) closely enough that its
//! own clients read and write here: a message is named by the index of the
//! event that posted it, and a cursor is an event's index, both decimal
//! strings on the wire.
//!
//! Everything lives under `<home>/board/`: `log.jsonl` (the events), and
//! `access.json`, `schemas.json` and `attachments/` beside it. The log is the
//! only copy of what was said; the folded state is rebuilt from it at start.
use super::access::{Access, Can, Grant, Principal, Token};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::{BufRead, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, OnceLock},
    time::Duration,
};
use tokio::sync::watch;

pub const TEXT_MAX: usize = 10_000;
pub const NOTE_MAX: usize = 1_000;
/// Board's limit on one attachment. A file this size is copied from disk, never held in memory.
pub const ATTACHMENT_MAX: u64 = 100 * 1024 * 1024;
/// What the HTTP route takes in its body, as Board's own inline upload does; Board's
/// clients send anything larger through direct uploads, which Carbon Board answers 501.
pub const INLINE_ATTACHMENT_MAX: usize = 4 * 1024 * 1024;
/// Board's limit on attachments per message.
pub const ATTACHMENTS_PER_MESSAGE: usize = 10;
/// The label a Carbon ask card's root carries, valued by its kind (#367). Its
/// thread is the owner's alone: the label is set only when the root is posted,
/// only in a channel nobody else reads, and every read hides the thread from
/// anyone but the owner, so a grant made later never opens the history.
pub const ASK_LABEL: &str = "carbon.ask";
/// The client ID lets already-posted handoff copies keep their identity on replay.
pub(crate) const HANDOFF_POST_PREFIX: &str = "carbon-handoff-";
/// The only reply a secret card's thread takes: a value is provided on
/// Carbon's own card, so anything else written there could be one.
pub const DECLINES: [&str; 6] = ["deny", "no", "n", "reject", "refuse", "cancel"];
const PAGE: u64 = 200;

/// A refusal, as Board words one: an HTTP status and a `code` callers branch on.
#[derive(Clone, Debug, PartialEq)]
pub struct BoardError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl BoardError {
    pub fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        BoardError { status, code: code.to_owned(), message: message.into() }
    }
    pub fn bad(message: impl Into<String>) -> Self {
        Self::new(400, "invalid_request", message)
    }
    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(403, "forbidden", message)
    }
    pub fn not_found(code: &str, message: impl Into<String>) -> Self {
        Self::new(404, code, message)
    }
    pub fn conflict(code: &str, message: impl Into<String>) -> Self {
        Self::new(409, code, message)
    }
    pub(super) fn io(error: impl std::fmt::Display) -> Self {
        Self::new(503, "unavailable", format!("Carbon Board could not write its log: {error}"))
    }
    pub fn body(&self) -> Value {
        json!({ "error": { "code": self.code, "message": self.message } })
    }
}

impl std::fmt::Display for BoardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for BoardError {}

pub type Answer<T = Value> = Result<T, BoardError>;

/// Everyone holding a token who isn't the owner.
fn guests(state: &State) -> Vec<Principal> {
    state.config.tokens.iter().map(|t| t.principal.clone()).filter(|p| !p.owner).collect()
}

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `errors-www`, `www/production`: lowercase segments joined by `/`.
pub fn valid_channel(path: &str) -> bool {
    path.len() <= 2048
        && !path.is_empty()
        && path.split('/').all(|segment| {
            segment.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
                && segment.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        })
}

pub fn valid_label_key(key: &str) -> bool {
    key.len() <= 64
        && key.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.-".contains(c))
}

/// A message's length as Board counts it: UTF-16 code units, like JavaScript's `length`.
pub fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A message or cursor ID as clients send it.
pub fn index_of(value: &str) -> Option<u64> {
    (value == "0" || (!value.starts_with('0') && value.len() <= 16 && value.bytes().all(|b| b.is_ascii_digit())))
        .then(|| value.parse().ok())
        .flatten()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Record {
    pub index: u64,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub payload: Value,
    /// A post's client ID, as `<actor>\n<id>`, so a retried post lands once. On a task
    /// event, the settlement it carried out, so a retried settlement lands once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// On every record of a write of more than one, the index of that write's last
    /// record, so a reopen keeps the write whole or drops it. Logs from before it have
    /// none, and each record stands alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Claim {
    pub actor: String,
    pub until: String,
    /// The SHA-256 of the claim's secret, hex.
    pub token: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Task {
    pub state: String,
    pub owner: String,
    pub by: String,
    pub created_at: String,
    pub for_: Option<String>,
    pub needs: Vec<u64>,
    pub epoch: u64,
    pub claim: Option<Claim>,
    pub blocked: Option<(Option<String>, String)>,
    pub result: Option<String>,
    pub reason: Option<String>,
}

impl Task {
    pub fn finished(&self) -> bool {
        matches!(self.state.as_str(), "completed" | "failed" | "canceled")
    }

    /// Whether a claim's lease ran out, so the task is claimable again.
    pub fn lapsed(&self) -> bool {
        self.state == "claimed" && self.claim.as_ref().is_some_and(|c| c.until.as_str() <= now().as_str())
    }

    fn view(&self) -> Value {
        json!({
            "state": self.state,
            "owner": self.owner,
            "by": self.by,
            "for": self.for_,
            "needs": self.needs.iter().map(u64::to_string).collect::<Vec<_>>(),
            "epoch": self.epoch,
            "claim": self.claim.as_ref().map(|c| json!({ "actor": c.actor, "until": c.until })),
            "blocked": self.blocked.as_ref().map(|(kind, reason)| json!({ "kind": kind, "reason": reason })),
            "result": self.result,
            "reason": self.reason,
        })
    }
}

#[derive(Clone, Debug)]
pub struct Message {
    pub id: u64,
    pub channel: String,
    pub text: String,
    pub re: Option<u64>,
    pub reply_to: Option<u64>,
    pub thread: String,
    pub labels: BTreeMap<String, String>,
    pub reactions: BTreeMap<String, Vec<String>>,
    pub by: Value,
    pub no_sync: bool,
    pub created_at: String,
    pub edited_at: Option<String>,
    pub deleted: bool,
    pub settled: bool,
    pub(super) handoff_copy: bool,
    pub attachments: Vec<Value>,
    pub task: Option<Task>,
    pub version: u64,
    pub revision: u64,
}

impl Message {
    pub fn actor(&self) -> &str {
        self.by["actor"].as_str().unwrap_or_default()
    }
    pub fn principal(&self) -> &str {
        self.by["principal"].as_str().unwrap_or_default()
    }
    pub fn root(&self) -> u64 {
        self.re.unwrap_or(self.id)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Channel {
    pub path: String,
    /// The index of the event that last made, archived or restored it. A sidebar order saved
    /// before then no longer places it, so it lands last (`order.rs`).
    pub since: u64,
    /// The index of its last restore, or 0. Before any saved order, a restored channel
    /// still lands last.
    pub restored: u64,
    pub last_index: u64,
    pub messages: u64,
    pub threads: u64,
    /// The principal whose event made it: a `channel.created`, or the first post in it.
    pub by: String,
    /// Every principal that has posted in it.
    pub authors: std::collections::BTreeSet<String>,
    /// Set while it sits in Archived: read-only, out of every list, and removed for good at `purge_at`.
    pub archived: Option<Archived>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Archived {
    pub at: String,
    pub by: Value,
    pub purge_at: String,
    /// The index of its `channel.archived`: which archiving this is, so work done for
    /// one never lands after a Restore or on a later archiving.
    pub generation: u64,
}

#[derive(Clone, Debug)]
pub struct Actor {
    pub id: String,
    pub kind: String,
    pub handle: String,
    pub name: String,
    pub via: Option<Value>,
    pub avatar: Option<String>,
}

impl Actor {
    fn view(&self) -> Value {
        let mut v = json!({ "kind": self.kind, "handle": self.handle, "name": self.name, "avatar": self.avatar, "verified": true });
        if let Some(via) = &self.via {
            v["via"] = via.clone();
        }
        v
    }
}

/// Who is calling: a principal, writing as itself or as one of its profiles (`--as carbon`).
#[derive(Clone, Debug)]
pub struct Caller {
    pub principal: Principal,
    pub profile: Option<String>,
    /// The profile's picture, from `x-board-profile`'s `avatar` parameter.
    pub avatar: Option<String>,
    /// `x-board-can`: what a proxy holding the credential lets this caller do. It only narrows.
    pub can: Option<BTreeMap<String, Can>>,
}

impl Caller {
    pub fn new(principal: Principal, profile: Option<String>) -> Self {
        Caller { principal, profile, avatar: None, can: None }
    }

    pub fn actor_id(&self) -> String {
        match &self.profile {
            Some(p) => format!("{}+{p}", self.principal.id),
            None => self.principal.id.clone(),
        }
    }
    pub fn handle(&self) -> String {
        match &self.profile {
            Some(p) => format!("{}/{p}", self.principal.handle),
            None => self.principal.handle.clone(),
        }
    }
    pub fn author(&self) -> Value {
        json!({ "actor": self.actor_id(), "principal": self.principal.id, "profile": self.profile })
    }
    pub(super) fn actor(&self) -> Actor {
        match &self.profile {
            Some(p) => Actor {
                id: self.actor_id(),
                kind: "agent".into(),
                handle: self.handle(),
                name: p.clone(),
                via: Some(json!({ "name": self.principal.handle, "environment": null })),
                avatar: self.avatar.clone(),
            },
            None => Actor { id: self.actor_id(), kind: "person".into(), handle: self.principal.handle.clone(), name: self.principal.name.clone(), via: None, avatar: None },
        }
    }
}

/// What the owner keeps beside the log: grants, guest tokens and registered schemas.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct Config {
    #[serde(default)]
    pub grants: Vec<Grant>,
    #[serde(default)]
    pub next_grant: u64,
    #[serde(default)]
    pub tokens: Vec<Token>,
    #[serde(default)]
    pub schemas: Vec<Value>,
}

pub(super) struct State {
    pub records: Vec<Record>,
    pub messages: HashMap<u64, Message>,
    pub replies: HashMap<u64, Vec<u64>>,
    pub channels: BTreeMap<String, Channel>,
    pub actors: BTreeMap<String, Actor>,
    pub keys: HashMap<String, u64>,
    /// Settlements Carbon made, by `<actor>\n<id>`, to the record of the outcome each applied.
    pub settlements: HashMap<String, u64>,
    /// Each message's own events, by index, so the feed can show it as it stood at any of them.
    pub history: HashMap<u64, Vec<u64>>,
    /// Batches of tasks by `<actor>\n<id>`: what was asked, and the roots made, in order.
    pub batches: HashMap<String, (String, Vec<u64>)>,
    /// Each `channel.deleted`: the channel and the event's index. Its messages are those
    /// older than the index, so a channel made again under the same path keeps its own.
    pub deletions: Vec<(String, u64)>,
    pub config: Config,
    pub(super) file: Option<std::fs::File>,
    /// The log was replaced by rename and the directory not yet synced, so the next
    /// append syncs it first: a crash could otherwise bring back the old log without
    /// the writes acknowledged on the new one.
    pub(super) unsynced_rename: bool,
}

/// Carbon Board, one per server.
pub struct Engine {
    #[cfg(windows)]
    _storage: Vec<crate::atoms::windows_fs::Directory>,
    pub(super) dir: PathBuf,
    pub(super) state: Mutex<State>,
    head: watch::Sender<u64>,
    pub(super) sink: OnceLock<crate::sink::Sink>,
    pub owner: Principal,
    /// The owner's name and photo, saved beside the log (see `profile.rs`).
    pub(super) profile: Mutex<super::profile::Stored>,
    /// The last pass that failed to stop what uses an archived channel, by channel, with
    /// the archiving it was for. Derived: the sweep redoes whatever still uses an
    /// archived channel, so nothing here needs to survive a restart.
    pub(super) reconcile_failures: std::sync::Mutex<std::collections::BTreeMap<String, (u64, String)>>,
    /// I/O steps a test makes fail, by name (see [`Engine::fault`]).
    #[cfg(test)]
    pub(crate) faults: Mutex<std::collections::HashSet<&'static str>>,
}

fn str_of(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}

fn id_of(v: &Value, key: &str) -> Option<u64> {
    v[key].as_u64()
}

impl State {
    pub fn head(&self) -> u64 {
        self.records.len() as u64
    }

    /// Applies one event. Each lands only from the states it can leave, as Board's folds do,
    /// so an event written against a message that moved on changes nothing.
    fn fold(&mut self, record: &Record) {
        let p = &record.payload;
        let index = record.index;
        match record.kind.as_str() {
            "message.posted" => {
                let message = posted_message(record);
                let channel = self.channels.entry(message.channel.clone()).or_insert_with(|| Channel { path: message.channel.clone(), since: index, by: message.principal().to_owned(), ..Default::default() });
                channel.authors.insert(message.principal().to_owned());
                channel.last_index = index;
                channel.messages += 1;
                match message.re {
                    Some(root) => self.replies.entry(root).or_default().push(index),
                    None => channel.threads += 1,
                }
                if let Some(key) = &record.key {
                    self.keys.insert(key.clone(), index);
                }
                self.history.entry(index).or_default().push(index);
                if let (Some(key), Some(asked)) = (p["batch"]["key"].as_str(), p["batch"]["request"].as_str()) {
                    self.batches.entry(key.to_owned()).or_insert_with(|| (asked.to_owned(), vec![])).1.push(index);
                }
                self.messages.insert(index, message);
            }
            "channel.created" => {
                let path = str_of(p, "channel");
                let by = p["by"]["principal"].as_str().unwrap_or_default().to_owned();
                self.channels.entry(path.clone()).or_insert(Channel { path, since: index, by, ..Default::default() });
            }
            "channel.archived" => {
                if let Some(c) = self.channels.get_mut(p["channel"].as_str().unwrap_or_default()) {
                    c.archived = Some(Archived { at: record.created_at.clone(), by: p["by"].clone(), purge_at: str_of(p, "purgeAt"), generation: index });
                    c.since = index;
                }
            }
            "channel.restored" => {
                if let Some(c) = self.channels.get_mut(p["channel"].as_str().unwrap_or_default()) {
                    c.archived = None;
                    c.since = index;
                    c.restored = index;
                }
            }
            "channel.deleted" => {
                let path = str_of(p, "channel");
                self.channels.remove(&path);
                // Until its records are stubbed, nothing it held reads back.
                self.messages.values_mut().filter(|m| m.channel == path && m.id < index).for_each(|m| m.deleted = true);
                self.deletions.push((path, index));
            }
            "actor.seen" => {
                let id = str_of(p, "actor");
                let actor = Actor { id: id.clone(), kind: str_of(p, "kind"), handle: str_of(p, "handle"), name: str_of(p, "name"), via: p.get("via").cloned(), avatar: p["avatar"].as_str().map(str::to_owned) };
                self.actors.insert(id, actor);
            }
            _ => {
                let id = id_of(p, "id").filter(|id| self.messages.contains_key(id));
                if let Some(id) = id {
                    self.history.entry(id).or_default().push(index);
                    let m = self.messages.get_mut(&id).unwrap();
                    step(m, record);
                    if let (Some(key), true) = (&record.key, m.version == index && record.kind.starts_with("task.")) {
                        self.settlements.insert(key.clone(), index);
                    }
                }
            }
        }
    }

    /// Message `id` as it stood once event `through` had landed, folded again from its own events.
    pub fn message_as_of(&self, id: u64, through: u64) -> Option<Message> {
        let mut events = self.history.get(&id)?.iter().take_while(|i| **i <= through);
        let mut m = posted_message(self.records.get((*events.next()? - 1) as usize)?);
        for i in events {
            step(&mut m, &self.records[(*i - 1) as usize]);
        }
        Some(m)
    }

    pub fn actor_view(&self, id: &str) -> Value {
        self.actors.get(id).map(Actor::view).unwrap_or(Value::Null)
    }

    pub fn view(&self, m: &Message) -> Value {
        let blocks: Vec<Value> = super::blocks::find(&m.text)
            .into_iter()
            .filter_map(|b| b.data.ok().map(|data| json!({ "schema": b.name, "version": b.version, "data": data })))
            .collect();
        let mut v = json!({
            "id": m.id.to_string(),
            "channel": m.channel,
            "text": m.text,
            "re": m.re.map(|r| r.to_string()),
            "replyTo": m.reply_to.map(|r| r.to_string()),
            "thread": m.thread,
            "labels": m.labels,
            "reactions": m.reactions,
            "by": m.by,
            "noSync": m.no_sync,
            "origin": null,
            "from": null,
            "createdAt": m.created_at,
            "editedAt": m.edited_at,
            "deleted": m.deleted,
            "settled": m.settled,
            "undelivered": {},
            "attachments": m.attachments,
            "links": [],
            "version": m.version,
            "revision": m.revision,
            "author": self.actor_view(m.actor()),
            "blocks": blocks,
        });
        if let Some(task) = &m.task {
            v["task"] = task.view();
        }
        v
    }

    /// A thread at a glance: its root, how many live replies, and the newest.
    pub fn summary(&self, root: &Message) -> Value {
        let live: Vec<&Message> = self.replies_of(root.id).into_iter().filter(|m| !m.deleted).collect();
        json!({ "message": self.view(root), "replies": live.len(), "last": live.last().map(|m| self.view(m)) })
    }

    pub fn replies_of(&self, root: u64) -> Vec<&Message> {
        self.replies.get(&root).into_iter().flatten().filter_map(|id| self.messages.get(id)).collect()
    }

    /// The index of a thread's newest message: what orders threads by activity.
    pub fn activity(&self, root: u64) -> u64 {
        self.replies.get(&root).and_then(|r| r.last().copied()).unwrap_or(root)
    }

    /// Whether `channel` sits in Archived: readable, but out of lists and closed to writes.
    /// Which archiving `channel` sits in, if it is archived.
    pub fn archive_generation(&self, channel: &str) -> Option<u64> {
        self.channels.get(channel).and_then(|c| c.archived.as_ref()).map(|a| a.generation)
    }

    /// Every archived channel with its archiving.
    pub fn archived_channels(&self) -> Vec<(String, u64)> {
        self.channels.values().filter_map(|c| c.archived.as_ref().map(|a| (c.path.clone(), a.generation))).collect()
    }

    pub fn archived(&self, channel: &str) -> bool {
        self.channels.get(channel).is_some_and(|c| c.archived.is_some())
    }

    /// Whether `m` sits in an ask card's thread, which only the owner reads.
    pub fn owner_only(&self, m: &Message) -> bool {
        let root = if m.re.is_none() { Some(m) } else { self.messages.get(&m.root()) };
        root.is_some_and(|r| r.labels.contains_key(ASK_LABEL))
    }

    /// Whether `caller` may read `m`: its channel, and an ask thread only as the owner.
    pub fn sees(&self, caller: &Caller, m: &Message) -> bool {
        !self.removing(m) && self.caller_access(caller).can("read", &m.channel) && (caller.principal.owner || !self.owner_only(m))
    }

    /// `m` belongs to a deleted channel whose records are still being removed.
    pub fn removing(&self, m: &Message) -> bool {
        self.deletions.iter().any(|(path, at)| m.channel == *path && m.id < *at)
    }

    /// Who besides the owner reads `channel`.
    pub fn readers(&self, channel: &str) -> Vec<String> {
        let guests: Vec<Principal> = self.config.tokens.iter().map(|t| t.principal.clone()).filter(|p| !p.owner).collect();
        super::access::readers(channel, &self.config.grants, &guests)
    }

    pub fn access(&self, principal: &Principal) -> Access {
        Access::of(principal, &self.config.grants)
    }

    /// What `caller` may do: its principal's access, narrowed by its `x-board-can`.
    pub fn caller_access(&self, caller: &Caller) -> Access {
        let access = self.access(&caller.principal);
        match &caller.can {
            Some(can) => access.narrowed(can),
            None => access,
        }
    }
}

/// The message a `message.posted` record starts.
fn posted_message(record: &Record) -> Message {
    let (p, index) = (&record.payload, record.index);
    Message {
        id: index,
        channel: str_of(p, "channel"),
        text: str_of(p, "text"),
        re: id_of(p, "re"),
        reply_to: id_of(p, "replyTo"),
        thread: str_of(p, "thread"),
        labels: serde_json::from_value(p["labels"].clone()).unwrap_or_default(),
        reactions: BTreeMap::new(),
        by: p["by"].clone(),
        no_sync: p["noSync"].as_bool().unwrap_or(false),
        created_at: record.created_at.clone(),
        edited_at: None,
        deleted: false,
        settled: false,
        handoff_copy: p["by"]["profile"].is_string()
            && record.key
                .as_deref()
                .and_then(|key| key.split_once('\n'))
                .is_some_and(|(_, id)| id.starts_with(HANDOFF_POST_PREFIX)),
        attachments: p["attachments"].as_array().cloned().unwrap_or_default(),
        task: None,
        version: index,
        revision: index,
    }
}

/// One later event on a message, moving its version, and its revision on an edit or delete.
fn step(m: &mut Message, record: &Record) {
    if fold_message(m, &record.kind, &record.payload, &record.created_at) {
        m.version = record.index;
        if matches!(record.kind.as_str(), "message.edited" | "message.deleted") {
            m.revision = record.index;
        }
    }
}

/// Applies a change to one message, answering whether it changed anything.
fn fold_message(m: &mut Message, kind: &str, p: &Value, at: &str) -> bool {
    if kind.starts_with("task.") {
        return fold_task(m, kind, p, at);
    }
    if matches!(kind, "thread.settled" | "thread.unsettled") {
        let settled = kind == "thread.settled";
        if m.re.is_some() || m.settled == settled {
            return false;
        }
        m.settled = settled;
        return true;
    }
    if m.deleted {
        return false;
    }
    match kind {
        "message.edited" => {
            m.text = str_of(p, "text");
            m.edited_at = Some(at.to_owned());
        }
        "message.deleted" => {
            m.deleted = true;
            m.text.clear();
            m.reactions.clear();
            m.labels.clear();
            m.attachments.clear();
        }
        "reaction.added" => {
            let (emoji, actor) = (str_of(p, "emoji"), str_of(&p["by"], "actor"));
            let list = m.reactions.entry(emoji).or_default();
            if list.contains(&actor) {
                return false;
            }
            list.push(actor);
        }
        "reaction.removed" => {
            let (emoji, actor) = (str_of(p, "emoji"), str_of(&p["by"], "actor"));
            let Some(list) = m.reactions.get_mut(&emoji) else { return false };
            if !list.contains(&actor) {
                return false;
            }
            list.retain(|a| *a != actor);
            if list.is_empty() {
                m.reactions.remove(&emoji);
            }
        }
        "labels.changed" => {
            for (k, v) in p["set"].as_object().into_iter().flatten() {
                m.labels.insert(k.clone(), v.as_str().unwrap_or_default().to_owned());
            }
            for k in p["unset"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                m.labels.remove(k);
            }
        }
        _ => return false,
    }
    true
}

fn fold_task(m: &mut Message, kind: &str, p: &Value, at: &str) -> bool {
    if kind == "task.created" {
        if m.deleted || m.re.is_some() || m.task.is_some() {
            return false;
        }
        let needs: Vec<u64> = p["needs"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
        m.task = Some(Task {
            state: if needs.is_empty() { "ready" } else { "waiting" }.into(),
            owner: str_of(&p["by"], "principal"),
            by: str_of(&p["by"], "actor"),
            created_at: at.to_owned(),
            for_: p["for"].as_str().map(str::to_owned),
            needs,
            epoch: 0,
            claim: None,
            blocked: None,
            result: None,
            reason: None,
        });
    } else {
        let Some(task) = m.task.as_mut() else { return false };
        let epoch = p["epoch"].as_u64().unwrap_or(0);
        let holds = task.state == "claimed" && task.epoch == epoch;
        match kind {
            "task.assigned" => {
                let to = p["for"].as_str().map(str::to_owned);
                if task.for_ == to {
                    return false;
                }
                task.for_ = to;
            }
            "task.needs_changed" => {
                if !matches!(task.state.as_str(), "waiting" | "ready" | "blocked") {
                    return false;
                }
                task.needs = p["needs"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
                if task.state != "blocked" {
                    task.state = if task.needs.is_empty() { "ready" } else { "waiting" }.into();
                }
            }
            "task.ready" if task.state == "waiting" => task.state = "ready".into(),
            "task.claimed" => {
                if task.state != "ready" || epoch != task.epoch + 1 {
                    return false;
                }
                task.state = "claimed".into();
                task.epoch = epoch;
                task.claim = Some(Claim { actor: str_of(&p["by"], "actor"), until: str_of(p, "until"), token: str_of(p, "token") });
            }
            "task.renewed" if holds => task.claim.as_mut().unwrap().until = str_of(p, "until"),
            "task.released" | "task.expired" if holds => {
                task.state = "ready".into();
                task.claim = None;
            }
            "task.completed" if holds => {
                task.state = "completed".into();
                task.claim = None;
                task.result = p["result"].as_str().map(str::to_owned);
            }
            "task.failed" if holds => {
                task.state = "failed".into();
                task.claim = None;
                task.reason = p["reason"].as_str().map(str::to_owned);
            }
            "task.blocked" if matches!(task.state.as_str(), "waiting" | "ready" | "claimed") => {
                task.state = "blocked".into();
                task.claim = None;
                task.blocked = Some((p["kind"].as_str().map(str::to_owned), str_of(p, "reason")));
            }
            "task.unblocked" if task.state == "blocked" => {
                task.state = if task.needs.is_empty() { "ready" } else { "waiting" }.into();
                task.blocked = None;
            }
            "task.canceled" if task.state != "completed" && task.state != "canceled" => {
                task.state = "canceled".into();
                task.claim = None;
                task.blocked = None;
                task.reason = p["reason"].as_str().map(str::to_owned);
            }
            "task.reopened" if task.state == "failed" => {
                task.state = "ready".into();
                task.reason = None;
            }
            _ => return false,
        }
    }
    if !m.deleted {
        let state = m.task.as_ref().unwrap().state.clone();
        m.labels.insert("board.task".into(), state);
    }
    true
}

/// An event's payload as clients see it: message IDs as strings, and never a claim's token.
fn payload_view(p: &Value) -> Value {
    let mut shown = p.clone();
    if let Some(map) = shown.as_object_mut() {
        map.remove("token");
        for key in ["id", "re", "replyTo"] {
            if let Some(n) = map.get(key).and_then(Value::as_u64) {
                map.insert(key.into(), json!(n.to_string()));
            }
        }
        if let Some(needs) = map.get("needs").and_then(Value::as_array).cloned() {
            map.insert("needs".into(), json!(needs.iter().filter_map(Value::as_u64).map(|n| n.to_string()).collect::<Vec<_>>()));
        }
    }
    shown
}

/// The message an event concerns, if any: a post is its own.
fn concerns(record: &Record) -> Option<u64> {
    match record.kind.as_str() {
        "message.posted" => Some(record.index),
        "channel.created" | "actor.seen" => None,
        _ => record.payload["id"].as_u64(),
    }
}

/// What a read or a tail narrows to, as Board's `Filters` take them.
#[derive(Clone, Debug, Default)]
pub struct Filters {
    pub channel: Option<String>,
    pub re: Option<String>,
    pub by: Option<String>,
    pub mentions: Option<String>,
    /// `key`, or `key=a|b`.
    pub label: Vec<String>,
    pub from: Option<String>,
    pub text: Option<String>,
}

impl Filters {
    fn criteria(&self) -> bool {
        self.channel.is_some() || self.re.is_some() || self.by.is_some() || self.mentions.is_some() || !self.label.is_empty() || self.from.is_some() || self.text.is_some()
    }
}

/// Filters compiled against who is asking and the actors known now.
pub(super) struct Matcher<'a> {
    filters: &'a Filters,
    access: Access,
    me: &'a Caller,
    owner: &'a Principal,
    /// A read of one channel's history, which still finds that channel archived.
    history: bool,
}

impl<'a> Matcher<'a> {
    pub fn new(filters: &'a Filters, me: &'a Caller, owner: &'a Principal, state: &State) -> Self {
        Matcher { filters, access: state.caller_access(me), me, owner, history: false }
    }

    /// The same, reading one channel's history: a filter naming exactly one channel and
    /// searching nothing. Search and follows never reach Archived; this alone does.
    pub fn history(filters: &'a Filters, me: &'a Caller, owner: &'a Principal, state: &State) -> Self {
        let f = filters;
        let one = f.channel.as_deref().is_some_and(|c| !c.ends_with('/'));
        let searching = f.text.is_some() || f.by.is_some() || f.mentions.is_some() || !f.label.is_empty() || f.from.is_some();
        Matcher { history: one && !searching, ..Self::new(filters, me, owner, state) }
    }

    /// The handle behind a mentioned actor id. The owner counts before they have an
    /// actor row, since a mention of them is settled to their id on a fresh board too.
    fn handle_of(&self, state: &State, id: &str) -> Option<String> {
        match state.actors.get(id) {
            Some(a) => Some(a.handle.to_lowercase()),
            None => id.eq_ignore_ascii_case(&self.owner.id).then(|| self.owner.handle.to_lowercase()),
        }
    }

    pub fn readable(&self, channel: &str) -> bool {
        self.access.can("read", channel)
    }

    /// [`State::sees`] with the access already worked out.
    pub fn sees(&self, m: &Message, state: &State) -> bool {
        !state.removing(m) && self.readable(&m.channel) && (self.me.principal.owner || !state.owner_only(m))
    }

    pub fn matches(&self, m: &Message, state: &State) -> bool {
        let f = self.filters;
        if !self.sees(m, state) {
            return false;
        }
        if state.archived(&m.channel) && !self.history {
            return false;
        }
        if let Some(c) = &f.channel {
            match c.strip_suffix('/') {
                Some(tree) => {
                    if m.channel != tree && !m.channel.starts_with(&format!("{tree}/")) {
                        return false;
                    }
                }
                None if m.channel != *c => return false,
                None => {}
            }
        }
        if let Some(re) = &f.re {
            let re = index_of(re).unwrap_or(u64::MAX);
            if m.id != re && m.re != Some(re) {
                return false;
            }
        }
        if let Some(by) = &f.by {
            let by = by.trim_start_matches('@');
            let ok = if by == "me" {
                m.actor() == self.me.actor_id()
            } else {
                state.actors.values().filter(|a| a.id == by || a.handle.eq_ignore_ascii_case(by)).any(|a| {
                    a.id == m.actor() || (a.kind == "person" && a.id == m.principal())
                })
            };
            if !ok {
                return false;
            }
        }
        if let Some(who) = &f.mentions {
            let said = super::blocks::mentions(&m.text);
            let who = who.trim_start_matches('@').to_lowercase();
            // A handle one actor holds is stored as `@[actor-id]`, so a handle also matches its actors' ids.
            let hit = if who == "me" {
                said.iter().any(|t| *t == self.me.actor_id().to_lowercase() || *t == self.me.handle().to_lowercase())
            } else {
                let held = |h: &str| h == who || h.starts_with(&format!("{who}/"));
                said.iter().any(|t| held(t) || self.handle_of(state, t).is_some_and(|h| held(&h)))
            };
            if !hit {
                return false;
            }
        }
        if f.from.as_deref().is_some_and(|from| from != "board") {
            return false;
        }
        if let Some(text) = &f.text {
            if !m.text.to_lowercase().contains(&text.to_lowercase()) {
                return false;
            }
        }
        let root = m.re.and_then(|r| state.messages.get(&r));
        f.label.iter().all(|filter| {
            let (key, values) = match filter.split_once('=') {
                Some((k, v)) => (k, Some(v.split('|').collect::<Vec<_>>())),
                None => (filter.as_str(), None),
            };
            let has = |labels: &BTreeMap<String, String>| labels.get(key).is_some_and(|v| values.as_ref().is_none_or(|vs| vs.contains(&v.as_str())));
            has(&m.labels) || root.is_some_and(|r| has(&r.labels))
        })
    }
}

/// What a purge leaves in a removed record's place, keeping every later index where it was.
pub(super) const REMOVED: &str = "record.removed";
const HIDDEN: [&str; 3] = ["actor.seen", "task.renewed", REMOVED];

impl Engine {
    /// Opens the board in `dir`, replaying its log. A torn last line, left by a crash
    /// mid-write, is cut off so the next append starts on a clean line.
    pub fn open(dir: &Path, owner: Principal) -> anyhow::Result<Self> {
        #[cfg(windows)]
        let storage = {
            let root = crate::atoms::windows_fs::Directory::private(dir)?;
            let attachments = root.child("attachments", true)?;
            attachments.restrict()?;
            vec![root, attachments]
        };
        #[cfg(not(windows))]
        std::fs::create_dir_all(dir.join("attachments"))?;
        restrict(dir);
        let path = dir.join("log.jsonl");
        let mut records: Vec<Record> = vec![];
        let mut lens = vec![];
        let existing = match open_file(&path, std::fs::OpenOptions::new().read(true)) {
            Ok(file) => Some(file),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        if let Some(file) = existing {
            let mut reader = std::io::BufReader::new(file);
            let mut line = Vec::new();
            loop {
                line.clear();
                // Bytes, not a String: a line torn inside a character is not UTF-8, and is
                // the torn tail to cut rather than a reason the board cannot open.
                let n = reader.read_until(b'\n', &mut line)?;
                if n == 0 || line.last() != Some(&b'\n') {
                    break;
                }
                let record: Record = match serde_json::from_slice(&line[..n - 1]) {
                    Ok(r) => r,
                    Err(_) => break,
                };
                if record.index != records.len() as u64 + 1 {
                    break;
                }
                lens.push(n as u64);
                records.push(record);
            }
        }
        // A crash can leave a write's first records on disk without the rest.
        if let Some(torn) = records.last().and_then(|r| r.last.filter(|&last| last > r.index)) {
            while records.last().is_some_and(|r| r.last == Some(torn)) {
                records.pop();
                lens.pop();
            }
        }
        let good_len: u64 = lens.iter().sum();
        let file = open_file(&path, std::fs::OpenOptions::new().create(true).append(true))?;
        if file.metadata()?.len() != good_len {
            file.set_len(good_len)?;
        }
        let config: Config = std::fs::read(dir.join("access.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let state = Self::refold(records, config, Some(file));
        let (head, _) = watch::channel(state.head());
        let engine = Engine {
            #[cfg(windows)]
            _storage: storage,
            dir: dir.to_owned(),
            state: Mutex::new(state),
            head,
            owner,
            profile: Mutex::new(super::profile::Stored::load(dir)),
            sink: OnceLock::new(),
            reconcile_failures: std::sync::Mutex::default(),
            #[cfg(test)]
            faults: Mutex::default(),
        };
        // A deletion the server went down in the middle of is finished before anyone
        // reads. One that fails again stays pending, and the sweep retries it.
        if let Err(e) = engine.finish_deletions(&mut engine.lock()) {
            eprintln!("[board] finishing a channel deletion: {}", e.message);
        }
        Ok(engine)
    }

    /// The folded state of `records`, keeping `config` and the open log.
    pub(super) fn refold(records: Vec<Record>, config: Config, file: Option<std::fs::File>) -> State {
        let mut state = State {
            records: Vec::with_capacity(records.len()),
            messages: HashMap::new(),
            replies: HashMap::new(),
            history: HashMap::new(),
            batches: HashMap::new(),
            channels: BTreeMap::new(),
            actors: BTreeMap::new(),
            keys: HashMap::new(),
            settlements: HashMap::new(),
            deletions: vec![],
            config,
            file,
            unsynced_rename: false,
        };
        for record in records {
            state.fold(&record);
            state.records.push(record);
        }
        state
    }

    /// Makes every write fail as a full disk would, or lets them through again.
    #[cfg(test)]
    pub(crate) fn fail_writes(&self, fail: bool) {
        let mut state = self.lock();
        state.file = if fail {
            None
        } else {
            Some(std::fs::OpenOptions::new().append(true).open(self.dir.join("log.jsonl")).unwrap())
        };
    }

    /// Makes the directory entry of a renamed log durable.
    pub(super) fn sync_dir(&self) -> std::io::Result<()> {
        self.fault("dir_sync")?;
        #[cfg(windows)]
        return Ok(());
        #[cfg(not(windows))]
        std::fs::File::open(&self.dir)?.sync_all()
    }

    /// Fails as the named I/O step would, when a test asked for it; nothing otherwise.
    pub(super) fn fault(&self, _step: &'static str) -> std::io::Result<()> {
        #[cfg(test)]
        if self.faults.lock().unwrap().contains(_step) {
            return Err(std::io::Error::other(format!("injected {_step} failure")));
        }
        Ok(())
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Appends events in one write, folds them, and wakes every waiting reader.
    /// Answers the index of the first.
    pub(super) fn append(&self, state: &mut State, events: Vec<(String, Value, Option<String>)>) -> Answer<u64> {
        let first = state.head() + 1;
        let at = now();
        let mut records: Vec<Record> = events
            .into_iter()
            .enumerate()
            .map(|(i, (kind, payload, key))| Record { index: first + i as u64, kind, created_at: at.clone(), payload, key, last: None })
            .collect();
        if records.len() > 1 {
            let last = first + records.len() as u64 - 1;
            records.iter_mut().for_each(|r| r.last = Some(last));
        }
        let mut bytes = Vec::new();
        for r in &records {
            serde_json::to_writer(&mut bytes, r).map_err(BoardError::io)?;
            bytes.push(b'\n');
        }
        if state.unsynced_rename {
            self.sync_dir().map_err(BoardError::io)?;
            state.unsynced_rename = false;
        }
        let file = state.file.as_mut().ok_or_else(|| BoardError::io("closed"))?;
        let before = file.metadata().map_err(BoardError::io)?.len();
        if let Err(error) = self.fault("append").and_then(|()| file.write_all(&bytes)).and_then(|()| file.sync_data()) {
            // Whatever part landed would sit under the next write, so take it back.
            let _ = file.set_len(before);
            return Err(BoardError::io(error));
        }
        let mut channels = BTreeSet::new();
        for r in records {
            if let Some(channel) = r.payload["channel"].as_str().or_else(|| {
                id_of(&r.payload, "id").and_then(|id| state.messages.get(&id)).map(|m| m.channel.as_str())
            }) {
                channels.insert(channel.to_owned());
            }
            state.fold(&r);
            state.records.push(r);
        }
        self.head.send_replace(state.head());
        self.changed(channels);
        Ok(first)
    }

    /// The `actor.seen` a write by `caller` brings first, where the board has not seen it as it is.
    pub(super) fn seen(&self, state: &State, caller: &Caller) -> Option<(String, Value, Option<String>)> {
        let actor = caller.actor();
        let known = state.actors.get(&actor.id).is_some_and(|a| a.handle == actor.handle && a.name == actor.name && a.kind == actor.kind && a.avatar == actor.avatar);
        (!known).then(|| {
            let mut p = json!({ "actor": actor.id, "kind": actor.kind, "handle": actor.handle, "name": actor.name, "avatar": actor.avatar, "verified": true });
            if let Some(via) = actor.via {
                p["via"] = via;
            }
            ("actor.seen".into(), p, None)
        })
    }

    /// An empty channel list invalidates every view, as grants can cover a subtree.
    pub(super) fn changed(&self, channels: impl IntoIterator<Item = String>) {
        if let Some(sink) = self.sink.get() {
            let _ = sink.emit(super::CHANGED, json!({ "channels": channels.into_iter().collect::<Vec<_>>() }));
        }
    }

    pub(super) fn save_config(&self, state: &State) -> Answer<()> {
        self.write_config(state)?;
        self.changed([]);
        Ok(())
    }

    fn write_config(&self, state: &State) -> Answer<()> {
        let bytes = serde_json::to_vec_pretty(&state.config).map_err(BoardError::io)?;
        crate::store::write_private_atomic(&self.dir.join("access.json"), &bytes).map_err(BoardError::io)
    }

    pub fn head(&self) -> u64 {
        *self.head.borrow()
    }

    /// Which log the indexes count in: its first record's time, so a board
    /// rebuilt from nothing reads as another. `None` while the log is empty.
    pub fn generation(&self) -> Option<String> {
        self.lock().records.first().map(|r| r.created_at.clone())
    }

    /// One event as `caller` may see it, or none.
    fn event_view(&self, state: &State, record: &Record, matcher: &Matcher, criteria: bool, all: bool) -> Option<Value> {
        if HIDDEN.contains(&record.kind.as_str()) && !all {
            return None;
        }
        // As Board's feed does: the message as the event left it, matched as it was before or after.
        let id = concerns(record);
        let after = id.and_then(|id| state.message_as_of(id, record.index));
        let before = id.filter(|_| record.kind != "message.posted").and_then(|id| state.message_as_of(id, record.index - 1));
        let message = after.as_ref().or(before.as_ref());
        let visible = match message {
            Some(m) => matcher.sees(m, state) && (!criteria || [&before, &after].into_iter().flatten().any(|m| matcher.matches(m, state))),
            None => all && matcher.access.reads_all() && !criteria,
        };
        if !visible {
            return None;
        }
        let mut v = json!({
            "cursor": record.index.to_string(),
            "type": record.kind,
            "createdAt": record.created_at,
            "payload": payload_view(&record.payload),
        });
        if let Some(m) = message {
            v["message"] = state.view(m);
        }
        if let Some(by) = record.payload["by"]["actor"].as_str() {
            if let Some(actor) = state.actors.get(by) {
                let mut a = actor.view();
                a["id"] = json!(actor.id);
                v["actor"] = a;
            }
        }
        Some(v)
    }

    /// Board's `/events`: matching events after `after`, waiting up to `wait` for the
    /// first when there are none yet. The cursor is the last event looked at, matched
    /// or not, so the next read never scans it again.
    pub async fn events(&self, caller: &Caller, filters: &Filters, after: Option<&str>, wait: Duration, all: bool, last: Option<usize>) -> Answer {
        let criteria = filters.criteria();
        let mut changes = self.head.subscribe();
        if let Some(last) = last {
            let state = self.lock();
            let matcher = Matcher::new(filters, caller, &self.owner, &state);
            let mut found: Vec<Value> = state.records.iter().rev().filter_map(|r| self.event_view(&state, r, &matcher, criteria, all)).take(last).collect();
            found.reverse();
            return Ok(json!({ "events": found, "cursor": state.head().to_string() }));
        }
        let mut cursor = match after {
            None => self.head(),
            Some(a) => index_of(a).ok_or_else(|| BoardError::new(400, "invalid_cursor", format!("{a} isn't a cursor on this board")))?.min(self.head()),
        };
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let (events, scanned_page) = {
                let state = self.lock();
                let matcher = Matcher::new(filters, caller, &self.owner, &state);
                let end = state.head().min(cursor + PAGE);
                let mut events = vec![];
                for r in &state.records[cursor as usize..end as usize] {
                    if let Some(v) = self.event_view(&state, r, &matcher, criteria, all) {
                        events.push(v);
                    }
                }
                let full = end - cursor == PAGE;
                cursor = end;
                (events, full)
            };
            if !events.is_empty() || scanned_page || tokio::time::Instant::now() >= deadline {
                return Ok(json!({ "events": events, "cursor": cursor.to_string() }));
            }
            if *changes.borrow_and_update() > cursor {
                continue;
            }
            if tokio::time::timeout_at(deadline, changes.changed()).await.is_err() {
                return Ok(json!({ "events": [], "cursor": cursor.to_string() }));
            }
        }
    }

    /// Waits until the board moves past `index`, or `until`.
    pub(super) async fn moved_past(&self, index: u64, until: tokio::time::Instant) -> bool {
        let mut changes = self.head.subscribe();
        loop {
            if *changes.borrow_and_update() > index {
                return true;
            }
            if tokio::time::timeout_at(until, changes.changed()).await.is_err() {
                return false;
            }
        }
    }

    pub fn me(&self, caller: &Caller) -> Value {
        let state = self.lock();
        let mut v = json!({
            "actor": caller.actor_id(),
            "principal": caller.principal.id,
            "kind": if caller.profile.is_some() { "agent" } else { "person" },
            "handle": caller.handle(),
            "name": caller.profile.clone().unwrap_or_else(|| caller.principal.name.clone()),
            "avatar": caller.avatar,
            "profile": caller.profile,
            "expiresAt": null,
            "can": state.caller_access(caller).summary(),
        });
        if caller.profile.is_some() {
            v["via"] = json!({ "name": caller.principal.handle, "environment": null });
        }
        v
    }

    /// Readable channels, or with `archived` the ones in Archived alone.
    pub fn channels(&self, caller: &Caller, prefix: Option<&str>, after: Option<&str>, limit: usize, archived: bool) -> Value {
        let state = self.lock();
        let access = state.caller_access(caller);
        let mut rows: Vec<&Channel> = state
            .channels
            .values()
            .filter(|c| access.can("read", &c.path))
            .filter(|c| c.archived.is_some() == archived)
            .filter(|c| prefix.is_none_or(|p| c.path.starts_with(p)))
            .filter(|c| after.is_none_or(|a| c.path.as_str() > a))
            .collect();
        let more = rows.len() > limit;
        rows.truncate(limit);
        json!({
            "channels": rows.iter().map(|c| channel_view(c)).collect::<Vec<_>>(),
            "cursor": state.head().to_string(),
            "next": if more { rows.last().map(|c| json!(c.path)).unwrap_or(Value::Null) } else { Value::Null },
        })
    }

    pub fn create_channel(&self, caller: &Caller, path: &str) -> Answer<(Value, bool)> {
        if !valid_channel(path) {
            return Err(BoardError::bad("path: invalid channel path"));
        }
        let mut state = self.lock();
        let access = state.caller_access(caller);
        if !(access.can("read", path) && access.can("post", path)) {
            return Err(BoardError::forbidden(format!("you can't post in {path}")));
        }
        let created = !state.channels.contains_key(path);
        if created {
            let mut events: Vec<_> = self.seen(&state, caller).into_iter().collect();
            events.push(("channel.created".into(), json!({ "channel": path, "by": caller.author() }), None));
            self.append(&mut state, events)?;
        }
        let c = &state.channels[path];
        if c.archived.is_some() {
            return Err(archived_error(path));
        }
        Ok((channel_view(c), created))
    }

    /// Makes `path` a channel only the owner reads, or takes one that already is, under one
    /// lock. A new channel gets an exact-path grant to everyone of nothing before its
    /// `channel.created`, so no grant on a parent (`atoms/`, `*`) ever opens it: the most
    /// specific pattern decides. An existing channel is refused with `channel_not_private`
    /// unless the owner made it, only the owner wrote in it, and nobody else reads it now.
    /// Answers whether it was made.
    /// Why an existing `path` can't be the owner's private channel: someone
    /// else made it, wrote in it, or reads it.
    fn held_by_others(&self, state: &State, path: &str, guests: &[Principal]) -> Option<String> {
        let c = state.channels.get(path)?;
        if c.by != self.owner.id {
            return Some(format!("was made by {}", c.by));
        }
        if let Some(other) = c.authors.iter().find(|a| **a != self.owner.id) {
            return Some(format!("has posts by {other}"));
        }
        let readers = super::access::readers(path, &state.config.grants, guests);
        (!readers.is_empty()).then(|| format!("is read by {}", readers.join(", ")))
    }

    /// Whether `create_private_channel` would make or adopt `path`, changing
    /// nothing: the same checks, with its closing grant added to a copy.
    pub fn may_be_private(&self, path: &str) -> bool {
        if !valid_channel(path) {
            return false;
        }
        let state = self.lock();
        if state.archived(path) {
            return false;
        }
        let guests = guests(&state);
        if self.held_by_others(&state, path, &guests).is_some() {
            return false;
        }
        let mut grants = state.config.grants.clone();
        grants.push(super::access::Grant {
            id: String::new(),
            principals: vec![super::access::Who::Everyone],
            can: [(path.to_owned(), super::access::Can::Some(vec![]))].into_iter().collect(),
            by: None,
            at: None,
        });
        super::access::readers(path, &grants, &guests).is_empty()
    }

    pub fn create_private_channel(&self, caller: &Caller, path: &str) -> Answer<bool> {
        if !valid_channel(path) {
            return Err(BoardError::bad("path: invalid channel path"));
        }
        if caller.principal.id != self.owner.id {
            return Err(BoardError::forbidden("only the board's owner makes a private channel"));
        }
        let mut state = self.lock();
        if state.archived(path) {
            return Err(archived_error(path));
        }
        let not_private = |why: String| BoardError::conflict("channel_not_private", format!("{path} {why}"));
        let guests = guests(&state);
        let exists = state.channels.contains_key(path);
        if let Some(why) = self.held_by_others(&state, path, &guests) {
            return Err(not_private(why));
        }
        let closed_already = state.config.grants.iter().any(|g| g.principals == [super::access::Who::Everyone] && matches!(g.can.get(path), Some(super::access::Can::Some(c)) if c.is_empty()));
        if exists && closed_already {
            return Ok(false);
        }
        // The grant lands first: a crash before the channel leaves only a closed, empty path.
        let before = state.config.clone();
        state.config.next_grant += 1;
        let closed = super::access::Grant {
            id: format!("g{}", state.config.next_grant),
            principals: vec![super::access::Who::Everyone],
            can: [(path.to_owned(), super::access::Can::Some(vec![]))].into_iter().collect(),
            by: Some(caller.actor_id()),
            at: Some(now()),
        };
        state.config.grants.push(closed);
        if !super::access::readers(path, &state.config.grants, &guests).is_empty() {
            state.config = before;
            return Err(not_private("has an exact grant that lets someone else read it".into()));
        }
        if let Err(e) = self.write_config(&state) {
            state.config = before;
            return Err(e);
        }
        if !exists {
            let mut events: Vec<_> = self.seen(&state, caller).into_iter().collect();
            events.push(("channel.created".into(), json!({ "channel": path, "by": caller.author() }), None));
            if let Err(error) = self.append(&mut state, events) {
                self.changed([path.to_owned()]);
                return Err(error);
            }
        } else {
            self.changed([path.to_owned()]);
        }
        Ok(!exists)
    }

    pub fn actors(&self, ids: &[String]) -> Value {
        let state = self.lock();
        let actors: Vec<Value> = state
            .actors
            .values()
            .filter(|a| ids.is_empty() || ids.contains(&a.id))
            .map(|a| {
                let mut v = a.view();
                v["id"] = json!(a.id);
                v
            })
            .collect();
        json!({ "actors": actors, "cursor": state.head().to_string() })
    }

    /// The text and channel of message `id`, when every principal in `readers` may read it.
    /// A message one of them can't read answers like one that isn't there.
    pub fn read_by_all(&self, id: &str, readers: &[String]) -> Option<(String, String)> {
        let state = self.lock();
        let m = index_of(id).and_then(|i| state.messages.get(&i)).filter(|m| !m.deleted)?;
        let reads = |id: &String| {
            let principal = Principal { id: id.clone(), handle: String::new(), name: String::new(), owner: *id == self.owner.id };
            // Every read's rule, so an ask thread names nothing to a reader it hides from.
            state.sees(&Caller::new(principal, None), m)
        };
        (!readers.is_empty() && readers.iter().all(reads)).then(|| (m.text.clone(), m.channel.clone()))
    }

    pub(super) fn readable<'s>(&self, state: &'s State, caller: &Caller, id: &str) -> Answer<&'s Message> {
        let not_found = || BoardError::not_found("message_not_found", format!("message not found: #{id}"));
        let m = index_of(id).and_then(|i| state.messages.get(&i)).ok_or_else(not_found)?;
        if !state.sees(caller, m) {
            return Err(not_found());
        }
        Ok(m)
    }

    /// A thread: its root, its replies after `after`, and where the board is now.
    pub fn thread(&self, caller: &Caller, id: &str, after: Option<&str>, limit: Option<usize>) -> Answer {
        let state = self.lock();
        let m = self.readable(&state, caller, id)?;
        let root = state.messages.get(&m.root()).unwrap_or(m);
        let from = after.and_then(index_of).unwrap_or(0);
        let mut replies: Vec<Value> = state.replies_of(root.id).into_iter().filter(|r| r.id > from).map(|r| state.view(r)).collect();
        if let Some(limit) = limit {
            replies.truncate(limit);
        }
        Ok(json!({ "message": state.view(root), "replies": replies, "cursor": state.head().to_string(), "schedules": [] }))
    }

    /// One channel's messages, oldest first: the newest `limit`, or those after `after`.
    pub fn channel_messages(&self, caller: &Caller, channel: &str, after: Option<&str>, limit: usize) -> Answer {
        let state = self.lock();
        if !state.caller_access(caller).can("read", channel) {
            return Ok(json!({ "messages": [], "cursor": state.head().to_string() }));
        }
        let mut all: Vec<&Message> = state.messages.values().filter(|m| m.channel == channel && !m.deleted && (caller.principal.owner || !state.owner_only(m))).collect();
        all.sort_by_key(|m| m.id);
        let forward = after.and_then(index_of);
        let picked: Vec<&Message> = match forward {
            Some(a) => all.into_iter().filter(|m| m.id > a).take(limit).collect(),
            None => {
                let skip = all.len().saturating_sub(limit);
                all.into_iter().skip(skip).collect()
            }
        };
        // A forward page its limit cut short stops at its last message, so reading on reaches the rest.
        let cursor = match picked.last() {
            Some(last) if forward.is_some() && picked.len() == limit => last.id,
            _ => state.head(),
        };
        Ok(json!({ "messages": picked.iter().map(|m| state.view(m)).collect::<Vec<_>>(), "cursor": cursor.to_string() }))
    }

    /// Threads with a matching message, one summary each, by latest activity.
    pub fn threads(&self, caller: &Caller, filters: &Filters, after: Option<&str>, before: Option<&str>, limit: usize) -> Answer {
        let state = self.lock();
        let matcher = Matcher::history(filters, caller, &self.owner, &state);
        let mut roots: Vec<(u64, &Message)> = state
            .messages
            .values()
            .filter(|m| m.re.is_none())
            .filter(|root| matcher.matches(root, &state) || state.replies_of(root.id).into_iter().any(|r| matcher.matches(r, &state)))
            .map(|root| (state.activity(root.id), root))
            .collect();
        let after = after.and_then(index_of);
        let before = before.and_then(index_of);
        roots.retain(|(at, _)| after.is_none_or(|a| *at > a) && before.is_none_or(|b| *at < b));
        // Board's order: forward from `after` oldest first; otherwise the newest page, still oldest first.
        let forward = after.is_some();
        roots.sort_by(|a, b| if forward { a.0.cmp(&b.0) } else { b.0.cmp(&a.0) });
        let more = !forward && roots.len() > limit;
        roots.truncate(limit);
        let older = if more { roots.last().map(|(at, _)| json!(at.to_string())) } else { None };
        if !forward {
            roots.reverse();
        }
        Ok(json!({
            "threads": roots.iter().map(|(_, r)| state.summary(r)).collect::<Vec<_>>(),
            "cursor": state.head().to_string(),
            "older": older.unwrap_or(Value::Null),
        }))
    }

    /// The caller's own post with client ID `id`.
    pub fn posted(&self, caller: &Caller, id: &str) -> Answer {
        let state = self.lock();
        let index = state.keys.get(&format!("{}\n{id}", caller.actor_id())).ok_or_else(|| BoardError::not_found("post_not_found", format!("no post of yours has id {id}")))?;
        Ok(json!({ "message": state.view(&state.messages[index]) }))
    }

    /// Who besides the owner reads `channel`.
    pub fn readers(&self, channel: &str) -> Vec<String> {
        self.lock().readers(channel)
    }

    /// Expires every claim whose lease ran out, so its task reads `ready` again
    /// without waiting for someone to claim it.
    pub fn sweep(&self) {
        let mut state = self.lock();
        let lapsed: Vec<(String, Value, Option<String>)> = state
            .messages
            .values()
            .filter_map(|m| m.task.as_ref().filter(|t| t.lapsed()).map(|t| (m, t)))
            .map(|(m, t)| ("task.expired".to_owned(), json!({ "id": m.id, "thread": m.thread, "epoch": t.epoch }), None))
            .collect();
        if !lapsed.is_empty() {
            if let Err(e) = self.append(&mut state, lapsed) {
                eprintln!("[board] expiring leases: {e}");
            }
        }
    }
}

/// A channel as the API lists it; one in Archived says since when and until when.
pub(super) fn channel_view(c: &Channel) -> Value {
    let mut v = json!({ "path": c.path, "lastIndex": c.last_index, "messages": c.messages, "threads": c.threads });
    if let Some(a) = &c.archived {
        v["archived"] = json!({ "at": a.at, "by": a.by, "purgeAt": a.purge_at });
    }
    v
}

pub(super) fn archived_error(path: &str) -> BoardError {
    BoardError::conflict("channel_archived", format!("{path} is archived, so it reads only. Restore it to write in it."))
}

pub(super) fn restrict(dir: &Path) {
    #[cfg(unix)]
    {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    #[cfg(windows)]
    let _ = dir;
}

/// Opens stored data without following a Windows reparse point.
pub(super) fn open_file(path: &Path, options: &mut std::fs::OpenOptions) -> std::io::Result<std::fs::File> {
    #[cfg(windows)]
    {
        let dir = crate::atoms::windows_fs::Directory::open(path.parent().ok_or_else(|| std::io::Error::other("Missing parent directory."))?, false)?;
        let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(|| std::io::Error::other("Invalid file name."))?;
        crate::atoms::windows_fs::open_file(&dir, name, options)
    }
    #[cfg(not(windows))]
    options.open(path)
}

pub(super) use crate::store::replace_file;

/// Labels as a write sets them: Board's key rule, no control characters, and nothing under `board.`, which is the board's own.
pub(super) fn new_labels(value: &Value) -> Answer<BTreeMap<String, String>> {
    let Some(map) = value.as_object() else {
        return if value.is_null() { Ok(BTreeMap::new()) } else { Err(BoardError::bad("labels: a map of keys to values")) };
    };
    let mut out = BTreeMap::new();
    for (k, v) in map {
        if !valid_label_key(k) {
            return Err(BoardError::bad(format!("\"{k}\" isn't a label key: one is 1 to 64 lowercase letters, numbers, ., _, and -, starting with a letter or number")));
        }
        if k.starts_with("board.") {
            return Err(BoardError::new(400, "reserved_label", format!("{k}: labels under board. are the board's own")));
        }
        let v = v.as_str().ok_or_else(|| BoardError::bad(format!("labels.{k}: a label's value is a string")))?;
        if v.chars().count() > 256 || v.chars().any(char::is_control) {
            return Err(BoardError::bad(format!("labels.{k}: at most 256 characters, none of them control characters")));
        }
        out.insert(k.clone(), v.to_owned());
    }
    Ok(out)
}

pub(super) fn checked_text(text: &str, attachments: usize) -> Answer<()> {
    if text.trim().is_empty() && attachments == 0 {
        return Err(BoardError::bad("text: message text is empty"));
    }
    if text.contains('\0') {
        return Err(BoardError::bad("text: message text has a NUL character"));
    }
    if length(text) > TEXT_MAX {
        return Err(BoardError::new(400, "text_too_long", "A message's text is at most 10,000 characters."));
    }
    Ok(())
}

pub(super) fn map_of(value: &Value) -> &Map<String, Value> {
    static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);
    value.as_object().unwrap_or(&EMPTY)
}
