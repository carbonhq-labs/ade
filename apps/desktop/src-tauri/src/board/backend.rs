//! What Carbon asks of a board, behind one trait. Today the only backend is
//! Carbon Board in this process ([`Native`]); a Vercel Board backend would be
//! a second implementation, and nothing above this file would change.
use super::engine::{BoardError, Caller, Engine, Filters as EngineFilters};
use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::Duration,
};
use tokio::{sync::mpsc, task::JoinHandle};

/// The profile Carbon writes as, so its messages read "carbon via <user>" and
/// a reply it posts never starts another run.
pub(crate) const PROFILE: &str = "carbon";
/// How long Carbon's own claims hold before they need renewing.
pub(crate) const LEASE_SECS: u64 = 300;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct By {
    #[serde(default)]
    pub actor: String,
    #[serde(default)]
    pub principal: String,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Author {
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct Block {
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub version: Option<u32>,
}

/// A message as Board's wire has it, read field by field: a field a backend
/// leaves out costs that field and never the event.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub id: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub re: Option<String>,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub by: By,
    #[serde(default)]
    pub author: Option<Author>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub task: Option<Value>,
    #[serde(default)]
    pub attachments: Vec<BoardFile>,
}

/// A file on a message, as Board describes one.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct BoardFile {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub size: u64,
}

impl Message {
    /// The thread's root: itself for a root, else what it replied in.
    pub fn root(&self) -> &str {
        self.re.as_deref().unwrap_or(&self.id)
    }

    /// Who wrote it, as Board shows them: "Ada (@ada)", or a handle.
    pub fn author_label(&self) -> String {
        let author = self.author.clone().unwrap_or_default();
        match (author.name, author.handle) {
            (Some(name), Some(handle)) if name != handle => format!("{name} (@{handle})"),
            (_, Some(handle)) => format!("@{handle}"),
            (Some(name), None) => name,
            (None, None) => self.by.actor.clone(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Event {
    pub cursor: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub message: Option<Message>,
}

/// A thread: its root and replies, oldest first.
#[allow(dead_code)]
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct Thread {
    pub message: Message,
    #[serde(default)]
    pub replies: Vec<Message>,
}

/// One claim on a task: who took it, its epoch and its token. A run carries its own
/// from claim to settlement, so a run that lost its claim can never renew, finish or
/// release the one that replaced it: the board fences every claim write on epoch and
/// token. The actor binds it to the profile that claimed, so one Atom can never write
/// with another's claim either.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct Lease {
    /// Filled in by the backend: a board's claim answer does not say who claimed.
    #[serde(default)]
    pub actor: String,
    pub epoch: u64,
    pub token: String,
}

impl Lease {
    fn proof(&self) -> Value {
        json!({ "epoch": self.epoch, "token": self.token })
    }
}

/// What a claim answers: the task's root and the claim on it.
#[derive(Clone, Debug)]
pub(crate) struct Claimed {
    pub task: Message,
    pub lease: Lease,
}

/// Where [`Board::publish`] writes.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Publish<'a> {
    Post { channel: &'a str, labels: &'a BTreeMap<String, String> },
    Reply { id: &'a str },
    Task { channel: &'a str, labels: &'a BTreeMap<String, String> },
}

/// The `code` of a board's refusal anywhere in an error's chain, which is what a caller branches on.
pub(crate) fn reason(error: &anyhow::Error) -> Option<&str> {
    error.downcast_ref::<BoardError>().map(|r| r.code.as_str())
}

/// A followed channel's events, ended by dropping it.
pub(crate) struct Follow {
    pub events: mpsc::Receiver<Result<Event>>,
    _task: Aborts,
}

struct Aborts(JoinHandle<()>);
impl Drop for Aborts {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Filters a board applies on its side of a follow.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Filters {
    pub labels: Vec<(String, String)>,
    pub mention: Option<String>,
}

/// What Carbon asks of a board. Writes go out as [`PROFILE`] unless
/// [`Board::as_profile`] names another, the way each Atom writes as its own.
#[async_trait]
pub(crate) trait Board: Send + Sync {
    /// The principal Carbon writes for, what its own posts are told apart by.
    fn principal(&self) -> String;
    /// That principal's handle, as `@<handle>/<profile>` mentions spell it.
    #[allow(dead_code)]
    fn handle(&self) -> String;
    /// The same board, writing as `profile` by the same principal.
    #[allow(dead_code)]
    fn as_profile(&self, profile: &str) -> Box<dyn Board>;
    /// The same board, written to by the owner directly, with no profile: what channel
    /// archive, restore and delete take.
    fn as_owner(&self) -> Box<dyn Board>;
    async fn channel_exists(&self, path: &str) -> Result<bool>;
    /// Makes a channel only the owner reads, whatever grants its parents carry, or takes
    /// one that already is. Refuses `channel_not_private` for one anyone else made, wrote
    /// in or reads.
    async fn create_private_channel(&self, path: &str) -> Result<()>;
    /// Whether `create_private_channel` would make or adopt `path`. Changes nothing.
    async fn may_be_private(&self, path: &str) -> Result<bool>;
    /// Who besides the owner reads `path`, by name. Empty means private.
    async fn readers(&self, path: &str) -> Result<Vec<String>>;
    /// The channels this profile reads, or with `archived` the ones in Archived alone.
    async fn channels(&self, archived: bool) -> Result<Value>;
    /// Moves a channel into Archived for 30 days, dropping follows of it and pausing
    /// what it triggers. Refused for an Atom's own channel.
    async fn archive_channel(&self, path: &str) -> Result<Value>;
    /// Brings an archived channel back whole.
    async fn restore_channel(&self, path: &str) -> Result<Value>;
    /// Removes an archived channel for good.
    async fn delete_channel(&self, path: &str) -> Result<Value>;
    /// The board's newest cursor, where a new follow starts.
    async fn head(&self) -> Result<String>;
    /// Which log cursors count in; another value means the board was rebuilt.
    async fn generation(&self) -> Result<Option<String>>;
    /// Every matching event after `after`, then live ones, until dropped.
    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow>;
    /// A new thread. The key makes a retried post land once. Atoms post and read through this and [`Board::thread`].
    #[allow(dead_code)]
    async fn post(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message>;
    /// A reply in the thread of `id`. The key makes a retried reply post once.
    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message>;
    /// Rewrites a message this profile wrote.
    async fn edit(&self, id: &str, text: &str) -> Result<()>;
    /// The whole thread of any message in it, root first.
    #[allow(dead_code)]
    async fn thread(&self, id: &str) -> Result<Thread>;
    /// The owner's profiles that already replied in the thread when `id` was posted.
    async fn reply_profiles_before(&self, id: &str) -> Result<BTreeSet<String>>;
    /// A channel's newest `limit` threads, as Board's `GET /threads` answers them.
    #[allow(dead_code)]
    async fn threads(&self, channel: &str, limit: usize) -> Result<Value>;
    /// A new thread that is a task. The key makes a retried create land once.
    #[allow(dead_code)]
    async fn create_task(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message>;
    /// Claims the task `id` for [`LEASE_SECS`].
    #[allow(dead_code)]
    async fn claim(&self, id: &str) -> Result<Claimed>;
    /// The oldest ready task in `path` carrying every label, waiting up to `wait` for one.
    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>>;
    /// Extends `lease` by [`LEASE_SECS`]. Refused `claim_lost` once it is not the task's claim.
    async fn renew(&self, id: &str, lease: &Lease) -> Result<()>;
    async fn complete(&self, id: &str, lease: &Lease, result: &str) -> Result<()>;
    /// Gives the task back to `ready`, for whoever claims next.
    async fn release(&self, id: &str, lease: &Lease) -> Result<()>;
    /// Ends `lease` and holds the task as blocked, so no worker claims it until [`Board::retry`].
    async fn hold(&self, id: &str, lease: &Lease, reason: &str) -> Result<()>;
    /// Ends `lease` with `outcome` and posts `reply` in the task's thread, both or
    /// neither, checked against the claim in the same write. Answers the reply. A retry
    /// with the same settlement `key` answers what landed.
    async fn settle(&self, id: &str, lease: &Lease, key: &str, reply: Option<&str>, outcome: Outcome<'_>) -> Result<Option<Message>>;
    /// Lets a task held for `reason` be claimed again, answering whether it was. A task
    /// held for anything else, or not held, is left as it is.
    async fn lift_hold(&self, id: &str, reason: &str) -> Result<bool>;
    /// Copies an attachment the writer reads to `dest`, readable by this user alone.
    async fn save_attachment(&self, id: &str, dest: &std::path::Path) -> Result<()>;
    /// Uploads a file off this machine's disk, ready for [`Board::publish`] to carry.
    /// Readable by its uploader alone until a post names it.
    async fn attach(&self, path: &std::path::Path) -> Result<BoardFile>;
    /// A post, reply or task carrying files: the message, and what became of each
    /// `@handle` in it, as Board's post answers.
    async fn publish(&self, to: Publish<'_>, text: &str, attachments: &[String], key: &str) -> Result<(Message, Vec<Value>)>;
    /// What this writer already posted under `key`, so a retry uploads nothing again.
    async fn posted(&self, key: &str) -> Result<Option<Message>>;
    /// Deletes a file this writer uploaded and no post carries, after the post failed.
    async fn discard(&self, id: &str) -> Result<()>;
    /// The text and channel of the message `id` names, when every principal in `readers` may
    /// read it. A backend that can't check answers `None`, so a mention never carries more
    /// than its writer posted.
    async fn mentioned(&self, _id: &str, _readers: &[String]) -> Option<(String, String)> {
        None
    }
}

/// How a run's claim ends.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Outcome<'a> {
    /// Finished, with the task's result note.
    Complete(&'a str),
    /// Given back for the next claim.
    Release,
    /// Held for a person, with the reason shown on the task.
    Hold(&'a str),
}

/// Carbon Board in this process, written to as the owner's `carbon` profile.
pub(crate) struct Native {
    engine: Arc<Engine>,
    caller: Caller,
}

fn refused(e: BoardError) -> anyhow::Error {
    anyhow::Error::new(e)
}

fn read<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    Ok(serde_json::from_value(value)?)
}

impl Native {
    pub fn new(engine: Arc<Engine>) -> Self {
        let caller = Caller::new(engine.owner.clone(), Some(PROFILE.into()));
        Native { engine, caller }
    }
}

impl Native {
    fn claimed(&self, mut answer: Value) -> Result<Claimed> {
        let mut lease: Lease = read(answer["claim"].take())?;
        lease.actor = self.caller.actor_id();
        Ok(Claimed { task: read(answer["task"].take())?, lease })
    }

    /// The claim proof to write with, once `lease` is this profile's own.
    fn proof(&self, lease: &Lease) -> Result<Value> {
        if lease.actor != self.caller.actor_id() {
            return Err(refused(BoardError::new(403, "claim_not_yours", format!("that claim is {}'s, not {}'s", lease.actor, self.caller.actor_id()))));
        }
        Ok(lease.proof())
    }
}

#[async_trait]
impl Board for Native {
    fn principal(&self) -> String {
        self.engine.owner.id.clone()
    }

    fn handle(&self) -> String {
        self.engine.owner.handle.clone()
    }

    fn as_profile(&self, profile: &str) -> Box<dyn Board> {
        Box::new(Native { engine: self.engine.clone(), caller: Caller::new(self.engine.owner.clone(), Some(profile.into())) })
    }

    fn as_owner(&self) -> Box<dyn Board> {
        Box::new(Native { engine: self.engine.clone(), caller: Caller::new(self.engine.owner.clone(), None) })
    }

    async fn channel_exists(&self, path: &str) -> Result<bool> {
        Ok(self.engine.lock().channels.contains_key(path))
    }

    async fn create_private_channel(&self, path: &str) -> Result<()> {
        self.engine.create_private_channel(&self.caller, path).map_err(refused)?;
        Ok(())
    }

    async fn may_be_private(&self, path: &str) -> Result<bool> {
        Ok(self.engine.may_be_private(path))
    }

    async fn readers(&self, path: &str) -> Result<Vec<String>> {
        Ok(self.engine.readers(path))
    }

    async fn channels(&self, archived: bool) -> Result<Value> {
        Ok(self.engine.channels(&self.caller, None, None, 1000, archived))
    }

    async fn archive_channel(&self, path: &str) -> Result<Value> {
        super::archive::archive(&self.engine, &self.caller, path).await.map_err(refused)
    }

    async fn restore_channel(&self, path: &str) -> Result<Value> {
        super::archive::restore(&self.engine, &self.caller, path).await.map_err(refused)
    }

    async fn delete_channel(&self, path: &str) -> Result<Value> {
        super::archive::delete(&self.engine, &self.caller, path).await.map_err(refused)
    }

    async fn head(&self) -> Result<String> {
        Ok(self.engine.head().to_string())
    }

    async fn generation(&self) -> Result<Option<String>> {
        Ok(self.engine.generation())
    }

    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow> {
        let engine = self.engine.clone();
        let caller = Caller::new(self.engine.owner.clone(), None);
        let f = EngineFilters {
            channel: Some(path.to_owned()),
            label: filters.labels.iter().map(|(k, v)| format!("{k}={v}")).collect(),
            mentions: filters.mention.clone(),
            ..Default::default()
        };
        let (tx, rx) = mpsc::channel(64);
        let mut cursor = after.to_owned();
        let task = tokio::spawn(async move {
            loop {
                let page = match engine.events(&caller, &f, Some(&cursor), Duration::from_secs(60), false, None).await {
                    Ok(page) => page,
                    Err(e) => {
                        let _ = tx.send(Err(refused(e))).await;
                        return;
                    }
                };
                for event in page["events"].as_array().into_iter().flatten() {
                    if tx.send(read::<Event>(event.clone())).await.is_err() {
                        return;
                    }
                }
                cursor = page["cursor"].as_str().unwrap_or(&cursor).to_owned();
            }
        });
        Ok(Follow { events: rx, _task: Aborts(task) })
    }

    async fn post(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        read(self.engine.post(&self.caller, &body).map_err(refused)?["message"].take())
    }

    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message> {
        let body = json!({ "re": id, "text": text, "id": key });
        read(self.engine.post(&self.caller, &body).map_err(refused)?["message"].take())
    }

    async fn edit(&self, id: &str, text: &str) -> Result<()> {
        self.engine.edit(&self.caller, id, &json!({ "text": text })).map_err(refused)?;
        Ok(())
    }

    async fn thread(&self, id: &str) -> Result<Thread> {
        read(self.engine.thread(&self.caller, id, None, None).map_err(refused)?)
    }

    async fn reply_profiles_before(&self, id: &str) -> Result<BTreeSet<String>> {
        let state = self.engine.lock();
        let message = self.engine.readable(&state, &self.caller, id).map_err(refused)?;
        Ok(state.replies_of(message.root()).into_iter()
            .filter(|reply| reply.id < message.id && !reply.deleted && reply.principal() == self.caller.principal.id)
            .filter_map(|reply| reply.by["profile"].as_str().map(str::to_owned))
            .collect())
    }

    async fn threads(&self, channel: &str, limit: usize) -> Result<Value> {
        let f = EngineFilters { channel: Some(channel.to_owned()), ..Default::default() };
        self.engine.threads(&self.caller, &f, None, None, limit).map_err(refused)
    }

    async fn create_task(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        read(self.engine.create_task(&self.caller, &body).map_err(refused)?["task"].take())
    }

    async fn claim(&self, id: &str) -> Result<Claimed> {
        self.claimed(self.engine.claim(&self.caller, id, &json!({ "lease": LEASE_SECS })).map_err(refused)?)
    }

    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>> {
        let label: serde_json::Map<String, Value> = labels.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        let body = json!({ "channel": path, "label": label, "lease": LEASE_SECS, "wait": wait.as_secs_f64().min(300.0) });
        let answer = self.engine.claim_ready(&self.caller, &body).await.map_err(refused)?;
        if answer["task"].is_null() {
            return Ok(None);
        }
        self.claimed(answer).map(Some)
    }

    async fn renew(&self, id: &str, lease: &Lease) -> Result<()> {
        let mut body = self.proof(lease)?;
        body["lease"] = json!(LEASE_SECS);
        self.engine.by_claim(&self.caller, id, "renew", &body).map_err(refused)?;
        Ok(())
    }

    async fn complete(&self, id: &str, lease: &Lease, result: &str) -> Result<()> {
        let mut body = self.proof(lease)?;
        body["result"] = json!(result);
        self.engine.by_claim(&self.caller, id, "complete", &body).map_err(refused)?;
        Ok(())
    }

    async fn release(&self, id: &str, lease: &Lease) -> Result<()> {
        self.engine.by_claim(&self.caller, id, "release", &self.proof(lease)?).map_err(refused)?;
        Ok(())
    }

    async fn hold(&self, id: &str, lease: &Lease, reason: &str) -> Result<()> {
        let mut body = self.proof(lease)?;
        body["reason"] = json!(reason);
        self.engine.by_owner(&self.caller, id, "block", &body).map_err(refused)?;
        Ok(())
    }

    async fn settle(&self, id: &str, lease: &Lease, key: &str, reply: Option<&str>, outcome: Outcome<'_>) -> Result<Option<Message>> {
        let mut body = self.proof(lease)?;
        body["id"] = json!(key);
        match outcome {
            Outcome::Complete(result) => (body["outcome"], body["result"]) = (json!("complete"), json!(result)),
            Outcome::Release => body["outcome"] = json!("release"),
            Outcome::Hold(reason) => (body["outcome"], body["reason"]) = (json!("block"), json!(reason)),
        }
        if let Some(text) = reply {
            body["reply"] = json!({ "text": text });
        }
        let mut answer = self.engine.settle_claim(&self.caller, id, &body).map_err(refused)?;
        answer.get_mut("message").map(|m| read(m.take())).transpose()
    }

    async fn lift_hold(&self, id: &str, reason: &str) -> Result<bool> {
        self.engine.unblock_held(&self.caller, id, reason).map_err(refused)
    }

    async fn mentioned(&self, id: &str, readers: &[String]) -> Option<(String, String)> {
        self.engine.read_by_all(id, readers)
    }

    async fn attach(&self, path: &std::path::Path) -> Result<BoardFile> {
        let view = super::ui::attach_file(&self.engine, &self.caller, &path.to_string_lossy()).await.map_err(|e| anyhow::anyhow!("{}: {e}", path.display()))?;
        read(view)
    }

    async fn publish(&self, to: Publish<'_>, text: &str, attachments: &[String], key: &str) -> Result<(Message, Vec<Value>)> {
        let (mut answer, slot) = match to {
            Publish::Post { channel, labels } => {
                let body = json!({ "channel": channel, "text": text, "labels": labels, "attachments": attachments, "id": key });
                (self.engine.post(&self.caller, &body).map_err(refused)?, "message")
            }
            Publish::Reply { id } => {
                let body = json!({ "re": id, "text": text, "attachments": attachments, "id": key });
                (self.engine.post(&self.caller, &body).map_err(refused)?, "message")
            }
            Publish::Task { channel, labels } => {
                let body = json!({ "channel": channel, "text": text, "labels": labels, "attachments": attachments, "id": key });
                (self.engine.create_task(&self.caller, &body).map_err(refused)?, "task")
            }
        };
        let mentions = answer["mentions"].as_array().cloned().unwrap_or_default();
        Ok((read(answer[slot].take())?, mentions))
    }

    async fn posted(&self, key: &str) -> Result<Option<Message>> {
        match self.engine.posted(&self.caller, key) {
            Ok(mut answer) => Ok(Some(read(answer["message"].take())?)),
            Err(e) if e.status == 404 => Ok(None),
            Err(e) => Err(refused(e)),
        }
    }

    async fn discard(&self, id: &str) -> Result<()> {
        self.engine.discard_upload(&self.caller, id).map_err(refused)
    }

    async fn save_attachment(&self, id: &str, dest: &std::path::Path) -> Result<()> {
        let source = self.engine.attachment_file(&self.caller, id).map_err(refused)?;
        let dest = dest.to_owned();
        tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            #[cfg(windows)]
            let _guard = crate::atoms::windows_fs::Directory::private(dest.parent().ok_or_else(|| std::io::Error::other("Missing attachment directory."))?)?;
            #[cfg(not(windows))]
            if let Some(dir) = dest.parent() {
                let mut builder = std::fs::DirBuilder::new();
                builder.recursive(true);
                #[cfg(unix)]
                std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
                builder.create(dir)?;
            }
            crate::store::write_private_atomic_from(&dest, super::engine::open_file(&source, std::fs::OpenOptions::new().read(true))?)
        })
        .await??;
        Ok(())
    }
}
