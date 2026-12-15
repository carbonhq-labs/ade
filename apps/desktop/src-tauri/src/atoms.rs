//! Atoms: always-on bots. Each is one endless session running in its own folder
//! under `<home>/atoms/<id>/`, which holds its role (`AGENTS.md`) and its memory
//! (`memory/`, one fact per file). The server owns them, so routines keep firing
//! with the window closed. See docs/atoms.md.
pub(crate) mod asks;
pub(crate) mod board;
pub(crate) mod shared;
#[cfg(windows)]
pub(crate) mod windows_fs;
#[cfg(windows)]
mod check_windows;

use crate::{
    automations::Schedule,
    board::trigger::{Mode, Trigger as BoardTrigger},
    events::{AgentEvent, AgentEventPayload, ApprovalPolicy, MessageSender},
    harness::Harness,
    models::ModelId,
    orchestration, session,
    sink::Sink,
    store, Fail,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::Mutex,
};
use uuid::Uuid;

type Instant = DateTime<Utc>;

/// A check prints into the prompt it wakes, so its output is cut to this.
const CHECK_OUTPUT: usize = 4000;
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// What a check's stdout and stderr each keep; enough to hash and to show.
const CHECK_CAPTURE: usize = 64 * 1024;
/// How much of a check's output a routine's last run shows on the page.
const CHECK_SHOWN: usize = 300;
const RESET_PROMPT: &str = "This is a fresh chat. Read ATOM.md and AGENTS.md in your folder, run `ls memory/`, then say in one line that you are back.";
/// A memory file larger than this is listed but not sent to the page.
const MEMORY_FILE_MAX: u64 = 256 * 1024;
/// The favorites grid's size. The server refuses a 25th, so every client
/// draws the same grid whichever one asked.
const FAVORITES_MAX: usize = 24;
/// Sent after every saved change, so a client on the same server redraws the
/// order another one just moved instead of waiting for its next poll.
const ATOMS_CHANGED: &str = "atoms_changed";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Atom {
    id: String,
    /// Fallback only: the live name is `AGENTS.md`'s heading, which the Atom
    /// may rewrite itself while it learns its role.
    name: String,
    /// An explicit model or a seed for an automatically assigned look.
    look: String,
    harness: Harness,
    session_id: String,
    #[serde(default)]
    template: Option<String>,
    created: String,
    #[serde(default)]
    routines: Vec<Routine>,
    /// In the favorites grid. The grid and the list both read the order of
    /// `State::atoms`, each taking its own Atoms from it.
    #[serde(default)]
    favorite: bool,
    #[serde(default)]
    board: AtomBoard,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    reactions: MessageReactions,
}

type MessageReactions = BTreeMap<String, BTreeSet<MessageReaction>>;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MessageReaction {
    Thumbsup,
    Heart,
    Tada,
    Eyes,
    WhiteCheckMark,
    Rocket,
}

/// An Atom on Carbon Board. A record from before Board reads as switched on,
/// so an existing Atom gets its channel the first time the board is up.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AtomBoard {
    /// Follows its channel and the channels below. Off keeps the channel, and
    /// stops waking the Atom and making channels for it.
    #[serde(default = "yes")]
    enabled: bool,
    /// The private channel Carbon made for it, `atoms/<name>`.
    #[serde(default)]
    channel: Option<String>,
    /// The board `channel` was made on, so another board gets its own.
    #[serde(default)]
    on: Option<String>,
    /// Other channels it follows.
    #[serde(default)]
    follows: Vec<String>,
    #[serde(default)]
    follow_modes: BTreeMap<String, BoardFollowMode>,
    /// Where on the board's log each follow began. A followed channel's listener
    /// is shared and may still be draining a backlog, so a message at or before
    /// this never wakes the Atom. Follows from before this field have no entry
    /// and take everything.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    follow_from: BTreeMap<String, FollowFrom>,
    /// Follows Board took away when it archived their channel. Each stays as a note
    /// offering Follow again, until the user follows or unfollows that channel.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unfollowed: Vec<Unfollowed>,
}

/// A follow dropped because its channel was archived, with the mode to restore.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Unfollowed {
    channel: String,
    mode: BoardFollowMode,
    at: Instant,
}

/// A point on Carbon Board's log: messages after `after` are new to a follow.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FollowFrom {
    /// The log `after` counts in. Another log means the board was rebuilt
    /// after the follow, so everything on it is new to the Atom.
    generation: Option<String>,
    after: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BoardFollowMode {
    #[default]
    Mentions,
    Thread,
    All,
}

fn yes() -> bool {
    true
}

impl Default for AtomBoard {
    fn default() -> Self {
        Self { enabled: true, channel: None, on: None, follows: Vec::new(), follow_modes: BTreeMap::new(), follow_from: BTreeMap::new(), unfollowed: Vec::new() }
    }
}

impl AtomBoard {
    fn follow_mode(&self, channel: &str) -> Option<BoardFollowMode> {
        self.follows.iter().any(|c| c == channel).then(|| self.follow_modes.get(channel).copied().unwrap_or_default())
    }

    fn set_follow(&mut self, channel: String, follow: bool) -> Result<()> {
        ensure!(self.channel.as_deref() != Some(channel.as_str()), "That is this Atom's own channel.");
        // Either answer settles a follow archiving took away, so its note goes.
        let dropped = self.unfollowed.iter().position(|u| u.channel == channel).map(|i| self.unfollowed.remove(i));
        if !follow {
            self.follows.retain(|c| c != &channel);
            self.follow_modes.remove(&channel);
            self.follow_from.remove(&channel);
        } else if self.follow_mode(&channel).is_none() {
            ensure!(self.follows.len() < 20, "An Atom follows 20 channels at most.");
            self.follow_modes.insert(channel.clone(), dropped.map_or(BoardFollowMode::All, |u| u.mode));
            self.follows.push(channel);
        }
        Ok(())
    }

    /// Drops the follow of an archived `channel`, keeping a note to follow it again.
    fn drop_archived(&mut self, channel: &str, at: Instant) -> bool {
        let Some(mode) = self.follow_mode(channel) else { return false };
        self.follows.retain(|c| c != channel);
        self.follow_modes.remove(channel);
        self.follow_from.remove(channel);
        self.unfollowed.retain(|u| u.channel != channel);
        self.unfollowed.push(Unfollowed { channel: channel.to_owned(), mode, at });
        true
    }

    /// Marks where on the log the follow of `channel` began. Called as it is
    /// saved, which is when it joins the roster routing reads.
    fn start_follow(&mut self, channel: &str, from: Option<FollowFrom>) {
        if let Some(from) = from.filter(|_| self.follow_mode(channel).is_some()) {
            self.follow_from.insert(channel.to_owned(), from);
        }
    }

    /// Whether the message at log index `id`, on the log `generation` names,
    /// was already there when this Atom followed `channel`.
    fn predates_follow(&self, channel: &str, id: &str, generation: Option<&str>) -> bool {
        let (Some(from), Ok(id)) = (self.follow_from.get(channel), id.parse::<u64>()) else { return false };
        from.generation.as_deref() == generation && id <= from.after
    }

    /// Makes `channel` the Atom's own. A follow of it goes, since its own
    /// channel is always followed and `set_follow` refuses it: New Atom can
    /// list an unowned `atoms/<name>` the server then adopts.
    fn take_channel(&mut self, channel: &str, on: &str) {
        self.channel = Some(channel.to_owned());
        self.on = Some(on.to_owned());
        self.follows.retain(|c| c != channel);
        self.follow_modes.remove(channel);
        self.follow_from.remove(channel);
    }

    /// A new Atom's Board side with the follows picked as it was made, each
    /// saved through the panel's own follow and mode steps. `refuse` is the
    /// panel's archived check: the picker's channel list can be stale.
    fn with_follows(follows: &[NewFollow], refuse: impl Fn(&str) -> Result<()>) -> Result<Self> {
        let mut board = Self::default();
        for f in follows {
            let channel = board::normalize_channel(&f.channel)?;
            refuse(&channel)?;
            board.set_follow(channel.clone(), true)?;
            board.follow_modes.insert(channel, f.mode);
        }
        Ok(board)
    }
}

/// A channel picked in New Atom, and what wakes the Atom there.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewFollow {
    channel: String,
    mode: BoardFollowMode,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoutineSpec {
    name: String,
    prompt: String,
    schedule: Schedule,
    /// A shell command run in the Atom's folder. When set, the Atom wakes only
    /// when its output differs from the previous run's.
    #[serde(default)]
    check: Option<String>,
    /// Runs on Board messages instead of the clock, waking the Atom's own chat.
    /// The schedule is kept as the editor sent it and never fires.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    board: Option<BoardTrigger>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Routine {
    id: String,
    #[serde(flatten)]
    spec: RoutineSpec,
    enabled: bool,
    next_run: Option<Instant>,
    /// SHA-256 of the check's last output. Only a hash: the output itself can be
    /// large and is already in the prompt that reported it.
    #[serde(default, deserialize_with = "hash_or_none")]
    check_hash: Option<String>,
    #[serde(default)]
    last: Option<RoutineRun>,
    /// The Board channel whose archiving paused it. Cleared by resuming or editing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    paused_for: Option<crate::automations::ChannelPause>,
}

/// Builds before the SHA-256 saved a number here. Anything but a string reads
/// as no baseline, so the next run takes a fresh one instead of the whole
/// record failing to load.
fn hash_or_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match serde_json::Value::deserialize(d)? {
        serde_json::Value::String(s) => Some(s),
        _ => None,
    })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoutineRun {
    at: Instant,
    outcome: Outcome,
    detail: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    /// The prompt reached the Atom.
    Sent,
    /// A check's first run: its output is the baseline later runs compare to.
    Baseline,
    /// A check ran and printed what it printed last time.
    Unchanged,
    Failed,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    atoms: Vec<Atom>,
    /// Own channels of deleted Atoms not yet archived, saved with the removal itself so
    /// a stop, a Board not running or a failed write can't leave one live for good. The
    /// Board sweep retries each, and no Atom is given one meanwhile.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    retiring: Vec<String>,
}

/// What the page draws per Atom: the record joined with what its folder says.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AtomView {
    id: String,
    name: String,
    role: String,
    look: String,
    harness: Harness,
    session_id: String,
    folder: String,
    template: Option<String>,
    created: String,
    routines: Vec<Routine>,
    favorite: bool,
    /// Its channel, follows, profile and the listener's word on it.
    board: serde_json::Value,
    reactions: MessageReactions,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    /// Every Atom's folder sits under this, which is how the frontend keeps
    /// their sessions out of the Tasks sidebar, reset ones included.
    root: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    shared_folder: Option<String>,
    atoms: Vec<AtomView>,
    /// Carbon Board is up on this server.
    board: bool,
}

/// What the Board side reads of an Atom: its live name, settings and Board-triggered routines.
#[derive(Clone)]
pub(crate) struct Subject {
    id: String,
    session_id: String,
    name: String,
    board: AtomBoard,
    routines: Vec<BoardRoutine>,
}

#[derive(Clone)]
pub(crate) struct BoardRoutine {
    id: String,
    name: String,
    prompt: String,
    enabled: bool,
    trigger: BoardTrigger,
}

#[cfg(test)]
impl Subject {
    pub(crate) fn test(id: &str, name: &str) -> Self {
        Self { id: id.into(), session_id: format!("s-{id}"), name: name.into(), board: AtomBoard::default(), routines: vec![] }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemoryFile {
    /// Relative to the Atom's folder: `AGENTS.md` or `memory/<name>`.
    path: String,
    text: Option<String>,
    modified: Option<String>,
}

struct Service {
    home: PathBuf,
    state: Mutex<State>,
    sink: Sink,
    shared: Option<shared::Shared>,
    /// Routine ids with a run in flight, so Run now beside a scheduled run
    /// can't send the same prompt twice.
    running: std::sync::Mutex<HashSet<String>>,
}

/// A routine's claim on running; released when the run ends however it ends.
struct Running(&'static Service, String);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.running.lock().unwrap().remove(&self.1);
    }
}

fn claim_run(service: &'static Service, routine: &str) -> Option<Running> {
    service
        .running
        .lock()
        .unwrap()
        .insert(routine.to_owned())
        .then(|| Running(service, routine.to_owned()))
}
static SERVICE: OnceLock<Service> = OnceLock::new();
static ROSTER: Mutex<()> = Mutex::const_new(());
/// Held across a memory save's stamp check and its write, so two clients
/// saving one revision can't both pass the check.
static MEMORY_WRITE: Mutex<()> = Mutex::const_new(());

fn service() -> Result<&'static Service> {
    SERVICE
        .get()
        .context("Atoms could not start. Check the Carbon server log.")
}

/// Whether `session_id` is an Atom's own chat.
pub(crate) async fn is_atom(session_id: &str) -> bool {
    match SERVICE.get() {
        Some(service) => service.state.lock().await.atoms.iter().any(|a| a.session_id == session_id),
        None => false,
    }
}

pub(crate) async fn follow_agent(session_id: &str, harness: Harness) -> Result<()> {
    if !is_atom(session_id).await {
        return Ok(());
    }
    service()?.update(|state| {
        let atom = state.atoms.iter_mut().find(|a| a.session_id == session_id)
            .context("This Atom has changed conversations.")?;
        atom.harness = harness;
        Ok(())
    }).await
}

impl Service {
    fn path(&self) -> PathBuf {
        self.home.join("atoms.json")
    }

    fn root(&self) -> PathBuf {
        self.home.join("atoms")
    }

    fn folder(&self, id: &str) -> PathBuf {
        self.root().join(id)
    }

    fn shared_folder(&self) -> PathBuf {
        self.root().join("shared")
    }

    /// Failure leaves the in-memory state as it was.
    async fn update<T>(&self, edit: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
        let mut state = self.state.lock().await;
        let mut changed = state.clone();
        let result = edit(&mut changed)?;
        store::write_private_atomic(&self.path(), &serde_json::to_vec_pretty(&changed)?)?;
        *state = changed;
        let _ = self.sink.emit(ATOMS_CHANGED, ());
        Ok(result)
    }

    async fn atom(&self, id: &str) -> Result<Atom> {
        self.state
            .lock()
            .await
            .atoms
            .iter()
            .find(|a| a.id == id)
            .cloned()
            .context("That Atom no longer exists.")
    }
}

fn atom_mut<'a>(state: &'a mut State, id: &str) -> Result<&'a mut Atom> {
    state
        .atoms
        .iter_mut()
        .find(|a| a.id == id)
        .context("That Atom no longer exists.")
}

/// `# Name` on the first heading, the role on the first line of prose under it.
fn identity(agents_md: &str) -> (Option<String>, Option<String>) {
    let mut name = None;
    let mut role = None;
    for line in agents_md.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        if name.is_none() {
            if let Some(heading) = line.strip_prefix("# ") {
                name = Some(heading.trim().to_owned()).filter(|n| !n.is_empty());
                continue;
            }
        }
        if line.starts_with('#') || line.starts_with('(') {
            break;
        }
        role = Some(line.to_owned());
        break;
    }
    (name, role)
}

fn agents_md(name: &str) -> String {
    format!("# {name}\n\n(No role yet. Learn it from the user, then rewrite this file.)\n\n## Standing rules\n")
}

/// Carbon's half of the instructions, rewritten on every start so an update
/// reaches every Atom. Claude Code reads `CLAUDE.md`, which imports this and
/// `AGENTS.md`; Codex reads `AGENTS.md` alone, so the bootstrap prompt names
/// this file too.
fn atom_md(name: &str, folder: &Path) -> String {
    include_str!("atoms/ATOM.md")
        .replace("{name}", name)
        .replace("{folder}", &folder.display().to_string())
        .replace("{user}", &crate::board::access::Principal::owner().handle)
}

async fn write_guides(folder: &Path, name: &str) -> Result<()> {
    #[cfg(windows)]
    let _memory = windows_fs::Directory::private(&folder.join("memory"))?;
    #[cfg(not(windows))]
    tokio::fs::create_dir_all(folder.join("memory")).await?;
    write_private(&folder.join("ATOM.md"), atom_md(name, folder).as_bytes())?;
    write_private(&folder.join("CLAUDE.md"), b"@ATOM.md\n@AGENTS.md\n")?;
    Ok(())
}

/// Holds Windows ancestors still until the atomic write has landed.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    #[cfg(windows)]
    let _parent = windows_fs::Directory::private(path.parent().ok_or_else(|| std::io::Error::other("Missing parent directory."))?)?;
    store::write_private_atomic(path, bytes)
}

/// Keeps reads on the Windows handle whose reparse attributes were checked.
async fn read_private(path: &Path, limit: u64) -> std::io::Result<String> {
    #[cfg(windows)]
    {
        let path = path.to_owned();
        let bytes = tokio::task::spawn_blocking(move || windows_fs::read(&path, limit)).await??;
        String::from_utf8(bytes).map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
    }
    #[cfg(not(windows))]
    {
        let _ = limit;
        tokio::fs::read_to_string(path).await
    }
}

async fn read_identity(folder: &Path, fallback: &str) -> (String, String) {
    let text = read_private(&folder.join("AGENTS.md"), u64::MAX)
        .await
        .unwrap_or_default();
    let (name, role) = identity(&text);
    (
        name.unwrap_or_else(|| fallback.to_owned()),
        role.unwrap_or_default(),
    )
}

/// `roster.md` beside the folders: every Atom with its session id, and the
/// attached projects. A file rather than part of `ATOM.md`, since a session
/// reads its instructions once and Atoms come and go while it runs.
async fn write_roster(service: &Service) -> Result<()> {
    let atoms = service.state.lock().await.atoms.clone();
    let mut out = String::from(
        "# Atoms\n\nHand a request to another Atom with `carbon session send <session id> \"…\"`.\n\n",
    );
    if service.shared.is_some() {
        out.push_str("Use `../shared/` from your Atom folder for files other Atoms can use. Share paths relative to that folder in handoffs.\n\n");
    }
    for atom in &atoms {
        let (name, role) = read_identity(&service.folder(&atom.id), &atom.name).await;
        // The chat's title is what `carbon session send` signs a handoff with,
        // so it follows the name an Atom gives itself in `AGENTS.md`.
        if let Ok(Some(item)) = store::get_session_index_item(&atom.session_id).await {
            if item.title != name {
                let _ = store::rename_session(&atom.session_id, &name).await;
            }
        }
        let role = if role.is_empty() { "No role yet." } else { &role };
        out.push_str(&format!("- **{name}** — {role} Session: `{}`\n", atom.session_id));
    }
    out.push_str("\n# Projects\n\nPass one of these to `carbon session new --project`.\n\n");
    for project in crate::projects::read_projects().await.unwrap_or_default() {
        out.push_str(&format!("- {} — `{}`\n", project.name, project.path));
    }
    let _one_writer = ROSTER.lock().await;
    let path = service.root().join("roster.md");
    if read_private(&path, u64::MAX).await.ok().as_deref() == Some(out.as_str()) {
        return Ok(());
    }
    #[cfg(not(windows))]
    tokio::fs::create_dir_all(service.root()).await?;
    // Atomic, since Atoms read it while another write may be landing.
    write_private(&path, out.as_bytes())?;
    Ok(())
}

fn auto_or_first(harness: Harness) -> ApprovalPolicy {
    let modes = &harness.controls().modes;
    if modes.contains(&ApprovalPolicy::Auto) {
        ApprovalPolicy::Auto
    } else {
        modes.first().copied().unwrap_or(ApprovalPolicy::Auto)
    }
}

async fn default_model(harness: Harness) -> ModelId {
    if harness == Harness::Codex {
        crate::harness::codex::models::default_model().await
    } else {
        crate::models::default_model_for(harness).unwrap_or_default()
    }
}

/// Opens the Atom's session with a first turn of its own, so the session
/// exists before anyone messages it: routines and other Atoms address it by id.
async fn bootstrap(service: &Service, atom: &Atom, prompt: &str) -> Result<()> {
    let folder = service.folder(&atom.id);
    let (name, _) = read_identity(&folder, &atom.name).await;
    let outcome = session::manager()
        .send_msg(
            &atom.session_id,
            prompt,
            None,
            &[],
            &[],
            &[],
            atom.harness,
            default_model(atom.harness).await,
            None,
            auto_or_first(atom.harness),
            false,
            &folder.to_string_lossy(),
            None,
            session::Checkout::Current,
            true,
            None,
            false,
            Some(&name),
            Some(sender(atom, "Carbon")),
            None,
            None,
            &service.sink,
        )
        .await?;
    if let Some(snapshot) = outcome.snapshot {
        service
            .sink
            .emit(orchestration::SESSION_CREATED, &snapshot.index_item)?;
    }
    Ok(())
}

/// Marks a prompt Carbon wrote, so the transcript draws it as relayed rather
/// than as something the user typed. The id is the Atom's own: there is no
/// other session behind it to point at.
fn sender(atom: &Atom, title: &str) -> MessageSender {
    MessageSender {
        session_id: atom.session_id.clone(),
        title: title.to_owned(),
        machine: None,
    }
}

/// Sends a prompt into an Atom's session on the picks its record holds. A
/// running turn queues it, as a typed follow-up would.
/// Hands a routine's prompt to the session's durable inbox, the way a task's
/// result arrives. A plain send can sit in the in-memory queue behind a running
/// turn, and a server stopping then loses it while the check's hash, saved as
/// sent, hides the change from every later run. `occurrence` names this run, so
/// a retry of it is recognised rather than sent twice.
async fn deliver(session_id: &str, prompt: &str, from: &str, id: &str) -> Result<()> {
    store::get_session_index_item(session_id)
        .await?
        .context("This Atom's chat is gone. Reset it to start a new one.")?;
    let receipt = carbon_proto::OperationReceipt {
        request_id: id.to_owned(),
        operation_id: id.to_owned(),
        session_id: session_id.to_owned(),
        worktree_name: None,
    };
    let sender = MessageSender { session_id: session_id.to_owned(), title: from.to_owned(), machine: None };
    session::manager()
        .accept_inbox(&receipt, &format!("[{from}]\n\n{prompt}"), Some(sender))
        .await?;
    Ok(())
}

/// `name`, or `name 2`, `name 3`… when another Atom already has it.
fn unique_name(atoms: &[Atom], name: &str) -> String {
    let mut out = name.to_owned();
    let mut n = 2;
    while atoms.iter().any(|a| a.name == out) {
        out = format!("{name} {n}");
        n += 1;
    }
    out
}

async fn create_atom(service: &Service, name: String, look: String, harness: Harness, follows: &[NewFollow]) -> Result<Atom> {
    let name = name.trim();
    ensure!(!name.is_empty() && !name.chars().any(char::is_control), "Enter a name on one line.");
    validate_look(&look)?;
    let board = AtomBoard::with_follows(follows, crate::board::archive::refuse_archived)?;
    ensure!(
        crate::binpath::agent_available(harness).await,
        "{} isn't installed on this machine.",
        harness.label()
    );
    let mut atom = Atom {
        id: Uuid::now_v7().to_string(),
        name: name.to_owned(),
        look,
        harness,
        session_id: Uuid::now_v7().to_string(),
        template: None,
        created: Utc::now().to_rfc3339(),
        routines: Vec::new(),
        favorite: false,
        board,
        reactions: BTreeMap::new(),
    };
    service.update(|s| {
        for channel in &atom.board.follows {
            crate::board::archive::refuse_archived(channel)?;
        }
        atom.name = unique_name(&s.atoms, name);
        let from = board::follow_point();
        for channel in atom.board.follows.clone() {
            atom.board.start_follow(&channel, from.clone());
        }
        s.atoms.push(atom.clone());
        Ok(())
    }).await?;
    let folder = service.folder(&atom.id);
    let written = async {
        write_guides(&folder, &atom.name).await?;
        write_private(&folder.join("AGENTS.md"), agents_md(&atom.name).as_bytes())?;
        anyhow::Ok(())
    }
    .await;
    if let Err(e) = written {
        let id = atom.id.clone();
        let _ = service
            .update(move |s| {
                s.atoms.retain(|a| a.id != id);
                Ok(())
            })
            .await;
        return Err(e);
    }
    write_roster(service).await?;
    board::reconcile();
    bootstrap(service, &atom, "Read ATOM.md and AGENTS.md in your folder. Greet the user in one line and ask what they want you to do.").await?;
    Ok(atom)
}

async fn view(service: &Service) -> Result<Inventory> {
    let atoms = service.state.lock().await.atoms.clone();
    let identity = board::identity().await;
    let mut views = Vec::with_capacity(atoms.len());
    for atom in atoms {
        let folder = service.folder(&atom.id);
        let (name, role) = read_identity(&folder, &atom.name).await;
        let subject = subject(&atom, name.clone());
        let on = identity.as_ref().map(|i| i.1.as_str());
        let others = board::others(&subject, on).await;
        let board = board::view(&subject, identity.as_ref().map(|i| &i.0), on, others);
        views.push(AtomView {
            id: atom.id,
            name,
            role,
            look: atom.look,
            harness: atom.harness,
            session_id: atom.session_id,
            folder: folder.to_string_lossy().into_owned(),
            template: atom.template,
            created: atom.created,
            routines: atom.routines,
            favorite: atom.favorite,
            board,
            reactions: atom.reactions,
        });
    }
    Ok(Inventory {
        root: service.root().to_string_lossy().into_owned(),
        shared_folder: service.shared.as_ref().map(|_| service.shared_folder().to_string_lossy().into_owned()),
        atoms: views,
        board: identity.is_some(),
    })
}

fn subject(atom: &Atom, name: String) -> Subject {
    Subject {
        id: atom.id.clone(),
        session_id: atom.session_id.clone(),
        name,
        board: atom.board.clone(),
        routines: atom
            .routines
            .iter()
            .filter_map(|r| {
                Some(BoardRoutine {
                    id: r.id.clone(),
                    name: r.spec.name.clone(),
                    prompt: r.spec.prompt.clone(),
                    enabled: r.enabled,
                    trigger: r.spec.board.clone()?,
                })
            })
            .collect(),
    }
}

/// Every Atom as the Board side reads it, live names included.
async fn subjects(service: &Service) -> Vec<Subject> {
    let atoms = service.state.lock().await.atoms.clone();
    let mut out = Vec::with_capacity(atoms.len());
    for atom in &atoms {
        let (name, _) = read_identity(&service.folder(&atom.id), &atom.name).await;
        out.push(subject(atom, name));
    }
    out
}

/// Records the channel Carbon made for an Atom on the board behind `on`.
async fn record_channel(service: &Service, id: &str, channel: &str, on: &str) -> Result<()> {
    service
        .update(|s| {
            atom_mut(s, id)?.board.take_channel(channel, on);
            Ok(())
        })
        .await
}

/// A Board-triggered routine's last run, for its card.
async fn routine_ran(service: &Service, atom: &str, routine: &str, error: Option<String>, detail: String) {
    let result = service
        .update(|s| {
            routine_mut(s, atom, routine)?.last = Some(RoutineRun {
                at: Utc::now(),
                outcome: if error.is_some() { Outcome::Failed } else { Outcome::Sent },
                detail: Some(error.unwrap_or(detail)),
            });
            Ok(())
        })
        .await;
    if let Err(e) = result {
        eprintln!("[atom board routine] {e:#}");
    }
}

/// `AGENTS.md` and every memory file, which nothing the Atom posts on Board may repeat.
async fn private_files(service: &Service, id: &str) -> board::PrivateFiles {
    let folder = service.folder(id);
    let mut out = board::PrivateFiles { agents: read_private(&folder.join("AGENTS.md"), u64::MAX).await.ok(), memory: vec![] };
    #[cfg(windows)]
    let _memory = match windows_fs::Directory::open(&folder.join("memory"), false) {
        Ok(guard) => guard,
        Err(_) => return out,
    };
    if let Ok(mut dir) = tokio::fs::read_dir(folder.join("memory")).await {
        while let Ok(Some(entry)) = dir.next_entry().await {
            let plain = tokio::fs::symlink_metadata(entry.path()).await.is_ok_and(|m| m.is_file() && !is_link(&m));
            if plain && entry.metadata().await.is_ok_and(|m| m.len() <= MEMORY_FILE_MAX) {
                if let Ok(text) = read_private(&entry.path(), MEMORY_FILE_MAX).await {
                    out.memory.push(text);
                }
            }
        }
    }
    out
}

/// Loads the saved Atoms and starts their routine clock.
pub(crate) async fn start(home: &Path, sink: Sink) -> Result<()> {
    let state: State = store::read_json(&home.join("atoms.json")).await?;
    let shared = shared::Shared::open(home).map_err(|error| {
        eprintln!("[atoms shared] {error:#}");
    }).ok();
    SERVICE
        .set(Service {
            home: home.to_owned(),
            state: Mutex::new(state),
            sink,
            shared,
            running: Default::default(),
        })
        .map_err(|_| anyhow!("Atoms already started"))?;
    let service = service()?;
    if let Some(shared) = &service.shared {
        tokio::spawn(shared.run());
    }
    // Rewritten so an update's guide reaches Atoms made before it.
    for atom in service.state.lock().await.atoms.clone() {
        let folder = service.folder(&atom.id);
        let (name, _) = read_identity(&folder, &atom.name).await;
        if let Err(e) = write_guides(&folder, &name).await {
            eprintln!("[atoms guide] {e:#}");
        }
    }
    let _ = write_roster(service).await;
    board::start(service);
    asks::start(service.home.clone());
    tokio::spawn(async move {
        restore_chats(service).await;
        let mut ticks = 0u32;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            tick(service).await;
            ticks = ticks.wrapping_add(1);
            // An Atom renames itself and projects are attached without any
            // call here, so the roster is rebuilt each minute; unchanged, it
            // is not written.
            if ticks % 12 == 0 {
                if let Err(e) = write_roster(service).await {
                    eprintln!("[atoms roster] {e:#}");
                }
            }
        }
    });
    Ok(())
}

/// Grants an Atom access to the shared folder while keeping its session in its own folder.
pub(crate) async fn shared_folder_for(cwd: &str) -> Option<String> {
    let service = service().ok()?;
    service.shared.as_ref()?;
    let root = service.root();
    let id = Path::new(cwd).strip_prefix(root).ok()?.to_str()?;
    service.atom(id).await.ok()?;
    Some(service.shared_folder().to_string_lossy().into_owned())
}

/// Starts a chat for every Atom whose session is missing. Create and reset
/// record the new id before its first turn makes the session, so a server
/// stopped between the two leaves an Atom routines and handoffs can't reach.
async fn restore_chats(service: &'static Service) {
    let atoms = service.state.lock().await.atoms.clone();
    for atom in atoms {
        if matches!(store::get_session_index_item(&atom.session_id).await, Ok(None)) {
            eprintln!("[atoms] restoring the missing chat of {}", atom.id);
            if let Err(e) = bootstrap(service, &atom, RESET_PROMPT).await {
                eprintln!("[atoms restore] {e:#}");
            }
        }
    }
}

async fn tick(service: &'static Service) {
    let now = Utc::now();
    let due: Vec<(String, String)> = service
        .state
        .lock()
        .await
        .atoms
        .iter()
        .flat_map(|a| {
            a.routines
                .iter()
                .filter(|r| r.enabled && r.next_run.is_some_and(|t| t <= now))
                .map(|r| (a.id.clone(), r.id.clone()))
        })
        .collect();
    for (atom, routine) in due {
        // A run still in flight keeps its due time, so this tick skips it and
        // a later one fires it.
        let Some(run) = claim_run(service, &routine) else {
            continue;
        };
        // The cursor moves before the run, so a slow check is never claimed
        // twice. Due is asked again under the lock: the reader may have paused
        // or moved it since the list above was read.
        let claimed = service
            .update(|s| {
                let r = routine_mut(s, &atom, &routine)?;
                if !r.enabled || !r.next_run.is_some_and(|t| t <= now) {
                    return Ok(false);
                }
                r.next_run = r.spec.schedule.next(now)?;
                Ok(true)
            })
            .await;
        match claimed {
            Ok(true) => {}
            Ok(false) => continue,
            Err(e) => {
                eprintln!("[atom routine claim] {e:#}");
                continue;
            }
        }
        tokio::spawn(async move {
            let _run = run;
            if let Err(e) = fire(service, &atom, &routine).await {
                eprintln!("[atom routine] {e:#}");
            }
        });
    }
}

fn routine_mut<'a>(state: &'a mut State, atom: &str, routine: &str) -> Result<&'a mut Routine> {
    atom_mut(state, atom)?
        .routines
        .iter_mut()
        .find(|r| r.id == routine)
        .context("That routine no longer exists.")
}

/// Stable across Rust releases, unlike `DefaultHasher`, since it is saved.
fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Reads a pipe to its end, keeping only the first `CHECK_CAPTURE` bytes: the
/// rest is drained, so a chatty check never blocks on a full pipe or fills memory.
async fn read_capped(mut pipe: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let mut kept = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = pipe.read(&mut buf).await?;
        if n == 0 {
            return Ok(kept);
        }
        let room = CHECK_CAPTURE.saturating_sub(kept.len());
        kept.extend_from_slice(&buf[..n.min(room)]);
    }
}

async fn run_check(folder: &Path, command: &str) -> Result<String> {
    use std::process::Stdio;
    #[cfg(windows)]
    let mut command_line = check_windows::command(command)?;
    #[cfg(not(windows))]
    let mut command_line = tokio::process::Command::new("/bin/sh");
    #[cfg(not(windows))]
    command_line
        .arg("-c")
        .arg(command);
    command_line
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // launchd's PATH holds no `gh` or Homebrew, so the release server's
        // checks would fail where a dev build's pass.
        .env("PATH", crate::binpath::child_path(Vec::new()))
        .kill_on_drop(true);
    // Its own group, so a timeout kills what the shell started too, not the shell alone.
    #[cfg(unix)]
    command_line.process_group(0);
    #[cfg(windows)]
    let (mut child, _job) = crate::local_servers::ProcessTree::spawn(&mut command_line)?;
    #[cfg(not(windows))]
    let mut child = command_line.spawn()?;
    #[cfg(unix)]
    let group = child.id();
    let stdout = child.stdout.take().context("No stdout")?;
    let stderr = child.stderr.take().context("No stderr")?;
    let run = async {
        let (out, err) = tokio::join!(read_capped(stdout), read_capped(stderr));
        let status = child.wait().await?;
        anyhow::Ok((status, out?, err?))
    };
    let (status, out, err) = match tokio::time::timeout(CHECK_TIMEOUT, run).await {
        Ok(done) => done?,
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = group {
                // SAFETY: signals a process group this function created.
                unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
            }
            bail!("The check ran past 60s.");
        }
    };
    // A failing check is a failure, never output to compare: taken as the
    // baseline, "command not found" reads as unchanged on every run after.
    if !status.success() {
        let said: String = String::from_utf8_lossy(&err)
            .trim()
            .chars()
            .take(CHECK_SHOWN)
            .collect();
        bail!("The check exited with {}: {said}", status.code().unwrap_or(-1));
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// One routine run: the check, when there is one, then the prompt.
async fn fire(service: &Service, atom_id: &str, routine_id: &str) -> Result<()> {
    let atom = service.atom(atom_id).await?;
    let routine = atom
        .routines
        .iter()
        .find(|r| r.id == routine_id)
        .cloned()
        .context("That routine no longer exists.")?;
    let result: Result<(Outcome, Option<String>, Option<String>)> = async {
        let mut prompt = routine.spec.prompt.clone();
        let mut new_hash = None;
        if let Some(check) = routine.spec.check.as_deref().filter(|c| !c.trim().is_empty()) {
            let output = run_check(&service.folder(atom_id), check).await?;
            let h = hash(&output);
            new_hash = Some(h.clone());
            match routine.check_hash.as_deref() {
                // Shown, so a reader can see the check prints what they meant it to.
                None => {
                    let shown: String = output.trim().chars().take(CHECK_SHOWN).collect();
                    return Ok((Outcome::Baseline, Some(shown).filter(|s| !s.is_empty()), new_hash));
                }
                Some(old) if old == h => return Ok((Outcome::Unchanged, None, new_hash)),
                Some(_) => {}
            }
            let shown: String = output.chars().take(CHECK_OUTPUT).collect();
            prompt.push_str(&format!(
                "\n\nThe check `{check}` printed something new:\n\n```\n{shown}\n```"
            ));
        }
        let occurrence = format!("{routine_id}-{}", Utc::now().timestamp_millis());
        deliver(&atom.session_id, &prompt, &format!("Routine: {}", routine.spec.name), &format!("atom-routine-{occurrence}")).await?;
        Ok((Outcome::Sent, None, new_hash))
    }
    .await;
    let (outcome, detail, new_hash) = match result {
        Ok(r) => r,
        Err(e) => (Outcome::Failed, Some(format!("{e:#}")), None),
    };
    service
        .update(|s| {
            let r = routine_mut(s, atom_id, routine_id)?;
            // A check edited mid-run has a fresh baseline coming; this run's
            // hash is of the old command.
            if new_hash.is_some() && r.spec.check == routine.spec.check {
                r.check_hash = new_hash;
            }
            r.last = Some(RoutineRun {
                at: Utc::now(),
                outcome,
                detail,
            });
            Ok(())
        })
        .await
}

/// An empty roster stays empty until the user creates its first Atom.
pub(crate) async fn list() -> Result<Inventory, Fail> {
    Ok(view(service()?).await?)
}

/// Saves the chosen identity and Board follows before the first greeting reads them.
pub(crate) async fn create(name: Option<String>, look: Option<String>, harness: Harness, follows: Option<Vec<NewFollow>>) -> Result<String, Fail> {
    let name = name.unwrap_or_else(|| "New Atom".into());
    let look = look.unwrap_or_else(|| format!("auto-{}", Uuid::new_v4()));
    Ok(create_atom(service()?, name, look, harness, &follows.unwrap_or_default()).await?.id)
}

/// The private Board channel an Atom named `name` would be given if created
/// now, so New Atom can leave it out of the channels to follow.
pub(crate) async fn own_channel(name: String) -> Result<Option<String>, Fail> {
    let service = service()?;
    let name = unique_name(&service.state.lock().await.atoms, name.trim());
    let subjects = subjects(service).await;
    Ok(board::own_channel_for(&subjects, &name).await?)
}

/// Renames by rewriting `AGENTS.md`'s heading, the one place the name is read from.
pub(crate) async fn rename(id: String, name: String) -> Result<(), Fail> {
    let service = service()?;
    let name = name.trim().to_owned();
    if name.is_empty() {
        return Err(anyhow!("Enter a name.").into());
    }
    // First, so an id naming no Atom (or a path) never reaches the disk.
    service.atom(&id).await?;
    let path = service.folder(&id).join("AGENTS.md");
    let text = match read_private(&path, u64::MAX).await {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(anyhow::Error::from(error).into()),
    };
    let mut replaced = false;
    let lines: Vec<String> = text
        .lines()
        .map(|line| {
            if !replaced && line.trim_start().starts_with("# ") {
                replaced = true;
                format!("# {name}")
            } else {
                line.to_owned()
            }
        })
        .collect();
    let mut out = lines.join("\n");
    if !replaced {
        out = format!("# {name}\n\n{out}");
    }
    out.push('\n');
    write_private(&path, out.as_bytes()).map_err(anyhow::Error::from)?;
    let saved = name.clone();
    service
        .update(move |s| {
            atom_mut(s, &id)?.name = saved;
            Ok(())
        })
        .await?;
    write_roster(service).await?;
    Ok(())
}

/// A new face: another seed for the same character set.
pub(crate) async fn change_look(id: String) -> Result<(), Fail> {
    set_look(id, format!("auto-{}", Uuid::new_v4())).await
}

fn validate_look(look: &str) -> Result<()> {
    ensure!(
        !look.is_empty() && look.len() <= 64
            && look.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "Invalid Atom look."
    );
    Ok(())
}

/// Looks are opaque to the server so a client can add artwork independently.
pub(crate) async fn set_look(id: String, look: String) -> Result<(), Fail> {
    validate_look(&look)?;
    Ok(service()?
        .update(|s| {
            atom_mut(s, &id)?.look = look;
            Ok(())
        })
        .await?)
}

/// Deletes the Atom, its chat and its folder, and archives its Board channel,
/// which then goes after 30 days like any other. Sessions it started stay.
pub(crate) async fn delete(id: String) -> Result<(), Fail> {
    let service = service()?;
    let atom = service.atom(&id).await?;
    // First, or the delete takes every hidden session it started with it.
    store::detach_children(&atom.session_id).await?;
    session::manager().delete(&atom.session_id).await?;
    remove_atom(service, crate::board::engine().as_deref(), &id).await?;
    Ok(())
}

/// Takes the Atom off the roster and archives the channel its removed row held, in one
/// lifecycle turn: a copy read earlier could name a channel provisioning has since
/// moved, and a gap after the removal could let provisioning hand the channel to
/// another Atom first. The folder and roster file are tidied after, so a failure there
/// can't skip the archive.
async fn remove_atom(service: &Service, engine: Option<&crate::board::engine::Engine>, id: &str) -> Result<()> {
    let remove = service.update(|s| {
        let at = s.atoms.iter().position(|a| a.id == id).context("That Atom no longer exists.")?;
        let atom = s.atoms.remove(at);
        let channel = board::channel_on(&subject(&atom, atom.name.clone()), board::ON).map(str::to_owned);
        if let Some(channel) = &channel {
            if !s.retiring.contains(channel) {
                s.retiring.push(channel.clone());
            }
        }
        Ok(channel)
    });
    crate::board::archive::retire_atom_channel(engine, remove).await?;
    let folder = service.folder(id);
    if folder.starts_with(service.root()) {
        let _ = tokio::fs::remove_dir_all(folder).await;
    }
    write_roster(service).await
}

/// One Atom or routine named in a channel's delete confirm.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelRoutine {
    pub atom_id: String,
    pub atom_name: String,
    pub id: String,
    pub name: String,
}

/// Who uses a Board channel: Atoms that follow it and Board-triggered routines
/// on it, and those archiving took it from, still waiting on Follow again or Resume.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelUsers {
    pub followers: Vec<board::Named>,
    pub routines: Vec<ChannelRoutine>,
    pub unfollowed: Vec<board::Named>,
    pub paused_routines: Vec<ChannelRoutine>,
}

pub(crate) async fn channel_users(channel: &str) -> ChannelUsers {
    let Ok(service) = service() else { return ChannelUsers::default() };
    let atoms = service.state.lock().await.atoms.clone();
    let mut out = ChannelUsers::default();
    for atom in &atoms {
        let (name, _) = read_identity(&service.folder(&atom.id), &atom.name).await;
        let named = || board::Named { id: atom.id.clone(), name: name.clone() };
        if atom.board.follow_mode(channel).is_some() {
            out.followers.push(named());
        }
        if atom.board.unfollowed.iter().any(|u| u.channel == channel) {
            out.unfollowed.push(named());
        }
        for r in atom.routines.iter().filter(|r| r.spec.board.as_ref().is_some_and(|t| t.channel == channel)) {
            let row = ChannelRoutine { atom_id: atom.id.clone(), atom_name: name.clone(), id: r.id.clone(), name: r.spec.name.clone() };
            if r.enabled {
                out.routines.push(row);
            } else if r.paused_for.as_ref().is_some_and(|p| p.channel == channel) {
                out.paused_routines.push(row);
            }
        }
    }
    out
}

/// Takes an archived channel out of every Atom's follows and pauses every routine
/// it triggers, each with a note saying why. Answers what it changed.
/// `still` is asked under the store's lock, right before anything changes: an archive
/// that a Restore overtook changes nothing.
pub(crate) async fn release_channel(channel: &str, still: &(dyn Fn() -> bool + Send + Sync)) -> Result<ChannelUsers> {
    let service = loaded()?;
    if !uses_channel(channel).await? {
        return Ok(ChannelUsers::default());
    }
    let before = channel_users(channel).await;
    let now = Utc::now();
    let acted = service
        .update(|s| {
            if !still() {
                return Ok(false);
            }
            for atom in &mut s.atoms {
                atom.board.drop_archived(channel, now);
                for r in atom.routines.iter_mut().filter(|r| r.enabled && r.spec.board.as_ref().is_some_and(|t| t.channel == channel)) {
                    r.enabled = false;
                    r.paused_for = Some(crate::automations::ChannelPause { channel: channel.to_owned(), at: now });
                }
            }
            Ok(true)
        })
        .await?;
    if !acted {
        return Ok(ChannelUsers::default());
    }
    board::reconcile();
    Ok(ChannelUsers { unfollowed: before.followers, paused_routines: before.routines, ..Default::default() })
}

/// Whether any Atom follows `channel` or runs a routine on it, from memory alone.
/// Whether an Atom follows `channel` or a routine runs on it. An error, never `false`,
/// while the Atoms store hasn't loaded: archived channels wait on this answer before
/// they may go, and an unread `atoms.json` can still hold follows of one.
pub(crate) async fn uses_channel(channel: &str) -> Result<bool> {
    let service = loaded()?;
    Ok(service.state.lock().await.atoms.iter().any(|a| {
        a.board.follow_mode(channel).is_some() || a.routines.iter().any(|r| r.enabled && r.spec.board.as_ref().is_some_and(|t| t.channel == channel))
    }))
}

fn loaded() -> Result<&'static Service> {
    SERVICE.get().context("Atoms haven't loaded yet, or couldn't start")
}

/// Own channels of deleted Atoms still waiting to be archived. An error while the store
/// hasn't loaded, since an unread list may hold some.
pub(crate) async fn retiring_channels() -> Result<Vec<String>> {
    Ok(loaded()?.state.lock().await.retiring.clone())
}

/// Drops `channel` from the retirements once it is archived or gone.
pub(crate) async fn retired(channel: &str) -> Result<()> {
    let service = loaded()?;
    if !service.state.lock().await.retiring.iter().any(|c| c == channel) {
        return Ok(());
    }
    service
        .update(|s| {
            s.retiring.retain(|c| c != channel);
            Ok(())
        })
        .await
}

/// Drops notes about a channel removed for good: there is nothing left to follow again.
pub(crate) async fn forget_channel(channel: &str) -> Result<()> {
    let Ok(service) = service() else { return Ok(()) };
    if channel_users(channel).await.unfollowed.is_empty() {
        return Ok(());
    }
    service
        .update(|s| {
            for atom in &mut s.atoms {
                atom.board.unfollowed.retain(|u| u.channel != channel);
            }
            Ok(())
        })
        .await
}

/// Starts a new chat for the Atom, optionally on another agent. Its folder,
/// and so its role and memory, carry over; the old transcript is deleted.
pub(crate) async fn reset(id: String, harness: Option<Harness>) -> Result<(), Fail> {
    let service = service()?;
    let old = service.atom(&id).await?;
    let harness = harness.unwrap_or(old.harness);
    if !crate::binpath::agent_available(harness).await {
        return Err(anyhow!("{} isn't installed on this machine.", harness.label()).into());
    }
    let fresh = Uuid::now_v7().to_string();
    let atom = service
        .update(|s| {
            let a = atom_mut(s, &id)?;
            a.session_id = fresh;
            a.harness = harness;
            a.reactions.clear();
            Ok(a.clone())
        })
        .await?;
    write_roster(service).await?;
    bootstrap(service, &atom, RESET_PROMPT).await?;
    // Only once the new chat exists: the sessions the Atom started move to it,
    // or they leave its Tasks tab, their results go to a deleted chat, and the
    // delete below takes every hidden one with it.
    if let Err(e) = store::reparent_children(&old.session_id, &atom.session_id).await {
        eprintln!("[atom reset] could not move its sessions: {e:#}");
    }
    if let Err(e) = orchestration::tasks::reparent(&old.session_id, &atom.session_id).await {
        eprintln!("[atom reset] could not move its tasks: {e:#}");
    }
    if let Err(e) = session::manager().delete(&old.session_id).await {
        eprintln!("[atom reset] could not delete the old chat: {e:#}");
    }
    Ok(())
}

/// Saves feedback beside the conversation so reacting never wakes the Atom.
pub(crate) async fn react(
    id: String,
    session_id: String,
    message_id: String,
    emoji: MessageReaction,
    on: bool,
) -> Result<()> {
    let service = service()?;
    ensure!(service.atom(&id).await?.session_id == session_id, "That conversation has been reset.");
    if on {
        ensure!(has_reaction_target(&session_id, &message_id).await?, "That message is no longer available.");
    }
    service.update(|state| {
        let atom = atom_mut(state, &id)?;
        ensure!(atom.session_id == session_id, "That conversation has been reset.");
        if on {
            atom.reactions.entry(message_id).or_default().insert(emoji);
        } else if let Some(reactions) = atom.reactions.get_mut(&message_id) {
            reactions.remove(&emoji);
            if reactions.is_empty() {
                atom.reactions.remove(&message_id);
            }
        }
        Ok(())
    }).await
}

async fn has_reaction_target(session_id: &str, message_id: &str) -> Result<bool> {
    if Uuid::parse_str(message_id).is_err() {
        return Ok(false);
    }
    let path = store::get_session_path(session_id).await?;
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let mut lines = BufReader::new(file).lines();
    while let Some(line) = lines.next_line().await? {
        if !line.contains(message_id) {
            continue;
        }
        let Ok(event) = serde_json::from_str::<AgentEvent>(&line) else { continue };
        if event.id == message_id && event.subagent.is_none() {
            return Ok(match event.payload {
                AgentEventPayload::UserMessage { from, .. } => from.is_none(),
                AgentEventPayload::AssistantText { text, .. }
                | AgentEventPayload::TurnCompleted { final_text: Some(text), .. } => !text.trim().is_empty(),
                _ => false,
            });
        }
    }
    Ok(false)
}

fn safe_relative(path: &str) -> Result<PathBuf> {
    let p = Path::new(path);
    let ok = path == "AGENTS.md"
        || (p.starts_with("memory")
            && p.components().count() == 2
            && p.extension().is_some_and(|e| e == "md"));
    ensure!(ok, "Only AGENTS.md and memory/*.md can be edited here.");
    ensure!(
        p.components()
            .all(|c| matches!(c, std::path::Component::Normal(_))),
        "That path leaves the Atom's folder."
    );
    Ok(p.to_owned())
}

/// Refuses a path through a link, at the `memory` folder or the file, and
/// anything there but a plain file. A link would let the editor read, write or
/// delete files outside the Atom's folder.
async fn plain_file(folder: &Path, rel: &Path) -> Result<()> {
    let mut at = folder.to_owned();
    for part in rel.components() {
        at.push(part);
        match tokio::fs::symlink_metadata(&at).await {
            Ok(meta) if is_link(&meta) => {
                bail!("{} is a link. Edit it in the folder instead.", rel.display())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        }
    }
    let meta = tokio::fs::symlink_metadata(&at).await?;
    ensure!(meta.is_file(), "{} isn't a plain file.", rel.display());
    Ok(())
}

fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

/// `AGENTS.md` first, then memory newest first. Links are left out, see [`plain_file`].
pub(crate) async fn memory(id: String) -> Result<Vec<MemoryFile>, Fail> {
    let service = service()?;
    let folder = service.folder(&id);
    service.atom(&id).await?;
    let read = |folder: PathBuf, rel: String| async move {
        let path = folder.join(&rel);
        let plain = plain_file(&folder, Path::new(&rel)).await.is_ok();
        let meta = tokio::fs::metadata(&path).await.ok();
        let modified = modified(&path).await;
        let text = match meta {
            Some(m) if plain && m.len() <= MEMORY_FILE_MAX => read_private(&path, MEMORY_FILE_MAX).await.ok(),
            _ => None,
        };
        MemoryFile {
            path: rel,
            text,
            modified,
        }
    };
    let mut out = vec![read(folder.clone(), "AGENTS.md".into()).await];
    let mut facts = Vec::new();
    // A real folder only: `symlink_metadata` reports a link as a link, never a folder.
    let listable = tokio::fs::symlink_metadata(folder.join("memory"))
        .await
        .is_ok_and(|m| m.is_dir() && !is_link(&m));
    let dir = if listable { tokio::fs::read_dir(folder.join("memory")).await.ok() } else { None };
    if let Some(mut dir) = dir {
        while let Ok(Some(entry)) = dir.next_entry().await {
            let name = entry.file_name().to_string_lossy().into_owned();
            let link = tokio::fs::symlink_metadata(entry.path()).await.map_or(true, |m| is_link(&m));
            if name.ends_with(".md") && !link {
                facts.push(read(folder.clone(), format!("memory/{name}")).await);
            }
        }
    }
    facts.sort_by(|a, b| b.modified.cmp(&a.modified));
    out.extend(facts);
    Ok(out)
}

/// The stamp `memory` reports for a file, `None` for one that isn't there.
async fn modified(path: &Path) -> Option<String> {
    let time = tokio::fs::metadata(path).await.ok()?.modified().ok()?;
    Some(DateTime::<Utc>::from(time).to_rfc3339())
}

/// Writes `AGENTS.md` or one memory file. `None` deletes a memory file.
/// `expected` is the stamp the reader's edit started from; a file the Atom has
/// changed since is refused rather than overwritten.
pub(crate) async fn write_memory(
    id: String,
    path: String,
    text: Option<String>,
    expected: Option<String>,
) -> Result<(), Fail> {
    let service = service()?;
    service.atom(&id).await?;
    let rel = safe_relative(&path)?;
    let folder = service.folder(&id);
    let full = folder.join(&rel);
    let _one_writer = MEMORY_WRITE.lock().await;
    #[cfg(windows)]
    let _parent = windows_fs::Directory::private(full.parent().context("No parent folder")?).map_err(anyhow::Error::from)?;
    plain_file(&folder, &rel).await?;
    if expected.is_some() && modified(&full).await != expected {
        return Err(anyhow!(
            "The Atom changed this file while you were editing. Copy your text, close the file and open it again."
        )
        .into());
    }
    match text {
        Some(text) => {
            tokio::fs::create_dir_all(full.parent().context("No parent folder")?)
                .await
                .map_err(anyhow::Error::from)?;
            // Replaced whole, so an Atom reading it never sees half a file.
            store::write_private_atomic(&full, text.as_bytes()).map_err(anyhow::Error::from)?;
        }
        None => {
            if rel == Path::new("AGENTS.md") {
                return Err(anyhow!("AGENTS.md can be edited, not deleted.").into());
            }
            tokio::fs::remove_file(&full).await.map_err(anyhow::Error::from)?;
        }
    }
    if rel == Path::new("AGENTS.md") {
        write_roster(service).await?;
    }
    Ok(())
}

/// The archived-channel check a store write runs under its own lock: one run before
/// the lock lets a save queued behind an archive land after the archive's pass found
/// nothing to stop.
type Refuse<'a> = &'a (dyn Fn(&str) -> Result<()> + Send + Sync);

/// Adds a routine, or replaces one's spec keeping its check baseline.
pub(crate) async fn save_routine(atom: String, id: Option<String>, spec: RoutineSpec) -> Result<String, Fail> {
    let saved = save_routine_in(service()?, &crate::board::archive::refuse_archived, atom, id, spec).await?;
    board::reconcile();
    Ok(saved)
}

async fn save_routine_in(service: &Service, refuse: Refuse<'_>, atom: String, id: Option<String>, mut spec: RoutineSpec) -> Result<String, Fail> {
    if spec.name.trim().is_empty() || spec.prompt.trim().is_empty() {
        return Err(anyhow!("Enter a name and a prompt.").into());
    }
    let now = Utc::now();
    let next = match spec.board.take() {
        Some(trigger) => {
            let trigger = trigger.normalized()?;
            if trigger.mode == Mode::Worker {
                return Err(anyhow!("A routine wakes the Atom on messages. Claiming tasks is an automation's worker mode.").into());
            }
            spec.board = Some(trigger);
            None
        }
        None => Some(spec.schedule.preview(now)?),
    };
    Ok(service
        .update(|s| {
            if let Some(trigger) = &spec.board {
                refuse(&trigger.channel)?;
            }
            let a = atom_mut(s, &atom)?;
            if let Some(id) = id {
                let r = a
                    .routines
                    .iter_mut()
                    .find(|r| r.id == id)
                    .context("That routine no longer exists.")?;
                if r.spec.check != spec.check {
                    r.check_hash = None;
                }
                if r.spec.schedule != spec.schedule || r.spec.board.is_some() != spec.board.is_some() {
                    r.next_run = next;
                }
                r.spec = spec;
                r.paused_for = None;
                return Ok(id);
            }
            let id = Uuid::now_v7().to_string();
            a.routines.push(Routine {
                id: id.clone(),
                spec,
                enabled: true,
                next_run: next,
                check_hash: None,
                last: None,
                paused_for: None,
            });
            Ok(id)
        })
        .await?)
}

pub(crate) async fn enable_routine(atom: String, id: String, enabled: bool) -> Result<(), Fail> {
    let now = Utc::now();
    Ok(service()?
        .update(|s| {
            let r = routine_mut(s, &atom, &id)?;
            if enabled && !r.enabled && r.spec.board.is_none() {
                r.next_run = r.spec.schedule.next(now)?;
            }
            if enabled {
                if let Some(trigger) = &r.spec.board {
                    crate::board::archive::refuse_archived(&trigger.channel)?;
                }
                r.paused_for = None;
            }
            r.enabled = enabled;
            Ok(())
        })
        .await?)
    .inspect(|_| board::reconcile())
}

pub(crate) async fn delete_routine(atom: String, id: String) -> Result<(), Fail> {
    Ok(service()?
        .update(|s| {
            let a = atom_mut(s, &atom)?;
            let before = a.routines.len();
            a.routines.retain(|r| r.id != id);
            if a.routines.len() == before {
                bail!("That routine no longer exists.");
            }
            Ok(())
        })
        .await?)
    .inspect(|_| board::reconcile())
}

/// Turns an Atom's Board side on or off. Off keeps its channel and follows,
/// and stops it waking on Board.
pub(crate) async fn board_enable(id: String, enabled: bool) -> Result<(), Fail> {
    service()?
        .update(|s| {
            atom_mut(s, &id)?.board.enabled = enabled;
            Ok(())
        })
        .await?;
    board::reconcile();
    Ok(())
}

/// Adds or removes a channel whose messages can wake the Atom.
pub(crate) async fn board_follow(id: String, channel: String, follow: bool) -> Result<(), Fail> {
    follow_in(service()?, &crate::board::archive::refuse_archived, id, channel, follow).await?;
    board::reconcile();
    Ok(())
}

async fn follow_in(service: &Service, refuse: Refuse<'_>, id: String, channel: String, follow: bool) -> Result<(), Fail> {
    let channel = board::normalize_channel(&channel)?;
    service
        .update(|s| {
            if follow {
                refuse(&channel)?;
            }
            let atom = &mut atom_mut(s, &id)?.board;
            let new = follow && atom.follow_mode(&channel).is_none();
            atom.set_follow(channel.clone(), follow)?;
            if new {
                atom.start_follow(&channel, board::follow_point());
            }
            Ok(())
        })
        .await?;
    Ok(())
}

/// Changes what wakes an Atom in a channel it already follows.
pub(crate) async fn board_follow_mode(id: String, channel: String, mode: BoardFollowMode) -> Result<(), Fail> {
    let channel = board::normalize_channel(&channel)?;
    service()?
        .update(|s| {
            let board = &mut atom_mut(s, &id)?.board;
            ensure!(board.follow_mode(&channel).is_some(), "This Atom no longer follows that channel.");
            board.follow_modes.insert(channel, mode);
            Ok(())
        })
        .await?;
    Ok(())
}

/// Runs a routine now, check included, leaving its schedule alone.
pub(crate) async fn run_routine(atom: String, id: String) -> Result<(), Fail> {
    let service = service()?;
    let found = service.atom(&atom).await?;
    if found.routines.iter().any(|r| r.id == id && r.spec.board.is_some()) {
        return Err(anyhow!("This routine runs on Board messages.").into());
    }
    let Some(run) = claim_run(service, &id) else {
        return Err(anyhow!("That routine is already running.").into());
    };
    tokio::spawn(async move {
        let _run = run;
        if let Err(e) = fire(service, &atom, &id).await {
            eprintln!("[atom routine] {e:#}");
        }
    });
    Ok(())
}

/// Puts an Atom in the grid or the list, just before `before`, or last when
/// `before` is absent. An anchor another client deleted or moved to the other
/// side since this one drew it also means last: the move still lands, and
/// every client then reads the one order the server holds.
fn place(state: &mut State, id: &str, favorite: bool, before: Option<&str>) -> Result<()> {
    let from = state
        .atoms
        .iter()
        .position(|a| a.id == id)
        .context("That Atom no longer exists.")?;
    if favorite && !state.atoms[from].favorite {
        ensure!(
            state.atoms.iter().filter(|a| a.favorite).count() < FAVORITES_MAX,
            "Favorites are full ({FAVORITES_MAX})."
        );
    }
    let mut atom = state.atoms.remove(from);
    atom.favorite = favorite;
    let anchor = before
        .and_then(|b| state.atoms.iter().position(|a| a.id == b && a.favorite == favorite));
    let at = anchor.unwrap_or_else(|| {
        state
            .atoms
            .iter()
            .rposition(|a| a.favorite == favorite)
            .map_or(state.atoms.len(), |i| i + 1)
    });
    state.atoms.insert(at, atom);
    Ok(())
}

/// Moves an Atom within or between the favorites grid and the list. One move
/// names its place by a neighbour rather than sending the whole order, so two
/// clients moving different Atoms at once both keep their move.
pub(crate) async fn move_atom(id: String, favorite: bool, before: Option<String>) -> Result<(), Fail> {
    Ok(service()?
        .update(|s| place(s, &id, favorite, before.as_deref()))
        .await?)
}

/// Favorites kept in a client's local storage before the server held them.
/// Added after the server's own, in the order given, up to the cap; an id
/// already a favorite or naming no Atom is skipped, so a second client's
/// import merges with the first rather than replacing it. Answers how many
/// were added.
pub(crate) async fn import_favorites(ids: Vec<String>) -> Result<usize, Fail> {
    Ok(service()?
        .update(|s| Ok(adopt_favorites(s, &ids)))
        .await?)
}

fn adopt_favorites(state: &mut State, ids: &[String]) -> usize {
    let mut added = 0;
    for id in ids {
        if state.atoms.iter().any(|a| &a.id == id && !a.favorite) && place(state, id, true, None).is_ok() {
            added += 1;
        }
    }
    added
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roster(ids: &[(&str, bool)]) -> State {
        State {
            atoms: ids
                .iter()
                .map(|(id, favorite)| {
                    serde_json::from_value(serde_json::json!({
                        "id": id, "name": id, "look": "x", "harness": "claude_code",
                        "sessionId": id, "created": "", "favorite": favorite,
                    }))
                    .unwrap()
                })
                .collect(),
            retiring: Vec::new(),
        }
    }

    fn sides(state: &State) -> (String, String) {
        let pick = |fav: bool| {
            state.atoms.iter().filter(|a| a.favorite == fav).map(|a| a.id.as_str()).collect::<Vec<_>>().join("")
        };
        (pick(true), pick(false))
    }

    #[test]
    fn existing_follows_keep_mentions_and_new_follows_default_to_all_messages() {
        let mut board: AtomBoard = serde_json::from_value(serde_json::json!({ "follows": ["dev"] })).unwrap();
        assert_eq!(board.follow_mode("dev"), Some(BoardFollowMode::Mentions));
        board.set_follow("dev".into(), true).unwrap();
        assert_eq!(board.follow_mode("dev"), Some(BoardFollowMode::Mentions));
        board.set_follow("deploys".into(), true).unwrap();
        assert_eq!(board.follow_mode("deploys"), Some(BoardFollowMode::All));
        board.follow_modes.insert("deploys".into(), BoardFollowMode::Thread);
        let mut board: AtomBoard = serde_json::from_value(serde_json::to_value(board).unwrap()).unwrap();
        assert_eq!(board.follow_mode("deploys"), Some(BoardFollowMode::Thread));
        board.set_follow("deploys".into(), false).unwrap();
        assert_eq!(board.follow_mode("deploys"), None);
        board.set_follow("deploys".into(), true).unwrap();
        assert_eq!(board.follow_mode("deploys"), Some(BoardFollowMode::All));
    }

    #[test]
    fn follows_picked_at_creation_save_as_the_panel_would() {
        let picked: Vec<NewFollow> = serde_json::from_value(serde_json::json!([
            { "channel": "dev", "mode": "mentions" },
            { "channel": "deploys/", "mode": "thread" },
            { "channel": "ops", "mode": "all" },
        ]))
        .unwrap();
        let board = AtomBoard::with_follows(&picked, open).unwrap();
        let mut by_panel = AtomBoard::default();
        for (channel, mode) in [("dev", BoardFollowMode::Mentions), ("deploys", BoardFollowMode::Thread), ("ops", BoardFollowMode::All)] {
            by_panel.set_follow(channel.into(), true).unwrap();
            by_panel.follow_modes.insert(channel.into(), mode);
        }
        assert_eq!(serde_json::to_value(&board).unwrap(), serde_json::to_value(&by_panel).unwrap());
        assert!(board.enabled, "a new Atom still wakes on Board");
        assert_eq!(board.channel, None, "its own channel is made by reconcile, never picked");
        assert_eq!(AtomBoard::with_follows(&[], open).unwrap().follows, Vec::<String>::new());
        let doubled: Vec<NewFollow> = serde_json::from_value(serde_json::json!([
            { "channel": "dev", "mode": "all" }, { "channel": "dev", "mode": "thread" },
        ]))
        .unwrap();
        let board = AtomBoard::with_follows(&doubled, open).unwrap();
        assert_eq!((board.follows.len(), board.follow_mode("dev")), (1, Some(BoardFollowMode::Thread)));
        let bad: Vec<NewFollow> = serde_json::from_value(serde_json::json!([{ "channel": "", "mode": "all" }])).unwrap();
        assert!(AtomBoard::with_follows(&bad, open).is_err());
    }

    fn open(_: &str) -> Result<()> {
        Ok(())
    }

    /// The archived check against a scratch board, for the store writes below.
    fn refusing(engine: std::sync::Arc<crate::board::engine::Engine>) -> Refuse<'static> {
        Box::leak(Box::new(move |c: &str| crate::board::archive::refuse_archived_in(Some(&engine), c)))
    }

    fn store(state: State) -> &'static Service {
        let home = std::env::temp_dir().join(format!("carbon-atoms-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&home).unwrap();
        Box::leak(Box::new(Service { home, state: Mutex::new(state), sink: Sink::new(|_, _| {}), shared: None, running: Default::default() }))
    }

    #[tokio::test]
    async fn a_roster_file_that_wont_write_after_a_removal_still_leaves_the_channel_archived() {
        let b = crate::board::scratch::open();
        b.say("atoms/nova", "hi");
        let mut state = roster(&[("nova", false)]);
        state.atoms[0].board.channel = Some("atoms/nova".into());
        state.atoms[0].board.on = Some(board::ON.into());
        let service = store(state);
        // A directory where roster.md goes, so its write fails.
        std::fs::create_dir_all(service.root().join("roster.md")).unwrap();
        assert!(remove_atom(service, Some(&b.engine), "nova").await.is_err(), "the refresh still reports its failure");
        let state = service.state.lock().await.clone();
        assert!(state.atoms.is_empty());
        assert_eq!(state.retiring, ["atoms/nova"], "saved with the removal itself");
        assert!(crate::board::archive::refuse_archived_in(Some(&b.engine), "atoms/nova").is_err(), "the removal had landed, and its channel with it");
    }

    /// A follow and a routine save queued on the store while the channel is archived and
    /// the archive's pass reads the store and finds nothing to stop. Checked before the
    /// lock, both landed after it and left an archived channel with dependents nothing
    /// would ever stop.
    #[tokio::test]
    async fn saves_queued_behind_an_archive_are_refused_under_the_store_lock() {
        let b = crate::board::scratch::open();
        b.say("dev", "hi");
        let refuse = refusing(b.engine.clone());
        let service = store(roster(&[("nova", false)]));
        let routine = || -> RoutineSpec {
            serde_json::from_value(serde_json::json!({
                "name": "Triage", "prompt": "Look at it",
                "schedule": { "frequency": "interval", "timezone": "UTC", "time": "00:00:00", "date": null, "weekday": null, "every": 5 },
                "board": { "channel": "dev" },
            }))
            .unwrap()
        };

        let held = service.state.lock().await;
        let follow = tokio::spawn(follow_in(service, refuse, "nova".into(), "dev".into(), true));
        let save = tokio::spawn(save_routine_in(service, refuse, "nova".into(), None, routine()));
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        b.engine.archive_channel(&b.user(), "dev").unwrap();
        assert!(held.atoms[0].board.follow_mode("dev").is_none() && held.atoms[0].routines.is_empty(), "the pass finds nothing to stop");
        drop(held);
        assert!(format!("{:?}", follow.await.unwrap().unwrap_err()).contains("archived on Board"));
        assert!(format!("{:?}", save.await.unwrap().unwrap_err()).contains("archived on Board"));
        let state = service.state.lock().await.clone();
        assert!(state.atoms[0].board.follow_mode("dev").is_none() && state.atoms[0].routines.is_empty(), "nothing slipped in behind it");

        b.engine.restore_channel(&b.user(), "dev").unwrap();
        follow_in(service, refuse, "nova".into(), "dev".into(), true).await.unwrap();
        save_routine_in(service, refuse, "nova".into(), None, routine()).await.unwrap();
    }

    #[test]
    fn a_new_atom_cannot_follow_a_channel_archived_after_the_picker_listed_it() {
        let b = crate::board::scratch::open();
        b.say("old", "Release notes");
        b.say("live", "Still here");
        b.engine.archive_channel(&b.user(), "old").unwrap();
        let refuse = |c: &str| crate::board::archive::refuse_archived_in(Some(&b.engine), c);
        let picked: Vec<NewFollow> = serde_json::from_value(serde_json::json!([
            { "channel": "live", "mode": "all" }, { "channel": "old/", "mode": "mentions" },
        ]))
        .unwrap();
        let refused = AtomBoard::with_follows(&picked, refuse).unwrap_err().to_string();
        assert_eq!(refused, "old is archived on Board. Restore it first.");
        let live: Vec<NewFollow> = serde_json::from_value(serde_json::json!([{ "channel": "live", "mode": "all" }])).unwrap();
        assert_eq!(AtomBoard::with_follows(&live, refuse).unwrap().follows, ["live"]);
        b.engine.restore_channel(&b.user(), "old").unwrap();
        assert_eq!(AtomBoard::with_follows(&picked, refuse).unwrap().follows, ["live", "old"], "restored, it can be followed again");
    }

    #[test]
    fn a_picked_channel_that_becomes_the_atoms_own_is_no_longer_a_follow() {
        let picked: Vec<NewFollow> = serde_json::from_value(serde_json::json!([
            { "channel": "atoms/buildie", "mode": "all" }, { "channel": "dev", "mode": "all" },
        ]))
        .unwrap();
        let mut board = AtomBoard::with_follows(&picked, open).unwrap();
        board.take_channel("atoms/buildie", "carbon-board");
        assert_eq!(board.follows, vec!["dev".to_owned()]);
        assert_eq!(board.follow_mode("atoms/buildie"), None);
        assert_eq!((board.channel.as_deref(), board.on.as_deref()), (Some("atoms/buildie"), Some("carbon-board")));
    }

    #[test]
    fn moves_within_and_between_the_grid_and_the_list() {
        let mut s = roster(&[("a", true), ("b", true), ("c", false), ("d", false), ("e", false)]);
        place(&mut s, "e", false, Some("c")).unwrap();
        assert_eq!(sides(&s), ("ab".into(), "ecd".into()));
        place(&mut s, "a", true, None).unwrap();
        assert_eq!(sides(&s), ("ba".into(), "ecd".into()));
        place(&mut s, "c", true, Some("a")).unwrap();
        assert_eq!(sides(&s), ("bca".into(), "ed".into()));
        place(&mut s, "b", false, Some("d")).unwrap();
        assert_eq!(sides(&s), ("ca".into(), "ebd".into()));
    }

    #[test]
    fn an_anchor_on_the_other_side_or_gone_means_last() {
        let mut s = roster(&[("a", true), ("b", false), ("c", false)]);
        place(&mut s, "b", false, Some("a")).unwrap();
        assert_eq!(sides(&s), ("a".into(), "cb".into()));
        place(&mut s, "c", true, Some("gone")).unwrap();
        assert_eq!(sides(&s), ("ac".into(), "b".into()));
    }

    #[test]
    fn a_25th_favorite_is_refused_but_a_full_grid_still_reorders() {
        let mut ids: Vec<(String, bool)> = (0..FAVORITES_MAX).map(|i| (format!("f{i:02}"), true)).collect();
        ids.push(("new".into(), false));
        let refs: Vec<(&str, bool)> = ids.iter().map(|(id, f)| (id.as_str(), *f)).collect();
        let mut s = roster(&refs);
        let err = place(&mut s, "new", true, None).unwrap_err();
        assert_eq!(err.to_string(), "Favorites are full (24).");
        assert!(!s.atoms.iter().find(|a| a.id == "new").unwrap().favorite);
        place(&mut s, "f23", true, Some("f00")).unwrap();
        assert_eq!(s.atoms[0].id, "f23");
    }

    #[test]
    fn imported_favorites_merge_up_to_the_cap() {
        let mut s = roster(&[("a", true), ("b", false), ("c", false), ("d", false)]);
        let n = adopt_favorites(&mut s, &["c".into(), "a".into(), "gone".into(), "b".into()]);
        assert_eq!(n, 2);
        assert_eq!(sides(&s), ("acb".into(), "d".into()));
    }

    #[test]
    fn a_record_from_before_favorites_reads_as_not_one() {
        let s: State = serde_json::from_str(
            r#"{"atoms":[{"id":"a","name":"A","look":"x","harness":"claude_code","sessionId":"s","created":""}]}"#,
        )
        .unwrap();
        assert!(!s.atoms[0].favorite);
    }

    #[test]
    fn reads_name_and_role_off_agents_md() {
        let (name, role) = identity("# Atlas\n\nGeneral assistant.\n\n## Standing rules\n- x\n");
        assert_eq!(name.as_deref(), Some("Atlas"));
        assert_eq!(role.as_deref(), Some("General assistant."));
    }

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-atoms-test-{}", Uuid::now_v7()));
        std::fs::create_dir_all(dir.join("memory")).unwrap();
        dir
    }

    #[tokio::test]
    async fn a_check_keeps_only_the_first_64k_of_its_output() {
        let dir = scratch();
        let script = if cfg!(windows) {
            "[Console]::Write('x' * 300000)"
        } else {
            "head -c 300000 /dev/zero | tr '\\0' x"
        };
        let out = run_check(&dir, script).await.unwrap();
        assert_eq!(out.len(), CHECK_CAPTURE);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_failing_check_is_an_error_never_output() {
        let dir = scratch();
        let script = if cfg!(windows) {
            "[Console]::Error.WriteLine('nope'); exit 3"
        } else {
            "echo nope >&2; exit 3"
        };
        let err = run_check(&dir, script).await.unwrap_err();
        assert_eq!(err.to_string(), "The check exited with 3: nope");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn memory_edits_refuse_links() {
        let dir = scratch();
        let outside = dir.join("outside.md");
        std::fs::write(&outside, "secret").unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("memory/link.md")).unwrap();
        assert!(plain_file(&dir, Path::new("memory/link.md")).await.is_err());
        std::fs::write(dir.join("memory/fact.md"), "x").unwrap();
        assert!(plain_file(&dir, Path::new("memory/fact.md")).await.is_ok());
        assert!(plain_file(&dir, Path::new("memory/new.md")).await.is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_check_hash_is_a_fixed_sha256() {
        assert_eq!(
            hash("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn an_old_numeric_check_hash_reads_as_no_baseline() {
        let r: Routine = serde_json::from_str(
            r#"{"id":"r","name":"n","prompt":"p","check":"true","enabled":true,"nextRun":null,
                "checkHash":17992210537947963818,
                "schedule":{"frequency":"interval","timezone":"UTC","time":"00:00:00","date":null,"weekday":null,"every":5}}"#,
        )
        .unwrap();
        assert_eq!(r.check_hash, None);
    }

    #[test]
    fn an_existing_roster_can_still_be_loaded() {
        let state: State = serde_json::from_str(r#"{"atoms":[],"seeded":true}"#).unwrap();
        assert!(state.atoms.is_empty());
    }

    #[test]
    fn a_new_atom_has_its_chosen_name_and_no_role() {
        let (name, role) = identity(&agents_md("Scout"));
        assert_eq!(name.as_deref(), Some("Scout"));
        assert_eq!(role, None);
    }

    #[test]
    fn only_agents_md_and_memory_files_are_writable() {
        assert!(safe_relative("AGENTS.md").is_ok());
        assert!(safe_relative("memory/2026-12-05-likes-short-replies.md").is_ok());
        assert!(safe_relative("ATOM.md").is_err());
        assert!(safe_relative("memory/../ATOM.md").is_err());
        assert!(safe_relative("memory/a/b.md").is_err());
        assert!(safe_relative("/etc/passwd").is_err());
    }

    #[test]
    fn the_guide_names_the_atom_its_folder_and_whom_to_mention() {
        let text = atom_md("Atlas", Path::new("/tmp/atoms/x"));
        assert!(text.contains("Atlas"));
        assert!(text.contains("/tmp/atoms/x"));
        let user = crate::board::access::Principal::owner().handle;
        assert!(text.contains(&format!("Mention `@{user}`, the user")), "the Board section names the user's own handle");
        assert!(!text.contains('{'), "every placeholder is filled");
    }
}
