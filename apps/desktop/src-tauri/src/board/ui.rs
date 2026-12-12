use super::{
    access::{self, Principal},
    backend::PROFILE,
    blocks,
    engine::{index_of, Caller, Engine, Message, State},
};
use crate::{atoms::board::BoardAtom, automations::BoardRun, Fail};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

type Labels = BTreeMap<String, String>;

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum AuthorKind {
    Owner,
    Atom,
    Person,
    Carbon,
}

#[derive(Serialize)]
struct Author {
    kind: AuthorKind,
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    handle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    via: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum TaskState {
    Ready,
    Claimed,
    Blocked,
    Done,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Claim<'a> {
    actor: &'a str,
    name: String,
    lease_ends_at: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Task<'a> {
    id: String,
    channel: &'a str,
    title: String,
    text: String,
    state: TaskState,
    labels: &'a Labels,
    #[serde(skip_serializing_if = "Option::is_none")]
    claim: Option<Claim<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    held_reason: Option<&'a str>,
    blocks: Vec<String>,
    blocked_by: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<&'a str>,
    created_by: Author,
    created_at: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<&'a str>,
}

#[derive(Serialize)]
struct Reaction<'a> {
    emoji: &'a str,
    count: usize,
    mine: bool,
}

/// A file on a post, with where its bytes and its preview sit on this machine.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct File {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
}

/// Where a PDF's first page is kept as an image, beside its bytes.
pub(crate) fn preview_path(file: &std::path::Path) -> std::path::PathBuf {
    file.with_extension("preview.png")
}

fn file_view(engine: &Engine, meta: &Value) -> File {
    let id = meta["id"].as_str().unwrap_or_default().to_owned();
    let path = engine.attachment_path(&id);
    File {
        name: meta["name"].as_str().unwrap_or("file").to_owned(),
        kind: meta["type"].as_str().unwrap_or("application/octet-stream").to_owned(),
        size: meta["size"].as_u64().unwrap_or(0),
        preview: path.as_deref().map(preview_path).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned()),
        path: path.map(|p| p.to_string_lossy().into_owned()),
        id,
    }
}

#[derive(Serialize)]
struct Link<'a> {
    kind: &'static str,
    label: String,
    target: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Post<'a> {
    id: String,
    channel: &'a str,
    text: String,
    labels: &'a Labels,
    author: Author,
    created_at: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    re: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<Task<'a>>,
    reply_count: usize,
    reply_authors: Vec<Author>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_reply_at: Option<&'a str>,
    unread: bool,
    settled: bool,
    reactions: Vec<Reaction<'a>>,
    links: Vec<Link<'a>>,
    /// An Atom's ask posted here, which the app draws as a card to answer (#367).
    #[serde(skip_serializing_if = "Option::is_none")]
    ask: Option<Value>,
    attachments: Vec<File>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Channel<'a> {
    path: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    atom_id: Option<&'a str>,
    shared: bool,
    readers: Vec<String>,
    unread: usize,
    followers: Vec<&'a str>,
    /// In Archived: since when, and when it is removed for good.
    #[serde(skip_serializing_if = "Option::is_none")]
    archived: Option<Value>,
}

#[derive(Default, Deserialize, Serialize)]
struct Read {
    channels: BTreeMap<String, u64>,
    threads: BTreeMap<u64, u64>,
}

impl Read {
    fn load(engine: &Engine) -> Result<Self> {
        match std::fs::read(engine.dir.join("read.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .context("Carbon Board could not read its saved read positions."),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => {
                Err(error).context("Carbon Board could not read its saved read positions.")
            }
        }
    }

    fn save(&self, engine: &Engine) -> Result<()> {
        crate::store::write_private_atomic(
            &engine.dir.join("read.json"),
            &serde_json::to_vec(self)?,
        )
        .context("Carbon Board could not save its read positions.")
    }
}

#[derive(Default)]
struct Metadata {
    atoms: Vec<BoardAtom>,
    runs: Vec<BoardRun>,
}

impl Metadata {
    async fn load() -> Self {
        let (atoms, runs) = tokio::join!(
            crate::atoms::board::roster(),
            crate::automations::board_runs()
        );
        Self { atoms, runs }
    }
}

struct View<'a> {
    engine: &'a Engine,
    state: &'a State,
    read: Read,
    metadata: &'a Metadata,
    runs: HashMap<u64, Vec<&'a BoardRun>>,
    dependents: HashMap<u64, Vec<u64>>,
    owner: super::profile::Profile,
}

impl<'a> View<'a> {
    fn new(engine: &'a Engine, state: &'a State, metadata: &'a Metadata) -> Result<Self> {
        let mut runs: HashMap<u64, Vec<_>> = HashMap::new();
        for run in &metadata.runs {
            if let Some(id) = index_of(&run.message_id) {
                runs.entry(id).or_default().push(run);
            }
            let reply = run.reply_id.as_deref().and_then(index_of).or_else(|| {
                state
                    .keys
                    .get(&format!(
                        "{}+{PROFILE}\ncarbon-run-{}",
                        engine.owner.id, run.id
                    ))
                    .copied()
            });
            if let Some(reply) = reply {
                runs.entry(reply).or_default().push(run);
            }
        }
        let mut dependents: HashMap<u64, Vec<u64>> = HashMap::new();
        for message in state.messages.values().filter(|message| !message.deleted) {
            if let Some(task) = &message.task {
                for needed in &task.needs {
                    dependents.entry(*needed).or_default().push(message.id);
                }
            }
        }
        for tasks in dependents.values_mut() {
            tasks.sort_unstable();
        }
        Ok(Self {
            engine,
            state,
            read: Read::load(engine)?,
            metadata,
            runs,
            dependents,
            owner: engine.owner_profile(),
        })
    }

    fn caller(&self) -> Caller {
        Caller::new(self.engine.owner.clone(), None)
    }

    fn author(&self, id: &str) -> Author {
        let actor = self.state.actors.get(id);
        let owner = &self.engine.owner;
        let (principal, profile) = id.split_once('+').unwrap_or((id, ""));
        let handle = id.rsplit(':').next().unwrap_or(id);
        let handle = actor.map(|a| a.handle.as_str()).unwrap_or(handle);
        let name = actor.map(|a| a.name.as_str()).unwrap_or(handle);
        // A profile acting for the owner names them as their profile does, once one is set.
        let via = actor
            .and_then(|a| a.via.as_ref()?.get("name")?.as_str())
            .map(|via| match principal == owner.id && !self.owner.name.is_empty() {
                true => self.owner.name.clone(),
                false => via.to_owned(),
            });
        let (kind, id, name) = if id == owner.id {
            let name = if self.owner.name.is_empty() { &owner.name } else { &self.owner.name };
            (AuthorKind::Owner, owner.handle.as_str(), name.as_str())
        } else if principal == owner.id && profile == PROFILE {
            (AuthorKind::Carbon, PROFILE, "Carbon")
        } else if let Some(atom) = self
            .metadata
            .atoms
            .iter()
            .find(|atom| principal == owner.id && atom.profile == profile)
        {
            (AuthorKind::Atom, atom.id.as_str(), atom.name.as_str())
        } else {
            (
                AuthorKind::Person,
                principal.rsplit(':').next().unwrap_or(principal),
                name,
            )
        };
        Author {
            kind,
            id: id.into(),
            name: name.into(),
            handle: (!handle.is_empty()).then(|| format!("@{handle}")),
            via,
        }
    }

    fn text(&self, message: &Message) -> String {
        if message.deleted {
            return "Message deleted.".into();
        }
        let owner = &self.engine.owner;
        blocks::display_mentions(&message.text, |id| {
            if let Some(actor) = self.state.actors.get(id) {
                return Some(actor.handle.clone());
            }
            if id == owner.id {
                return Some(owner.handle.clone());
            }
            let (principal, profile) = id.split_once('+')?;
            (principal == owner.id
                && (profile == PROFILE
                    || self
                        .metadata
                        .atoms
                        .iter()
                        .any(|atom| atom.profile == profile)))
            .then(|| format!("{}/{profile}", owner.handle))
        })
    }

    fn unread(&self, message: &Message) -> bool {
        !message.deleted
            && !self.state.messages.get(&message.root()).is_some_and(|root| root.settled)
            && message.actor() != self.engine.owner.id
            && message.id
                > self
                    .read
                    .channels
                    .get(&message.channel)
                    .copied()
                    .unwrap_or(0)
            && message.id > self.read.threads.get(&message.root()).copied().unwrap_or(0)
    }

    fn mentioned(&self, message: &Message) -> bool {
        let owner = &self.engine.owner;
        !message.deleted
            && blocks::mentions(&message.text).iter().any(|mention| {
                mention.eq_ignore_ascii_case(&owner.id)
                    || mention.eq_ignore_ascii_case(&owner.handle)
            })
    }

    fn message(&self, id: &str) -> Result<&'a Message> {
        Ok(self.engine.readable(self.state, &self.caller(), id)?)
    }

    fn root(&self, id: &str) -> Result<&'a Message> {
        let message = self.message(id)?;
        Ok(self.state.messages.get(&message.root()).unwrap_or(message))
    }

    fn replies(&self, root: u64) -> impl DoubleEndedIterator<Item = &'a Message> + '_ {
        self.state
            .replies
            .get(&root)
            .into_iter()
            .flatten()
            .filter_map(|id| self.state.messages.get(id))
            .filter(|message| !message.deleted)
    }

    /// Thread roots outside Archived, which every list but the channel's own leaves out.
    fn roots(&self) -> impl Iterator<Item = &'a Message> + '_ {
        self.all_roots().filter(|message| !self.state.archived(&message.channel))
    }

    fn all_roots(&self) -> impl Iterator<Item = &'a Message> + '_ {
        self.state.messages.values().filter(|message| {
            message.re.is_none() && (!message.deleted || self.replies(message.id).next().is_some())
        })
    }

    fn thread_unread(&self, root: &Message) -> bool {
        self.unread(root) || self.replies(root.id).any(|message| self.unread(message))
    }

    fn inbox_activity(&self, root: &Message) -> Option<(bool, Option<&'a Message>)> {
        let latest = self.replies(root.id).next_back();
        let handoff = root.handoff_copy && root.principal() == self.engine.owner.id;
        if handoff && latest.is_none() {
            return None;
        }
        let unread = (!handoff && self.unread(root))
            || self.replies(root.id).any(|reply| self.unread(reply));
        Some((unread, latest))
    }

    fn participates(&self, root: &Message) -> bool {
        let mine =
            |message: &Message| message.actor() == self.engine.owner.id || self.mentioned(message);
        mine(root) || self.replies(root.id).any(mine)
    }

    fn task(&self, message: &'a Message) -> Option<Task<'a>> {
        let task = message.task.as_ref().filter(|_| !message.deleted)?;
        let text = self.text(message);
        let run = self
            .runs
            .get(&message.id)
            .and_then(|runs| runs.iter().rev().find(|run| run.task));
        let state = match task.state.as_str() {
            "ready" => TaskState::Ready,
            "claimed" => TaskState::Claimed,
            "waiting" | "blocked" => TaskState::Blocked,
            _ => TaskState::Done,
        };
        Some(Task {
            id: message.id.to_string(),
            channel: &message.channel,
            title: text.lines().next().unwrap_or_default().trim().to_owned(),
            text,
            state,
            labels: &message.labels,
            claim: task.claim.as_ref().map(|claim| Claim {
                actor: &claim.actor,
                name: self.author(&claim.actor).name,
                lease_ends_at: &claim.until,
            }),
            held_reason: task.blocked.as_ref().map(|(_, reason)| reason.as_str()),
            blocks: self
                .dependents
                .get(&message.id)
                .into_iter()
                .flatten()
                .map(u64::to_string)
                .collect(),
            blocked_by: task.needs.iter().map(u64::to_string).collect(),
            result: task.result.as_deref().or(task.reason.as_deref()),
            created_by: self.author(&task.by),
            created_at: &task.created_at,
            run_id: run.map(|run| run.id.as_str()),
            session_id: run.and_then(|run| run.session_id.as_deref()),
        })
    }

    fn links(&self, message: &'a Message) -> Vec<Link<'a>> {
        let mut links = Vec::new();
        let mut seen = HashSet::new();
        let mut push = |kind, label, target| {
            if seen.insert((kind, target)) {
                links.push(Link {
                    kind,
                    label,
                    target,
                });
            }
        };
        let runs = self.runs.get(&message.id).into_iter().flatten().rev();
        for run in runs.clone() {
            push("run", "Run".into(), run.id.as_str());
            if let Some(id) = &run.session_id {
                push("session", "Session".into(), id.as_str());
            }
        }
        let result = message
            .task
            .as_ref()
            .and_then(|task| task.result.as_deref());
        let details = runs.filter_map(|run| run.detail.as_deref());
        for text in std::iter::once(message.text.as_str())
            .chain(result)
            .chain(details)
        {
            for word in text.split(|c: char| c.is_whitespace() || "()[]<>\"'`".contains(c)) {
                let target = word.trim_end_matches(['.', ',', ':', ';']);
                if let Some(number) = pr_number(target) {
                    push("pr", format!("PR #{number}"), target);
                }
            }
        }
        links
    }

    fn post(&self, message: &'a Message) -> Post<'a> {
        let mut identities = HashSet::new();
        let replies: Vec<_> = self.replies(message.id).collect();
        let root = message.re.is_none();
        let reply_authors = replies
            .iter()
            .rev()
            .filter(|reply| identities.insert(reply.actor()))
            .take(3)
            .map(|reply| self.author(reply.actor()))
            .collect();
        Post {
            id: message.id.to_string(),
            channel: &message.channel,
            text: self.text(message),
            labels: &message.labels,
            author: self.author(message.actor()),
            created_at: &message.created_at,
            re: message.re.map(|id| id.to_string()),
            task: self.task(message),
            reply_count: replies.len(),
            reply_authors,
            last_reply_at: replies.last().map(|reply| reply.created_at.as_str()),
            unread: if root {
                self.thread_unread(message)
            } else {
                self.unread(message)
            },
            settled: message.settled,
            reactions: message
                .reactions
                .iter()
                .map(|(emoji, actors)| Reaction {
                    emoji,
                    count: actors.len(),
                    mine: actors.contains(&self.engine.owner.id),
                })
                .collect(),
            links: self.links(message),
            ask: root.then(|| crate::atoms::asks::view(&message.id.to_string())).flatten(),
            attachments: message.attachments.iter().map(|meta| file_view(self.engine, meta)).collect(),
        }
    }

    fn channel(&self, path: &'a str, unread: usize, guests: &[Principal]) -> Channel<'a> {
        let mut readers = access::readers(path, &self.state.config.grants, guests);
        readers.sort();
        readers.dedup();
        let atoms = &self.metadata.atoms;
        let archived = self.state.channels.get(path).and_then(|c| c.archived.as_ref());
        Channel {
            archived: archived.map(|a| json!({ "at": a.at, "purgeAt": a.purge_at })),
            path,
            atom_id: atoms
                .iter()
                .find(|atom| atom.channel.as_deref() == Some(path))
                .map(|atom| atom.id.as_str()),
            shared: !readers.is_empty(),
            readers,
            unread,
            followers: atoms
                .iter()
                .filter(|atom| {
                    atom.enabled
                        && (atom.channel.as_deref() == Some(path)
                            || atom.follows.iter().any(|c| c == path))
                })
                .map(|atom| atom.id.as_str())
                .collect(),
        }
    }

    fn guests(&self) -> Vec<Principal> {
        self.state
            .config
            .tokens
            .iter()
            .filter(|token| !token.principal.owner)
            .map(|token| token.principal.clone())
            .collect()
    }

    fn overview(&self) -> Value {
        let mut unread = HashMap::<&str, usize>::new();
        let mut mentions = 0;
        let mut tasks = 0;
        for message in self
            .state
            .messages
            .values()
            .filter(|message| !message.deleted && !self.state.archived(&message.channel))
        {
            if self.unread(message) {
                *unread.entry(&message.channel).or_default() += 1;
                mentions += usize::from(self.mentioned(message));
            }
            tasks += usize::from(message.task.as_ref().is_some_and(|task| !task.finished()));
        }
        let guests = self.guests();
        let mut channels: Vec<_> = self
            .state
            .channels
            .keys()
            .map(|path| {
                self.channel(
                    path,
                    unread.get(path.as_str()).copied().unwrap_or(0),
                    &guests,
                )
            })
            .collect();
        // Read here alone, so a bad order file costs the sidebar its order and nothing else.
        let order = super::order::Order::read(self.engine);
        let sidebar = super::order::Sidebar::new(self.state, order.as_ref());
        channels.sort_by_key(|channel| sidebar.key(channel.path, channel.atom_id.is_some()));
        let mut inbox = 0;
        let mut threads = 0;
        for root in self.roots().filter(|root| !root.settled) {
            inbox += usize::from(self.inbox_activity(root).is_some_and(|(unread, _)| unread));
            threads += usize::from(self.participates(root));
        }
        json!({
            "state": "on",
            "owner": super::profile::owner_view(&self.engine.owner, &self.owner),
            "channels": channels,
            "counts": { "inbox": inbox, "threads": threads, "mentions": mentions, "tasks": tasks },
        })
    }

    fn feed(&self, channel: &str, before: Option<&str>, limit: Option<usize>) -> Result<Value> {
        if !self.state.channels.contains_key(channel) {
            bail!("That Board channel does not exist.");
        }
        let edge = before.map(cursor).transpose()?.unwrap_or(u64::MAX);
        let limit = page_size(limit);
        let mut roots: Vec<_> = self
            .all_roots()
            .filter(|root| root.channel == channel && root.id < edge)
            .collect();
        roots.sort_unstable_by_key(|root| std::cmp::Reverse(root.id));
        let more = roots.len() > limit;
        roots.truncate(limit);
        let before = more
            .then(|| roots.last().map(|root| root.id.to_string()))
            .flatten();
        let posts: Vec<_> = roots
            .into_iter()
            .rev()
            .map(|root| self.post(root))
            .collect();
        let mut feed = json!({ "posts": posts });
        if let Some(before) = before {
            feed["before"] = json!(before);
        }
        if let Some(last_read) = self.read.channels.get(channel) {
            feed["lastRead"] = json!(last_read.to_string());
        }
        Ok(feed)
    }

    fn thread(&self, id: &str) -> Result<Value> {
        let root = self.root(id)?;
        let replies: Vec<_> = self
            .replies(root.id)
            .map(|reply| self.post(reply))
            .collect();
        Ok(json!({ "root": self.post(root), "replies": replies }))
    }

    fn inbox(&self, after: Option<&str>, limit: Option<usize>) -> Result<Value> {
        let edge = after.map(inbox_cursor).transpose()?;
        let limit = page_size(limit);
        let mut entries: Vec<_> = self
            .roots()
            .filter(|root| !root.settled)
            .filter_map(|root| {
                let (unread, latest) = self.inbox_activity(root)?;
                let key = (unread, latest.unwrap_or(root).id);
                edge.is_none_or(|edge| key < edge)
                    .then_some((key, root, latest))
            })
            .collect();
        entries.sort_unstable_by_key(|entry| std::cmp::Reverse(entry.0));
        let more = entries.len() > limit;
        entries.truncate(limit);
        let mut page = json!({ "rows": entries.iter().map(|((unread, _), root, latest)| {
            let mut post = self.post(root);
            post.unread = *unread;
            let mut row = json!({ "root": post });
            if let Some(latest) = latest {
                row["latest"] = json!(self.post(latest));
            }
            row
        }).collect::<Vec<_>>() });
        if let Some(((unread, activity), _, _)) = entries.last().filter(|_| more) {
            page["cursor"] = json!(format!("{}:{activity}", u8::from(*unread)));
        }
        Ok(page)
    }

    fn threads(&self, settled: bool) -> Value {
        let mut cards: Vec<_> = self
            .roots()
            .filter(|root| root.settled == settled && (settled || self.participates(root)))
            .map(|root| {
                let replies: Vec<_> = self.replies(root.id).collect();
                let activity = replies.last().map_or(root.id, |reply| reply.id);
                (activity, root, replies)
            })
            .collect();
        cards.sort_unstable_by_key(|card| std::cmp::Reverse(card.0));
        json!(cards
            .into_iter()
            .map(|(_, root, replies)| {
                let hidden = replies.len().saturating_sub(1);
                let latest: Vec<_> = replies[hidden..]
                    .iter()
                    .map(|reply| self.post(reply))
                    .collect();
                json!({ "root": self.post(root), "latest": latest, "hidden": hidden })
            })
            .collect::<Vec<_>>())
    }

    fn mentions(&self) -> Value {
        let mut messages: Vec<_> = self
            .state
            .messages
            .values()
            .filter(|message| self.mentioned(message) && !self.state.archived(&message.channel))
            .collect();
        messages.sort_unstable_by_key(|message| std::cmp::Reverse(message.id));
        json!(messages
            .into_iter()
            .map(|message| self.post(message))
            .collect::<Vec<_>>())
    }

    fn tasks(&self, channel: Option<&str>) -> Value {
        let mut messages: Vec<_> = self
            .state
            .messages
            .values()
            .filter(|message| {
                message.task.is_some()
                    && match channel {
                        Some(path) => path == message.channel,
                        None => !self.state.archived(&message.channel),
                    }
            })
            .collect();
        messages.sort_unstable_by_key(|message| std::cmp::Reverse(message.id));
        json!(messages
            .into_iter()
            .filter_map(|message| self.task(message))
            .collect::<Vec<_>>())
    }

    fn task_detail(&self, id: &str) -> Result<Value> {
        let message = self.message(id)?;
        let task = self
            .task(message)
            .context("That message is not a Board task.")?;
        let history = self.task_history(message);
        Ok(json!({ "task": task, "history": history }))
    }

    fn task_history(&self, task: &'a Message) -> Vec<Post<'a>> {
        let mut history: Vec<Post<'a>> = Vec::new();
        let mut renewals = 0;
        for id in self.state.history.get(&task.id).into_iter().flatten() {
            let record = &self.state.records[(*id - 1) as usize];
            if !record.kind.starts_with("task.") {
                continue;
            }
            let actor = record.payload["by"]["actor"].as_str();
            let author = actor
                .map(|id| self.author(id))
                .unwrap_or_else(|| self.author(&format!("{}+{PROFILE}", self.engine.owner.id)));
            let note = |field: &str| {
                record.payload[field]
                    .as_str()
                    .filter(|note| !note.is_empty())
            };
            if record.kind == "task.renewed" {
                renewals += 1;
                if renewals > 1 {
                    if let Some(last) = history.last_mut() {
                        last.id = id.to_string();
                        last.created_at = &record.created_at;
                        last.text = format!("Lease renewed {renewals} times");
                    }
                    continue;
                }
            } else {
                renewals = 0;
            }
            let text = match record.kind.as_str() {
                "task.created" => format!("Created by {}", author.name),
                "task.claimed" => format!(
                    "Claimed by {} · claim {}@{}",
                    author.name, task.id, record.payload["epoch"]
                ),
                "task.renewed" => "Lease renewed".into(),
                "task.expired" => "Lease expired. Back to ready.".into(),
                "task.released" => "Claim released. Back to ready.".into(),
                "task.blocked" => note("reason").unwrap_or("Task held.").to_owned(),
                "task.unblocked" => "Task unblocked.".into(),
                "task.completed" => "Task completed.".into(),
                "task.failed" => note("reason").unwrap_or("Task failed.").to_owned(),
                "task.canceled" => note("reason").unwrap_or("Task canceled.").to_owned(),
                "task.reopened" => "Task reopened.".into(),
                "task.needs_changed" => "Dependencies changed.".into(),
                "task.assigned" => "Assignee changed.".into(),
                "task.ready" => "Task ready.".into(),
                _ => continue,
            };
            history.push(Post {
                id: id.to_string(),
                channel: &task.channel,
                text,
                labels: &task.labels,
                author,
                created_at: &record.created_at,
                re: Some(task.id.to_string()),
                task: None,
                reply_count: 0,
                reply_authors: vec![],
                last_reply_at: None,
                unread: false,
                settled: false,
                reactions: vec![],
                links: vec![],
                ask: None,
                attachments: vec![],
            });
        }
        history
    }
}

fn pr_number(target: &str) -> Option<u64> {
    let path = target.strip_prefix("https://github.com/")?;
    let mut parts = path.split('/');
    parts.next().filter(|part| !part.is_empty())?;
    parts.next().filter(|part| !part.is_empty())?;
    if parts.next() != Some("pull") {
        return None;
    }
    parts.next()?.split(['#', '?']).next()?.parse().ok()
}

fn cursor(value: &str) -> Result<u64> {
    index_of(value).context("That Board cursor is invalid.")
}

fn inbox_cursor(value: &str) -> Result<(bool, u64)> {
    match value.split_once(':') {
        Some(("0", value)) => Ok((false, cursor(value)?)),
        Some(("1", value)) => Ok((true, cursor(value)?)),
        _ => bail!("That Board inbox cursor is invalid."),
    }
}

fn page_size(limit: Option<usize>) -> usize {
    limit.unwrap_or(50).clamp(1, 200)
}

impl Engine {
    fn mark_read(&self, channel: Option<&str>, thread_id: Option<&str>, up_to: &str) -> Result<()> {
        let at = cursor(up_to)?;
        let state = self.lock();
        let caller = Caller::new(self.owner.clone(), None);
        let thread = thread_id
            .map(|id| self.readable(&state, &caller, id))
            .transpose()?;
        let path = channel
            .or_else(|| thread.map(|message| message.channel.as_str()))
            .context("Choose a Board channel or thread to mark as read.")?;
        if !state.channels.contains_key(path) {
            bail!("That Board channel does not exist.");
        }
        if thread.is_some_and(|thread| thread.channel != path) {
            bail!("That thread is in a different Board channel.");
        }
        if at != 0
            && !state.messages.get(&at).is_some_and(|message| {
                message.channel == path
                    && thread.is_none_or(|thread| thread.root() == message.root())
            })
        {
            bail!("That read position is outside the Board conversation.");
        }
        let mut read = Read::load(self)?;
        let previous = if let Some(thread) = thread {
            read.threads.entry(thread.root()).or_default()
        } else {
            read.channels.entry(path.into()).or_default()
        };
        if *previous < at {
            *previous = at;
            read.save(self)?;
            self.changed([path.to_owned()]);
        }
        Ok(())
    }

    fn ui_post(&self, channel: &str, text: &str, labels: Option<Labels>, attachments: &[String]) -> Result<String> {
        let owner = Caller::new(self.owner.clone(), None);
        let result = self.post(
            &owner,
            &json!({ "channel": channel, "text": text, "labels": labels, "attachments": attachments }),
        )?;
        answer_id(&result, "message")
    }

    fn ui_reply(&self, id: &str, text: &str, also_post: bool, attachments: &[String]) -> Result<String> {
        let owner = Caller::new(self.owner.clone(), None);
        if also_post {
            return Ok(self.reply_with_copy(&owner, id, text, attachments)?.to_string());
        }
        let result = self.post(&owner, &json!({ "re": id, "text": text, "attachments": attachments }))?;
        answer_id(&result, "message")
    }

    fn ui_react(&self, id: &str, emoji: &str, on: bool) -> Result<()> {
        let owner = Caller::new(self.owner.clone(), None);
        self.react(&owner, id, &json!({ "emoji": emoji, "remove": !on }))?;
        Ok(())
    }

    fn make_task(&self, id: &str) -> Result<String> {
        let owner = Caller::new(self.owner.clone(), None);
        let state = self.lock();
        let message = self.readable(&state, &owner, id)?;
        if message.deleted {
            bail!("That Board message was deleted.");
        }
        if message.task.is_some() {
            return Ok(message.id.to_string());
        }
        let body = if message.re.is_some() {
            let attachments: Vec<_> = message
                .attachments
                .iter()
                .filter_map(|item| item["id"].as_str())
                .collect();
            json!({ "channel": message.channel, "text": message.text, "labels": message.labels, "attachments": attachments, "id": format!("carbon-task-from-{}", message.id) })
        } else {
            json!({ "re": id })
        };
        drop(state);
        match self.create_task(&owner, &body) {
            Ok(result) => answer_id(&result, "task"),
            Err(error) if error.code == "already_a_task" => Ok(id.to_owned()),
            Err(error) => Err(error.into()),
        }
    }

    fn ui_create_channel(&self, path: &str) -> Result<()> {
        self.create_private_channel(&Caller::new(self.owner.clone(), None), path)?;
        Ok(())
    }
}

fn answer_id(answer: &Value, key: &str) -> Result<String> {
    Ok(answer[key]["id"]
        .as_str()
        .context("Carbon Board did not return the saved message.")?
        .to_owned())
}

fn engine() -> Result<std::sync::Arc<Engine>> {
    super::engine().context("Carbon Board is unavailable. Check the Carbon server log.")
}

fn with_view<T>(
    engine: &Engine,
    metadata: &Metadata,
    read: impl FnOnce(&View<'_>) -> Result<T>,
) -> Result<T> {
    let state = engine.lock();
    read(&View::new(engine, &state, metadata)?)
}

/// Gives the sidebar its channels and counts in a single Board snapshot.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_overview() -> Result<Value, Fail> {
    let empty = |state, owner| json!({ "state": state, "owner": owner, "channels": [], "counts": { "inbox": 0, "threads": 0, "mentions": 0, "tasks": 0 } });
    let Some(engine) = super::engine() else {
        // No board, so no saved profile to read: the owner as the login names them.
        let owner = super::profile::owner_view(&Principal::owner(), &Default::default());
        let empty = |state| empty(state, owner.clone());
        let Some(error) = super::start_error() else {
            return Ok(empty("off"));
        };
        let mut overview = empty("error");
        overview["detail"] = json!(error);
        return Ok(overview);
    };
    let metadata = Metadata::load().await;
    match with_view(&engine, &metadata, |view| Ok(view.overview())) {
        Ok(overview) => Ok(overview),
        Err(error) => {
            let mut overview = empty("error", engine.owner_view());
            overview["detail"] = json!(error.to_string());
            Ok(overview)
        }
    }
}

/// The Board owner's saved profile, `{ name, avatar }`, for Settings to edit.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_owner_profile() -> Result<super::profile::Profile, Fail> {
    Ok(engine()?.owner_profile())
}

/// Saves the owner's profile as the owner acting directly, and pushes it to every client.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_owner_profile_set(
    name: String,
    avatar: Option<String>,
) -> Result<super::profile::Profile, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    Ok(engine
        .set_owner_profile(&owner, &json!({ "name": name, "avatar": avatar }))
        .map_err(anyhow::Error::from)?)
}

/// Saves a device's locally kept profile only if the server never had one, and
/// answers `{ adopted, owner }`, so a one-time move never overwrites or revives one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_owner_profile_adopt(name: String, avatar: Option<String>) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    let (adopted, _) = engine
        .adopt_owner_profile(&owner, &json!({ "name": name, "avatar": avatar }))
        .map_err(anyhow::Error::from)?;
    Ok(json!({ "adopted": adopted, "owner": engine.owner_view() }))
}

/// Moves a channel just before `before` in the sidebar, or last, and answers the new
/// overview. The order lives on the server, so every client draws the same list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_channel_move(path: String, before: Option<String>) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    super::archive::move_channel(&engine, &owner, &path, before.as_deref())
        .await
        .map_err(anyhow::Error::from)?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| Ok(view.overview()))?)
}

/// Pages older roots into the channel stream without pulling their replies.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_feed(
    channel: String,
    before: Option<String>,
    limit: Option<usize>,
) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| {
        view.feed(&channel, before.as_deref(), limit)
    })?)
}

/// Opens the same thread from its root or any reply.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_thread(id: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| view.thread(&id))?)
}

/// Writes the shared thread state as the Board owner.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_set_thread_settled(id: String, settled: bool) -> Result<(), Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    engine.set_thread_settled(&owner, &id, settled).map_err(anyhow::Error::from)?;
    Ok(())
}

/// Writes as the owner so the human's message can wake a following Atom.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_post(
    channel: String,
    text: String,
    labels: Option<Labels>,
    attachments: Option<Vec<String>>,
) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    let id = engine.ui_post(&channel, &text, labels, &attachments.unwrap_or_default())?;
    Ok(with_view(&engine, &metadata, |view| {
        Ok(json!(view.post(view.message(&id)?)))
    })?)
}

/// Keeps an optional channel copy in the same write as the reply.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_reply(
    id: String,
    text: String,
    also_post: bool,
    attachments: Option<Vec<String>>,
) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    let id = engine.ui_reply(&id, &text, also_post, &attachments.unwrap_or_default())?;
    Ok(with_view(&engine, &metadata, |view| {
        Ok(json!(view.post(view.message(&id)?)))
    })?)
}

/// Sets the owner's reaction without touching anyone else's.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_react(id: String, emoji: String, on: bool) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    engine.ui_react(&id, &emoji, on)?;
    Ok(with_view(&engine, &metadata, |view| {
        Ok(json!(view.post(view.message(&id)?)))
    })?)
}

/// Advances the owner's read position, even when two windows read out of order.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_mark_read(
    channel: Option<String>,
    thread_id: Option<String>,
    up_to: String,
) -> Result<(), Fail> {
    engine()?.mark_read(channel.as_deref(), thread_id.as_deref(), &up_to)?;
    Ok(())
}

/// Puts unread threads first, then orders each group by latest post.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_inbox(
    cursor: Option<String>,
    limit: Option<usize>,
) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| {
        view.inbox(cursor.as_deref(), limit)
    })?)
}

/// Keeps settled history separate from threads the owner participates in.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_threads(settled: Option<bool>) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| Ok(view.threads(settled.unwrap_or(false))))?)
}

/// Collects the posts and replies that mention the owner.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_mentions() -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| Ok(view.mentions()))?)
}

/// Reads the task board, optionally scoped to one channel.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_tasks(channel: Option<String>) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| {
        Ok(view.tasks(channel.as_deref()))
    })?)
}

/// Joins the current task, its links and its thread history.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_task(id: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    Ok(with_view(&engine, &metadata, |view| view.task_detail(&id))?)
}

/// Promotes a root in place, or makes a task from the text of a reply.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_make_task(from_post_id: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    let id = engine.make_task(&from_post_id)?;
    Ok(with_view(&engine, &metadata, |view| {
        let task = view
            .task(view.message(&id)?)
            .context("That message is not a Board task.")?;
        Ok(json!(task))
    })?)
}

/// Protects the new channel from grants on its ancestors.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_create_channel(path: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let metadata = Metadata::load().await;
    engine.ui_create_channel(&path)?;
    Ok(with_view(&engine, &metadata, |view| {
        let unread = view
            .state
            .messages
            .values()
            .filter(|message| message.channel == path && view.unread(message))
            .count();
        Ok(json!(view.channel(&path, unread, &view.guests())))
    })?)
}

/// What deleting a channel would take with it, and who uses it, for the confirm
/// and for a restored channel's Follow again and Resume notes.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_channel_impact(path: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    Ok(super::archive::impact(&engine, &owner, &path).await.map_err(anyhow::Error::from)?)
}

/// Delete in the channel menu: archives the channel for 30 days.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_archive_channel(path: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    Ok(super::archive::archive(&engine, &owner, &path).await.map_err(anyhow::Error::from)?)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_restore_channel(path: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    Ok(super::archive::restore(&engine, &owner, &path).await.map_err(anyhow::Error::from)?)
}

/// Delete now in Archived: removes the channel for good.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_delete_channel(path: String) -> Result<Value, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    Ok(super::archive::delete(&engine, &owner, &path).await.map_err(anyhow::Error::from)?)
}

/// Attaches files from this machine's disk as the owner, ready to name in a post. Each
/// path answers on its own, so one file too large leaves the rest attached. A file stays
/// readable by the owner alone until a post carries it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_attach(paths: Vec<String>) -> Result<Vec<Value>, Fail> {
    let engine = engine()?;
    let owner = Caller::new(engine.owner.clone(), None);
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        match attach_file(&engine, &owner, &path).await {
            Ok(mut view) => {
                view["source"] = json!(path);
                out.push(view);
            }
            Err(error) => out.push(json!({ "path": path, "error": error })),
        }
    }
    Ok(out)
}

/// Uploads one file off this machine's disk as `caller`, typed and previewed as the
/// composer's are, and answers the file as a post row draws it. The composer and
/// `carbon board --attach` both come through here, so both store the same thing.
pub(crate) async fn attach_file(engine: &std::sync::Arc<Engine>, caller: &Caller, path: &str) -> Result<Value, String> {
    let described = crate::attachments::read_attachments(vec![path.to_owned()]).await;
    let file = described.first().ok_or("This isn't a file Carbon can attach.")?;
    let source = std::path::PathBuf::from(path);
    let upload = {
        // The attachment reader types images alone; a PDF needs its type for a preview and for `/file`.
        let kind = file.mime_type.clone().unwrap_or_else(|| crate::pages::assets::mime_type(&file.name).to_owned());
        let (engine, caller, name) = (engine.clone(), caller.clone(), file.name.clone());
        tokio::task::spawn_blocking(move || engine.upload_file(&caller, &source, Some(&name), Some(&kind))).await
    };
    let answer = match upload {
        Ok(Ok(answer)) => answer,
        Ok(Err(error)) => return Err(error.message),
        Err(error) => return Err(error.to_string()),
    };
    let meta = &answer["attachment"];
    if meta["type"] == "application/pdf" {
        if let Some(stored) = engine.attachment_path(meta["id"].as_str().unwrap_or_default()) {
            pdf_preview(&stored).await;
        }
    }
    Ok(json!(file_view(engine, meta)))
}

/// Keeps preview failure separate from attaching the original PDF.
async fn pdf_preview(file: &std::path::Path) {
    #[cfg(windows)]
    {
        let input = file.to_owned();
        let run = tokio::task::spawn_blocking(move || super::pdf_windows::render(&input));
        let preview: Result<()> = async {
            let rendered = tokio::time::timeout(std::time::Duration::from_secs(15), run)
                .await
                .context("render timed out")?;
            let bytes = rendered.context("render worker failed")??;
            crate::store::write_private_atomic(&preview_path(file), &bytes).context("save preview")
        }
        .await;
        if let Err(error) = preview {
            eprintln!("[board PDF preview] {error:#}");
        }
        return;
    }
    #[cfg(not(windows))]
    pdf_preview_unix(file).await;
}

#[cfg(not(windows))]
async fn pdf_preview_unix(file: &std::path::Path) {
    let out = preview_path(file);
    let mut command = if cfg!(target_os = "linux") {
        let mut pdf = tokio::process::Command::new("pdftoppm");
        pdf.args(["-png", "-singlefile", "-scale-to", "1200"])
            .arg(file)
            .arg(out.with_extension(""));
        pdf
    } else {
        let mut sips = tokio::process::Command::new("/usr/bin/sips");
        sips.args(["-s", "format", "png", "-Z", "1200"])
            .arg(file)
            .arg("--out")
            .arg(&out);
        sips
    };
    let run = command
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .status();
    if !matches!(tokio::time::timeout(std::time::Duration::from_secs(15), run).await, Ok(Ok(status)) if status.success()) {
        let _ = std::fs::remove_file(&out);
    }
}

/// What the composer's `@`/`#` picker offers for a query, across every kind of Carbon thing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_references(query: String) -> Result<Vec<super::refs::Reference>, Fail> {
    Ok(super::refs::search(&query).await)
}

/// Returns a claimed task to the pool. The worker's former lease is spent.
#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn board_release_task(id: String) -> Result<(), Fail> {
    engine()?
        .release_as_owner(&id)
        .map_err(anyhow::Error::from)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{board::scratch, sink::Sink};
    use std::sync::{Arc, Mutex};

    #[cfg(any(windows, target_os = "macos"))]
    #[tokio::test]
    async fn pdf_attachment_previews_the_first_page() -> Result<()> {
        let board = scratch::open();
        let source = board.dir.join("Résumé 1.pdf");
        let original = include_bytes!("../fixtures/board-preview.pdf");
        std::fs::write(&source, original)?;
        let file = attach_file(&board.engine, &board.user(), source.to_str().unwrap()).await.unwrap();
        assert_eq!(file["type"], "application/pdf");
        assert_eq!(std::fs::read(file["path"].as_str().unwrap())?, original);
        let bytes = std::fs::read(file["preview"].as_str().context("missing preview")?)?;
        let preview = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)?.to_rgb8();
        assert_eq!(preview.dimensions(), (1200, 600));
        // The first page is red and the second is blue.
        let [r, g, b] = preview.get_pixel(600, 300).0;
        assert!(r > 200 && g < 60 && b < 60, "unexpected color {r} {g} {b}");
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn pdf_attachment_previews_a_long_unicode_path() -> Result<()> {
        use std::os::windows::ffi::OsStrExt;

        let board = scratch::open();
        let mut folder = board.dir.clone();
        while folder.as_os_str().encode_wide().count() <= 260 {
            folder.push("project with nested attachments");
        }
        std::fs::create_dir_all(&folder)?;
        let source = folder.join("Résumé 東京.pdf");
        let original = include_bytes!("../fixtures/board-preview.pdf");
        std::fs::write(&source, original)?;
        pdf_preview(&source).await;
        let bytes = std::fs::read(preview_path(&source))?;
        let preview = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)?;
        assert_eq!((preview.width(), preview.height()), (1200, 600));
        assert_eq!(std::fs::read(source)?, original);
        Ok(())
    }

    #[tokio::test]
    async fn pdf_attachment_survives_preview_failure() -> Result<()> {
        let board = scratch::open();
        let source = board.dir.join("broken.pdf");
        let original = b"%PDF-1.4\n";
        std::fs::write(&source, original)?;
        let file = attach_file(&board.engine, &board.user(), source.to_str().unwrap()).await.unwrap();
        assert_eq!(file["type"], "application/pdf");
        assert!(file.get("preview").is_none());
        assert_eq!(std::fs::read(file["path"].as_str().unwrap())?, original);
        Ok(())
    }

    #[test]
    fn inbox_surfaces_replies_without_counting_handoff_copies() -> Result<()> {
        let board = scratch::open();
        let owner = board.user();
        let sender = Caller::new(owner.principal.clone(), Some("buildie".into()));
        let channel = "atoms/reviewie";
        let text = "Handoff from Buildie to Reviewie through Carbon:\n\nReview the release.";
        let handoff = answer_id(&board.engine.post(&sender, &json!({
            "channel": channel, "text": text, "id": "carbon-handoff-op-1",
        }))?, "message")?;
        let ordinary = answer_id(&board.engine.post(&sender, &json!({
            "channel": channel, "text": text, "id": "ordinary-post",
        }))?, "message")?;

        let reopened = Engine::open(&board.dir, owner.principal.clone())?;
        let metadata = Metadata::default();
        with_view(&reopened, &metadata, |view| {
            assert_eq!(view.feed(channel, None, None)?["posts"][0]["id"], handoff);
            assert_eq!(view.overview()["counts"]["inbox"], 1);
            let inbox = view.inbox(None, Some(1))?;
            assert_eq!(inbox["rows"][0]["root"]["id"], ordinary);
            assert!(inbox.get("cursor").is_none());
            Ok(())
        })?;

        reopened.ui_reply(&handoff, "I'll follow up.", false, &[])?;
        with_view(&reopened, &metadata, |view| {
            assert_eq!(view.overview()["counts"]["inbox"], 1);
            let inbox = view.inbox(None, None)?;
            assert_eq!(inbox["rows"][1]["root"]["id"], handoff);
            assert_eq!(inbox["rows"][1]["root"]["unread"], false);
            Ok(())
        })?;

        let reply = answer_id(&reopened.post(&sender, &json!({
            "re": handoff, "text": "The release is ready.",
        }))?, "message")?;
        with_view(&reopened, &metadata, |view| {
            assert_eq!(view.overview()["counts"]["inbox"], 2);
            let inbox = view.inbox(None, None)?;
            assert_eq!(inbox["rows"][0]["root"]["id"], handoff);
            assert_eq!(inbox["rows"][0]["root"]["unread"], true);
            assert_eq!(inbox["rows"][0]["latest"]["id"], reply);
            Ok(())
        })
    }

    #[test]
    fn a_bad_order_file_costs_the_order_alone_and_a_move_reports_it() {
        use std::collections::HashSet;
        let board = scratch::open();
        let root = board.say("news", "Launch notes");
        board.say("alpha", "hello");
        let metadata = Metadata::default();
        let file = board.dir.join("order.json");
        let reads_work = |engine: &Engine| {
            with_view(engine, &metadata, |view| {
                let overview = view.overview();
                assert_eq!(overview["state"], "on");
                assert_eq!(overview["channels"][0]["path"], "alpha", "lists by path");
                assert_eq!(view.feed("news", None, None)?["posts"][0]["id"], root);
                assert_eq!(view.thread(&root)?["root"]["id"], root);
                view.inbox(None, None)?;
                view.tasks(None);
                Ok(())
            })
            .unwrap();
        };
        let me = board.user();
        let none = HashSet::new();

        std::fs::write(&file, b"{not json").unwrap();
        reads_work(&board.engine);
        board.engine.move_channel(&me, "alpha", None, &none).expect("a move replaces a file that doesn't parse");
        with_view(&board.engine, &metadata, |view| {
            assert_eq!(view.overview()["channels"][1]["path"], "alpha");
            Ok(())
        })
        .unwrap();

        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        reads_work(&board.engine);
        assert!(board.engine.move_channel(&me, "alpha", None, &none).is_err(), "an unreadable order is never overwritten");
        std::fs::remove_dir(&file).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&board.dir, std::fs::Permissions::from_mode(0o500)).unwrap();
            let unwritable = board.engine.move_channel(&me, "news", None, &none);
            std::fs::set_permissions(&board.dir, std::fs::Permissions::from_mode(0o700)).unwrap();
            assert!(unwritable.is_err(), "a failed write is reported");
        }
        reads_work(&board.engine);
    }

    #[test]
    fn read_positions_survive_reopen_and_never_advance_into_another_conversation() {
        let board = scratch::open();
        let owner = board.user();
        let carbon = Caller::new(owner.principal.clone(), Some(PROFILE.into()));
        let root = board.say("news", "Owner starts a discussion");
        let other = board.say("private", "Another conversation");
        let note = board
            .engine
            .post(
                &carbon,
                &json!({ "channel": "news", "text": "Unread root" }),
            )
            .unwrap();
        let note = answer_id(&note, "message").unwrap();
        let reply = board
            .engine
            .post(&carbon, &json!({ "re": root, "text": "Unread reply" }))
            .unwrap();
        let reply = answer_id(&reply, "message").unwrap();

        let metadata = Metadata::default();
        let overview = || with_view(&board.engine, &metadata, |view| Ok(view.overview())).unwrap();
        assert_eq!(
            overview()["counts"],
            json!({ "inbox": 2, "threads": 2, "mentions": 0, "tasks": 0 })
        );
        assert_eq!(overview()["channels"][0]["unread"], 2);
        let before = board.engine.head();
        assert!(board.engine.mark_read(Some("news"), None, &other).is_err());
        assert!(board.engine.mark_read(None, Some(&root), &note).is_err());
        board.engine.mark_read(None, Some(&root), &reply).unwrap();
        board.engine.mark_read(None, Some(&root), &root).unwrap();
        assert_eq!(overview()["counts"]["inbox"], 1);
        assert_eq!(overview()["channels"][0]["unread"], 1);
        board.engine.mark_read(Some("news"), None, &note).unwrap();
        board.engine.mark_read(Some("news"), None, &root).unwrap();
        assert_eq!(board.engine.head(), before);

        let reopened = Engine::open(&board.dir, owner.principal).unwrap();
        with_view(&reopened, &metadata, |view| {
            assert_eq!(view.feed("news", None, None)?["lastRead"], note);
            assert_eq!(view.thread(&root)?["replies"][0]["unread"], false);
            assert_eq!(view.overview()["channels"][0]["unread"], 0);
            assert_eq!(view.overview()["counts"]["threads"], 2);
            Ok(())
        })
        .unwrap();
    }

    #[tokio::test]
    async fn folded_views_join_atom_profiles_guest_reactions_and_run_links() {
        let board = scratch::open();
        let engine = &board.engine;
        let owner = board.user();
        let task = engine
            .ui_post(
                "news",
                "Check the release\nDetails",
                Some([("area".into(), "web".into())].into()),
                &[],
            )
            .unwrap();
        assert_eq!(engine.make_task(&task).unwrap(), task);
        engine.ui_create_channel("atoms/buildie").unwrap();
        let atom = Caller::new(owner.principal.clone(), Some("buildie".into()));
        let guest = Caller::new(Principal::guest("Bea").unwrap(), None);
        engine.issue(guest.principal.clone(), "Bea").unwrap();
        engine.create_grants(&owner, &[json!({
            "principals": [{ "kind": "user", "userId": guest.principal.id }], "can": { "news": ["read", "post", "react"] }
        })]).unwrap();
        let first = engine.post(&atom, &json!({
            "re": task, "text": "For @ada, see https://github.com/acme/app/pull/42. Code: `@[local:user:ada]`."
        })).unwrap();
        let first_id = answer_id(&first, "message").unwrap();
        engine
            .post(&guest, &json!({ "re": task, "text": "I reviewed it." }))
            .unwrap();
        let copy = engine.ui_reply(&task, "Thanks", true, &[]).unwrap();
        let copied_root = (index_of(&copy).unwrap() + 1).to_string();
        engine
            .react(&guest, &first_id, &json!({ "emoji": "eyes" }))
            .unwrap();
        engine.ui_react(&first_id, "eyes", true).unwrap();

        let metadata = Metadata {
            atoms: vec![BoardAtom {
                id: "atom-1".into(),
                name: "Buildie".into(),
                profile: "buildie".into(),
                channel: Some("atoms/buildie".into()),
                follows: vec!["news".into()],
                enabled: true,
            }],
            runs: vec![BoardRun {
                id: "run-1".into(),
                message_id: task.clone(),
                reply_id: Some(first_id.clone()),
                session_id: Some("session-1".into()),
                detail: None,
                task: true,
            }],
        };
        with_view(engine, &metadata, |view| {
            let overview = view.overview();
            assert_eq!(overview["channels"][0]["path"], "news");
            assert_eq!(overview["channels"][0]["readers"], json!(["Bea"]));
            assert_eq!(overview["channels"][0]["followers"], json!(["atom-1"]));
            assert_eq!(overview["channels"][1]["atomId"], "atom-1");
            assert_eq!(overview["channels"][1]["shared"], false);

            let feed = view.feed("news", None, Some(1))?;
            assert_eq!(feed["posts"][0]["id"], copied_root);
            assert_eq!(feed["posts"][0]["author"]["kind"], "owner");
            assert_eq!(
                view.feed("news", feed["before"].as_str(), Some(1))?["posts"][0]["id"],
                task
            );
            let thread = view.thread(&first_id)?;
            assert_eq!(thread["root"]["replyCount"], 3);
            assert_eq!(thread["root"]["replyAuthors"][0]["kind"], "owner");
            assert_eq!(thread["root"]["replyAuthors"][1]["kind"], "person");
            assert_eq!(thread["root"]["replyAuthors"][2]["id"], "atom-1");
            let reply = &thread["replies"][0];
            assert_eq!(reply["author"]["name"], "Buildie");
            assert_eq!(reply["author"]["via"], "ada");
            assert_eq!(
                reply["text"],
                "For @ada, see https://github.com/acme/app/pull/42. Code: `@[local:user:ada]`."
            );
            assert_eq!(
                reply["reactions"],
                json!([{ "emoji": "eyes", "count": 2, "mine": true }])
            );
            assert_eq!(reply["links"][2]["kind"], "pr");
            assert_eq!(
                reply["links"][2]["target"],
                "https://github.com/acme/app/pull/42"
            );
            assert_eq!(view.mentions()[0]["id"], first_id);

            let inbox = view.inbox(None, Some(1))?;
            assert_eq!(inbox["rows"][0]["root"]["id"], task);
            assert_eq!(inbox["rows"][0]["latest"]["id"], copy);
            assert_eq!(
                view.inbox(inbox["cursor"].as_str(), Some(1))?["rows"][0]["root"]["id"],
                copied_root
            );
            assert_eq!(view.threads(false)[1]["hidden"], 2);
            assert_eq!(view.threads(false)[1]["latest"][0]["id"], copy);

            assert_eq!(view.tasks(Some("news"))[0]["runId"], "run-1");
            assert_eq!(view.tasks(Some("news"))[0]["sessionId"], "session-1");
            assert_eq!(view.tasks(Some("news"))[0]["title"], "Check the release");
            assert_eq!(view.tasks(Some("atoms/buildie")), json!([]));
            assert_eq!(
                view.task_detail(&task)?["history"][0]["text"],
                "Created by Ada"
            );
            Ok(())
        })
        .unwrap();

        engine.ui_react(&first_id, "eyes", false).unwrap();
        let promoted_reply = engine.make_task(&first_id).unwrap();
        assert_eq!(engine.make_task(&first_id).unwrap(), promoted_reply);
        with_view(engine, &metadata, |view| {
            assert_eq!(
                view.thread(&first_id)?["replies"][0]["reactions"],
                json!([{ "emoji": "eyes", "count": 1, "mine": false }])
            );
            assert_eq!(
                view.task_detail(&promoted_reply)?["task"]["createdBy"]["kind"],
                "owner"
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn private_creation_masks_an_inherited_grant_and_refuses_an_exact_guest_grant() {
        let board = scratch::open();
        let owner = board.user();
        let guest = Principal::guest("Bea").unwrap();
        board.engine.issue(guest.clone(), "Bea").unwrap();
        board
            .engine
            .create_grants(
                &owner,
                &[json!({
                    "principals": [{ "kind": "user", "userId": guest.id }],
                    "can": { "releases/": ["read"], "releases/shared": ["read"] }
                })],
            )
            .unwrap();
        board.engine.ui_create_channel("releases/private").unwrap();
        assert!(board.engine.readers("releases/private").is_empty());

        let head = board.engine.head();
        assert!(board.engine.ui_create_channel("releases/shared").is_err());
        let state = board.engine.lock();
        assert!(!state.channels.contains_key("releases/shared"));
        assert_eq!(state.head(), head);
    }

    #[test]
    fn the_overview_and_the_owners_posts_carry_the_owner_profile() {
        let board = scratch::open();
        let engine = &board.engine;
        let owner = board.user();
        engine.ui_create_channel("news").unwrap();
        let root = engine.ui_post("news", "Ship it", None, &[]).unwrap();
        engine.make_task(&root).unwrap();
        let atom = Caller::new(owner.principal.clone(), Some("buildie".into()));
        let reply = answer_id(&engine.post(&atom, &json!({ "re": root, "text": "On it" })).unwrap(), "message").unwrap();
        let metadata = Metadata::default();
        let read = |id: &str| with_view(engine, &metadata, |view| Ok((view.overview(), json!(view.post(view.message(id)?))))).unwrap();

        let (overview, post) = read(&root);
        assert_eq!(overview["owner"], json!({ "handle": "ada", "name": "Ada", "avatar": null }));
        assert_eq!((post["author"]["id"].clone(), post["author"]["name"].clone()), (json!("ada"), json!("Ada")));
        assert_eq!(read(&reply).1["author"]["via"], "ada");

        let avatar = crate::board::profile::tests::png(16, 16);
        engine.set_owner_profile(&owner, &json!({ "name": "Ada Byron", "avatar": avatar })).unwrap();
        let (overview, post) = read(&root);
        assert_eq!(overview["owner"], json!({ "handle": "ada", "name": "Ada Byron", "avatar": avatar }));
        assert_eq!(post["author"], json!({ "kind": "owner", "id": "ada", "name": "Ada Byron", "handle": "@ada" }));
        assert_eq!(post["task"]["createdBy"]["name"], "Ada Byron");
        assert_eq!(read(&reply).1["author"]["via"], "Ada Byron");
    }

    #[tokio::test]
    async fn board_writes_emit_once_and_release_fences_out_the_old_claim() {
        use crate::board::backend::{reason, Board};
        let board = scratch::open();
        let got = Arc::new(Mutex::new(Vec::new()));
        let captured = got.clone();
        let sink = Sink::new(move |event, payload| {
            captured.lock().unwrap().push((event.to_owned(), payload));
        });
        board.engine.sink.set(sink).unwrap();
        let engine = &board.engine;
        engine.ui_create_channel("news").unwrap();
        let root = board.say("news", "Task");
        engine.make_task(&root).unwrap();
        let claim = board
            .board
            .as_profile("buildie")
            .claim(&root)
            .await
            .unwrap();
        engine.release_as_owner(&root).unwrap();
        let error = board
            .board
            .as_profile("buildie")
            .complete(&root, &claim.lease, "Old result")
            .await
            .unwrap_err();
        assert_eq!(reason(&error), Some("claim_lost"));
        engine.ui_reply(&root, "Copied reply", true, &[]).unwrap();
        engine.mark_read(Some("news"), None, &root).unwrap();
        engine.fail_writes(true);
        assert!(engine.ui_reply(&root, "Never saved", true, &[]).is_err());
        engine.fail_writes(false);
        let events = got.lock().unwrap();
        assert_eq!(
            events.as_slice(),
            vec![
                (
                    super::super::CHANGED.to_owned(),
                    json!({ "channels": ["news"] })
                );
                7
            ]
        );
    }
}
